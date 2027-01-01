"""Index the originals (read only), make small working copies, split them into shots."""
import os
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

from .common import AUDIO, IMAGE, VIDEO, Work, read_json, run_ffmpeg, say, write_json

PROXY_FPS = 10
HDR = {16: "smpte2084", 18: "arib-std-b67"}  # colour transfer numbers of PQ and HLG
TONEMAP = "zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=mobius:param=0.5:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p"


def quiet_av():
    import av
    av.logging.set_libav_level(av.logging.FATAL)
    return av


def probe(path: Path) -> dict:
    av = quiet_av()
    with av.open(str(path)) as c:
        if not c.streams.video:
            raise ValueError("no picture in this file")
        v = c.streams.video[0]
        frame = next(c.decode(v), None)
        if frame is None:
            raise ValueError("no frame could be decoded")
        cc = v.codec_context
        length = float(c.duration / 1e6) if c.duration else float(v.duration * v.time_base) if v.duration else 0
        rot = int(getattr(frame, "rotation", 0) or 0) % 360
        w, h = (cc.height, cc.width) if rot in (90, 270) else (cc.width, cc.height)
        trc = int(getattr(frame, "color_trc", 0) or 0)
        return {"duration": round(length, 3), "width": w, "height": h, "fps": round(float(v.average_rate or 0), 3),
                "codec": cc.name, "pix": cc.pix_fmt or "", "hdr": HDR.get(trc, ""), "rotation": rot,
                "audio": len(c.streams.audio) > 0, "taken": c.metadata.get("creation_time", "")}


def fingerprint(path: Path, size: int) -> str:
    """Enough of the content to tell copies apart without reading many gigabytes."""
    import hashlib
    h = hashlib.sha1(str(size).encode())
    with open(path, "rb") as f:
        for at in (0, size // 2, max(0, size - 65536)):
            f.seek(at)
            h.update(f.read(65536))
    return h.hexdigest()


def index(work: Work, footage: Path, recap_files: set[Path]) -> dict:
    """media.json: every file, its id and what is inside. Results are remembered by content."""
    known = {c["key"]: c for c in (read_json(work.cache / "media.json", {}) or {}).get("clips", [])}
    clips, problems, ignored = [], [], []
    out = work.out.resolve()
    for p in sorted(footage.rglob("*"), key=lambda p: (str(p.parent), p.stem.lower(), p.suffix)):
        if not p.is_file() or p.name.startswith(".") or out in p.resolve().parents or p.resolve() in recap_files:
            continue
        ext = p.suffix.lower()
        rel = p.relative_to(footage).as_posix()
        if ext in IMAGE or ext not in VIDEO:
            if ext in IMAGE | AUDIO:
                ignored.append(rel)
            continue
        st = p.stat()
        try:
            key = fingerprint(p, st.st_size)[:12]  # by content, so a renamed file keeps its results
        except OSError as e:
            problems.append({"file": rel, "problem": f"cannot be opened: {e.strerror}"})
            continue
        info = known.get(key) and {**known[key], "file": rel}
        if not info:
            try:
                info = {"key": key, "file": rel, "bytes": st.st_size, "mtime": st.st_mtime, **probe(p)}
                if info["duration"] < 0.5:
                    raise ValueError("shorter than half a second")
            except Exception as e:
                known_length = {"duration": info["duration"]} if info and info.get("duration") else {}
                why = "damaged, empty or not finished copying" if isinstance(e, OSError) or "Invalid data" in str(e) else str(e)
                problems.append({"file": rel, "problem": why, **known_length})
                continue
        twin = next((c["file"] for c in clips if c["key"] == key), None)
        if twin:
            problems.append({"file": rel, "problem": f"same content as {twin}", "duration": info["duration"]})
            continue
        clips.append(info)
    # camera time first; files without one fall back to the date of the file
    from datetime import datetime, timezone

    def when(c):
        try:
            return datetime.fromisoformat(c["taken"].replace("Z", "+00:00")).timestamp()
        except ValueError:
            return c["mtime"]
    clips.sort(key=lambda c: (when(c), c["file"]))
    for n, c in enumerate(clips, 1):
        c["id"] = f"C{n:03d}"
        c["when"] = datetime.fromtimestamp(when(c), timezone.utc).astimezone().strftime("%m-%d %H:%M")
    media = {"footage": str(footage), "clips": clips, "problems": problems, "ignored": ignored}
    write_json(work.cache / "media.json", media)
    return media


def clip_dir(work: Work, clip: dict) -> Path:
    return work.cache / "clips" / clip["key"]


def make_proxy(work: Work, footage: Path, clip: dict) -> None:
    """One decode gives the small video and the sound. Both start at second 0 of the original."""
    d = clip_dir(work, clip)
    video, audio, ok = d / "proxy.mp4", d / "audio.wav", d / "proxy.ok"
    vpart, apart = d / f"proxy.{os.getpid()}.mp4", d / f"audio.{os.getpid()}.wav"  # an earlier run that was killed may still hold its files
    if ok.exists() and video.exists():
        return
    d.mkdir(parents=True, exist_ok=True)
    for old in [*d.glob("proxy.*.mp4"), *d.glob("audio.*.wav")]:
        try:
            old.unlink()
        except OSError:
            pass
    tone = "," + TONEMAP if clip["hdr"] else ""
    vf = f"fps={PROXY_FPS}:start_time=0,scale=w=640:h=360:force_original_aspect_ratio=decrease:force_divisible_by=2{tone},format=yuv420p"
    args = ["-v", "error", "-i", footage / clip["file"], "-map", "0:v:0", "-vf", vf, "-c:v", "libx264",
            "-preset", "ultrafast", "-crf", "26", "-g", "10", "-an", vpart]
    if clip["audio"]:
        args += ["-map", "0:a:0", "-af", "aresample=16000:async=1:first_pts=0", "-ac", "1", "-c:a", "pcm_s16le", apart]
    hw = work.cfg["hwaccel"]
    try:
        run_ffmpeg([*(["-hwaccel", hw] if hw and hw != "off" else []), *args])
    except RuntimeError:
        run_ffmpeg(args)  # the graphics card could not do it, use the processor
    os.replace(vpart, video)
    if clip["audio"]:
        os.replace(apart, audio)
    ok.write_text("1")


def make_proxies(work: Work, footage: Path, media: dict) -> None:
    jobs = work.cfg["jobs"] or max(1, min(4, (os.cpu_count() or 2) // 2))
    left = [c for c in media["clips"] if not (clip_dir(work, c) / "proxy.ok").exists()]
    with ThreadPoolExecutor(jobs) as pool:
        todo = {pool.submit(make_proxy, work, footage, c): c for c in left}
        for n, job in enumerate(as_completed(todo), 1):
            c = todo[job]
            try:
                job.result()
                say(f"  small copy {n}/{len(left)}: {c['file']}")
            except RuntimeError as e:
                media["problems"].append({"file": c["file"], "problem": f"cannot be decoded: {e}", "duration": c["duration"]})
    media["clips"] = [c for c in media["clips"] if (clip_dir(work, c) / "proxy.ok").exists()]
    write_json(work.cache / "media.json", media)


def pictures(path: str, form: str):
    av = quiet_av()
    with av.open(path) as film:
        for f in film.decode(video=0):
            yield f.to_ndarray(format=form)


def split_shots(work: Work, clip: dict, speech: list) -> list[dict]:
    """Hard cuts come from PySceneDetect. Long takes are divided so the tags stay specific."""
    d = clip_dir(work, clip)
    done = read_json(d / "shots.json")
    if done is not None:
        return done
    import cv2
    import numpy as np
    from scenedetect import AdaptiveDetector, SceneManager, open_video
    proxy = str(d / "proxy.mp4")
    quiet_av()
    scenes = SceneManager()
    scenes.add_detector(AdaptiveDetector(min_scene_len=PROXY_FPS))  # compares with the neighbours, so a fast pan is no cut
    scenes.detect_scenes(open_video(proxy, backend="pyav"))  # PyAV opens folders with Chinese names on Windows too
    cuts = [(a.seconds, b.seconds) for a, b in scenes.get_scene_list()]
    prev, quality = None, []
    for g in pictures(proxy, "gray"):
        small = cv2.resize(g, (160, 90), interpolation=cv2.INTER_AREA).astype(np.float32)
        shift = 0.0 if prev is None else float(np.hypot(*cv2.phaseCorrelate(prev, small)[0]))
        quality.append((float(cv2.Laplacian(g, cv2.CV_64F).var()), min(shift, 40.0), float(g.mean())))
        prev = small
    end = min(clip["duration"], len(quality) / PROXY_FPS)
    cuts = [(a, min(b, end)) for a, b in cuts if a < end - 0.3] or [(0.0, end)]
    talking = sum(l["end"] - l["start"] for l in speech) > 0.4 * end
    longest = work.cfg["max_shot"] * (3 if talking else 1)
    shots, wanted = [], {}
    for a, b in cuts:
        parts = max(1, round((b - a) / longest + 0.35))
        for i in range(parts):
            s, e = a + (b - a) * i / parts, a + (b - a) * (i + 1) / parts
            q = np.array(quality[int(s * PROXY_FPS):max(int(s * PROXY_FPS) + 1, int(e * PROXY_FPS))])
            pick = []
            for k in range(3):  # sharpest frame of each third
                lo = int((s + (e - s) * k / 3) * PROXY_FPS)
                hi = max(lo + 1, int((s + (e - s) * (k + 1) / 3) * PROXY_FPS))
                best = max(range(lo, min(hi, len(quality))) or [len(quality) - 1], key=lambda n: quality[n][0])
                name = f"f{len(shots):03d}_{k}.jpg"
                wanted.setdefault(best, []).append(name)
                pick.append(name)
            shots.append({"start": round(s, 2), "end": round(e, 2), "frames": pick,
                          "shake": round(float(np.median(q[:, 1])), 1), "light": round(float(q[:, 2].mean())),
                          "sharp": round(float(np.median(q[:, 0])))})
    for n, f in enumerate(pictures(proxy, "bgr24")):  # second pass, so a long clip never has to fit into memory
        for name in wanted.get(n, []):
            cv2.imencode(".jpg", f, [cv2.IMWRITE_JPEG_QUALITY, 80])[1].tofile(str(d / name))
    write_json(d / "quality.json", [[round(x, 1) for x in q[:2]] for q in quality])
    write_json(d / "shots.json", shots)
    return shots


def late_picture(work: Work, clip: dict, path: Path) -> tuple[float, list[float]]:
    """(seconds the picture starts after the sound, times of the key frames). The key frames are read only if it starts late."""
    f = clip_dir(work, clip) / "start.json"
    done = read_json(f)
    if done is None:
        av = quiet_av()
        with av.open(str(path)) as c:
            v = c.streams.video[0]
            late, keys = float((v.start_time or 0) * v.time_base), []
            if late > 0.05:
                keys = sorted(round(float(p.pts * v.time_base), 3) for p in c.demux(v) if p.pts is not None and p.is_keyframe)
        done = [round(late, 3), keys]
        write_json(f, done)
    return done[0], done[1]


def safe_start(late: float, keys: list[float], at: float, lowest: float = 0.0) -> float:
    """ffmpeg, and so JsonCut, shows a wrong picture when the picture of a file starts late and a clip begins shortly before
    a key frame: it jumps to that key frame and the picture runs ahead of the sound. Begin on the key frame, or well before it."""
    if late <= 0.05:
        return at
    k = next((k for k in keys if k > at), None)
    if k is None or k - at > late + 0.1:
        return at
    earlier = round(k - late - 0.1, 3)
    return k + 0.005 if k - at <= 0.06 or earlier < lowest else earlier


def steadiest(work: Work, clip: dict, start: float, end: float, seconds: float) -> float:
    """Start of the calmest, sharpest stretch of the wanted length inside a shot."""
    q = read_json(clip_dir(work, clip) / "quality.json", []) or []
    need = int(round(seconds * PROXY_FPS))
    lo, hi = int(round(start * PROXY_FPS)), int(end * PROXY_FPS) - need
    if hi <= lo or len(q) < lo + need:
        return start
    top = max((x[0] for x in q[lo:hi + need]), default=1) or 1

    def bad(n):
        part = q[n:n + need]
        return sum(x[1] for x in part) / len(part) - 3 * sum(x[0] for x in part) / len(part) / top
    return min(range(lo, hi + 1), key=bad) / PROXY_FPS
