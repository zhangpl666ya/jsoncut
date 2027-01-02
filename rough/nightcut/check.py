"""Look at the result with JsonCut itself, then measure the rendered film."""
import json, re
from pathlib import Path

from .common import Work, jsoncut, read_json, run_ffmpeg, write_json
from .speech import RATE, read_wav


def inspect(work: Work, project_file: Path, render: bool = True) -> dict:
    cfg, out = work.cfg, {"project": project_file.name, "errors": [], "warnings": []}
    r = jsoncut(cfg, "check", "--project", str(project_file), "--json")
    try:
        found = json.loads(r.stdout)
    except ValueError:
        out["errors"].append(f"JsonCut could not check the project: {(r.stderr or r.stdout)[-300:]}")
        return out
    issues = found.get("issues", found) if isinstance(found, dict) else found
    for i in issues:
        if i.get("code") == "open-annotation":
            continue
        (out["errors"] if i["level"] == "error" else out["warnings"]).append(f"{i['message']} -> {i.get('fix', '')}")
    p = read_json(project_file)
    length = max((c["start"] + c["duration"] for t in p["tracks"] if t["type"] == "video" for c in t["clips"]), default=0)
    out["seconds"] = round(length, 2)
    if out["errors"] or not render:
        return out
    film = work.out / f"preview-{project_file.stem}.mp4"
    many = sum(len(t["clips"]) for t in p["tracks"] if t["type"] == "text")
    keep = (read_json(work.cache / f"slots-{project_file.stem}.json") or {}).get("keep")
    if keep and cfg["preview"] != "full" and (length > 360 or many > 150):  # five minutes already took 5 to 8 GB of memory
        from .keep import samples
        out["parts_only"] = True
        p = samples(p)
        project_file = work.out / f"samples-{project_file.stem}.json"  # beside the project, its paths are relative
        write_json(project_file, p)
        film = film.with_name(f"preview-{project_file.stem}.mp4")
        length = max(c["start"] + c["duration"] for t in p["tracks"] if t["type"] == "video" for c in t["clips"])
    r = jsoncut(cfg, "export", "--project", str(project_file), "--preset", "draft", "-o", str(film))
    if r.returncode or not film.exists():
        out["errors"].append(f"JsonCut could not render the preview: {(r.stderr or r.stdout)[-400:]}")
        return out
    sheet = work.out / f"preview-{project_file.stem}.jpg"
    jsoncut(cfg, "sheet", "--project", str(project_file), "--count", "20", "-o", str(sheet))
    out["film"], out["sheet"] = film.name, sheet.name
    if not film.exists():  # seen once: rendered, and a moment later gone again
        out["errors"].append(f"the preview {film.name} was rendered but is not there any more. The project is not affected, run jsoncut rough again")
        del out["film"]
        return out
    log = run_ffmpeg(["-i", film, "-vf", "blackdetect=d=0.1:pix_th=0.05", "-af", "silencedetect=n=-60dB:d=1.5", "-f", "null", "-"])
    m = re.search(r"Duration: (\d+):(\d+):([\d.]+)", log)
    got = int(m[1]) * 3600 + int(m[2]) * 60 + float(m[3]) if m else 0
    if abs(got - length) > 0.3:
        out["errors"].append(f"the film is {got:.2f} s long, the project {length:.2f} s")
    out["warnings"] += [f"black picture from {a} to {b} s" for a, b in re.findall(r"black_start:([\d.]+) black_end:([\d.]+)", log)]
    out["warnings"] += [f"no sound from {float(a):.1f} s" for a in re.findall(r"silence_start: ([\d.]+)", log)]
    out["sync"] = sync(work, p, project_file, film)
    late = [s for s in out["sync"] if abs(s["ms"]) > 45 and s["match"] >= 0.5]
    out["warnings"] += [f"sound of {s['clip']} could not be compared with the original, listen to it at {s['at']:.0f} s" for s in out["sync"] if s["match"] < 0.5]
    out["errors"] += [f"sound of {s['clip']} is off by {s['ms']} ms" for s in late]
    return out


def sync(work: Work, project: dict, project_file: Path, film: Path) -> list[dict]:
    """Compare the sound of every talking or narration clip in the film with its source: how many ms apart are they?"""
    import numpy as np
    wav = work.cache / "film.wav"
    run_ffmpeg(["-v", "error", "-i", film, "-vn", "-ac", "1", "-ar", RATE, wav])
    mix, result, last = np.concatenate([read_wav(wav), np.zeros(RATE, np.float32)]), [], (None, None)  # room after the last clip
    media = {c["id"]: c for c in (read_json(work.cache / "media.json") or {"clips": []})["clips"]}
    for t in project["tracks"]:
        for c in t["clips"]:
            if t["type"] == "text" or t.get("muted") or t.get("hidden") or c.get("volume", 1) < 0.2 or c["duration"] < 0.6 or c.get("speed", 1) != 1:
                continue
            if t["id"] == "voice":
                src = work.cache / "voice" / f"{Path(project['assets'][c['assetId']]['src']).stem}.wav"
            elif re.match(r"[KL]\d", c.get("name") or "") and c["assetId"] in media:
                src = work.cache / "clips" / media[c["assetId"]]["key"] / "audio.wav"
            else:
                continue
            if not src.exists():
                continue
            if last[0] != src:  # an hour of sound is 250 MB, so it is not read again for every clip
                last = src, read_wav(src)
            x = last[1]
            a = x[int(c["trimStart"] * RATE):int((c["trimStart"] + min(c["duration"], 4)) * RATE)]
            room = int(0.25 * RATE)
            at = int(c["start"] * RATE)
            b = mix[max(0, at - room):at + len(a) + room]
            if len(a) < RATE // 2 or len(b) < len(a):
                continue
            size = 1 << (len(a) + len(b)).bit_length()
            corr = np.fft.irfft(np.fft.rfft(b, size) * np.conj(np.fft.rfft(a, size)), size)[:len(b) - len(a) + 1]
            k = int(np.abs(corr).argmax())
            part = b[k:k + len(a)]
            strength = float(abs(corr[k]) / (np.linalg.norm(a) * np.linalg.norm(part) + 1e-9))
            result.append({"clip": c["id"], "at": c["start"], "ms": round((k - min(room, at)) * 1000 / RATE, 1), "match": round(strength, 2)})
    return result
