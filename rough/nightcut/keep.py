"""The normal way: take away what is certainly useless, keep everything else in the order it was filmed. No model is asked.
What is doubtful stays and gets a note. Every second is accounted for: kept + removed = footage."""
import json, re, shutil
from pathlib import Path

from .build import VOICE, Timeline, conform, copy_path, gain, hard_picture, needs_copy, number, save_project
from .captions import report as captions_report
from .common import Stop, Work, read_json, say, write_json
from .media import PROXY_FPS, clip_dir, pictures
from .speech import RATE, quiet_point, read_wav, retake_call
from .story import LOOK, enough

SAME = 12          # a picture stands still while no spot of it (1/160 of the width) changes by more than this, of 255
BLACK = 24         # brightest spot of a black picture
SILENT = -50.0     # dBFS, louder than this is a sound
STILL, STILL_REST = 10.0, 2.0   # still and silent: from this length on, and how much stays at each end
PAUSE, PAUSE_REST = 6.0, 1.0    # the same for a pause between two spoken lines
DARK = 2.0
REASONS = {"retake": "说错重来，后面有完整的一遍", "black": "全黑且没有声音", "still": "画面长时间不动且没有声音", "pause": "说话中的长停顿，画面不动",
           "duplicate file": "和另一个文件内容相同", "duplicate picture": "和另一个文件是同一段画面和声音", "damaged": "文件损坏，打不开", "too short": "不到半秒，多半是误拍"}


# ---- what the picture and the sound do
def look(work: Work, clip: dict) -> dict:
    """still / black: stretches in seconds. marks: a coarse picture for each second, to recognise the same film in two files."""
    f = clip_dir(work, clip) / "look.json"
    done = read_json(f)
    if done is not None:
        return done
    import cv2
    import numpy as np
    still, black, marks, ref, since, dark, n = [], [], [], None, 0, None, 0

    def close(end):
        if end - since >= 2 * PROXY_FPS:
            still.append([since / PROXY_FPS, end / PROXY_FPS])
    for n, g in enumerate(pictures(str(clip_dir(work, clip) / "proxy.mp4"), "gray"), 1):
        i, small = n - 1, cv2.resize(g, (160, 90), interpolation=cv2.INTER_AREA).astype(np.int16)
        if ref is None or np.abs(small - ref).max() > SAME:  # against the first picture, so a slow change counts too
            close(i)
            ref, since = small, i
        if small.max() <= BLACK:
            dark = i if dark is None else dark
        elif dark is not None:
            black.append([dark / PROXY_FPS, i / PROXY_FPS])
            dark = None
        if i % PROXY_FPS == 0:
            marks.append([int(v) for v in cv2.resize(small, (16, 9), interpolation=cv2.INTER_AREA).ravel()])
    close(n)
    if dark is not None:
        black.append([dark / PROXY_FPS, n / PROXY_FPS])
    result = {"still": still, "black": black, "marks": marks, "seconds": n / PROXY_FPS}
    write_json(f, result)
    return result


def levels(x) -> list[float]:
    """dBFS of every tenth of a second."""
    import numpy as np
    n = RATE // 10
    return [float(20 * np.log10(np.sqrt((x[i:i + n] ** 2).mean()) + 1e-6)) for i in range(0, len(x), n)]


# ---- what goes
def cut_out(parts: list, a: float, b: float, reason: str, detail: str = "") -> None:
    """Adds a..b, without what is already taken away."""
    for p in sorted(parts, key=lambda p: p["start"]):
        if p["start"] < b and p["end"] > a:
            if p["start"] > a:
                cut_out(parts, a, p["start"], reason, detail)
            a = max(a, p["end"])
    if b - a > 0.05:
        parts.append({"start": round(a, 3), "end": round(b, 3), "reason": reason, "detail": detail})


def find_waste(clip: dict, seen: dict, loud: list, x=None) -> tuple[list, list]:
    """(what goes, what is doubtful) of one clip. loud: dBFS per 0.1 s, empty when the file has no sound at all."""
    lines, end = clip["lines"], clip["duration"]
    parts, doubts = [], []
    spoken = lambda a, b: any(l["start"] < b and l["end"] > a for l in lines)

    def silent(a, b):
        return not spoken(a, b) and all(v < SILENT for v in loud[int(a * 10):int(b * 10 + 0.999)])

    def steady(a, b):  # only an even background: nothing happens in it
        part = sorted(loud[int(a * 10):int(b * 10)])
        return not part or part[-1] - part[0] < 6
    by_id = {l["id"]: n for n, l in enumerate(lines)}
    for n, l in enumerate(lines):
        if l["drop"] == "repeat":
            m = n
            while lines[m].get("better") in by_id and lines[m]["drop"] == "repeat":
                m = by_id[lines[m]["better"]]
            calls = [c for c in lines[n + 1:m] if retake_call(c["text"])]
            if calls and not lines[m]["drop"]:
                a = l["start"] - 0.1 if x is None else quiet_point(x, max(lines[n - 1]["end"] if n else 0, l["start"] - 0.3), l["start"], l["start"] - 0.05)
                # up to the end of the last call, so that nothing else said before the good take is lost
                last = calls[-1]
                follow = next(k["start"] for k in lines if k["start"] >= last["end"] - 0.01 and k is not last)
                b = min(last["end"] + 0.3, follow - 0.05)
                between = [k for k in lines[n + 1:lines.index(last)] if not k["drop"] and not retake_call(k["text"])]
                if not between:
                    cut_out(parts, max(0, a), b, "retake", f"「{l['text']}」→「{lines[m]['text']}」")
                    continue
            doubts.append({"at": l["start"], "kind": "可能是重说", "text": l["text"]})
    for a, b in seen["black"]:
        if b - a >= DARK:
            if silent(a, b):
                cut_out(parts, a, min(b, end), "black")
            else:
                doubts.append({"at": a, "kind": "全黑但有声音", "text": f"{b - a:.0f} 秒"})
    for a, b in seen["still"]:
        edges = sorted([a, *[t for l in lines if l["end"] > a and l["start"] < b for t in (max(a, l["start"]), min(b, l["end"]))], b])
        for s, e in zip(edges[::2], edges[1::2]):  # the parts of the still picture in which nobody talks
            between = any(0 <= s - l["end"] < 2 for l in lines) and any(0 <= l["start"] - e < 2 for l in lines)
            if between and e - s >= PAUSE and steady(s + 0.3, e - 0.3):
                cut_out(parts, s + PAUSE_REST, e - PAUSE_REST, "pause")
            elif e - s >= STILL and silent(s, e):
                cut_out(parts, s + STILL_REST, e - STILL_REST, "still")
            elif e - s >= STILL:
                doubts.append({"at": s, "kind": "画面不动但有声音", "text": f"{e - s:.0f} 秒"})
    return sorted(parts, key=lambda p: p["start"]), doubts


def same_film(a: dict, b: dict, la: list, lb: list) -> bool:
    """The same recording in two files, for example once more as sent by a messenger. Picture and sound both have to agree."""
    import numpy as np
    x, y = np.array(a["marks"], float), np.array(b["marks"], float)
    if abs(a["seconds"] - b["seconds"]) > 0.5 or min(len(x), len(y)) < 3:
        return False
    n = min(len(x), len(y))
    x, y = x[:n], y[:n]
    if np.abs(x - y).mean() > 4 or np.abs(x - y).mean(1).max() > 12 or x.std(0).max() < 6:  # hardly any movement proves nothing
        return False
    if bool(la) != bool(lb):
        return False
    m = min(len(la), len(lb))
    return not m or (np.std(la[:m]) > 1 and float(np.corrcoef(la[:m], lb[:m])[0, 1]) > 0.95)


def kept(parts: list, end: float) -> list[list[float]]:
    out, at = [], 0.0
    for p in sorted(parts, key=lambda p: p["start"]):
        if p["start"] > at:
            out.append([at, p["start"]])
        at = max(at, p["end"])
    return out + ([[at, end]] if end > at else [])


def units(tl: Timeline, clip: dict) -> list[tuple[str, float, float]]:
    """(shot id, start, end): the whole clip divided at its shots, but never inside a spoken line."""
    lines, shots, at, out = clip["lines"], clip["shots"], 0.0, []
    for n, s in enumerate(shots):
        end = clip["duration"]
        if n + 1 < len(shots):
            end = shots[n + 1]["start"]
            for _ in range(4):
                inside = next((l for l in lines if l["start"] - 0.05 < end < l["end"] + 0.05), None)
                if inside:
                    a, b = inside["start"] - 0.05, inside["end"] + 0.05
                    end = a if end - a <= b - end and a > at else b
                safe = tl.entry(clip, end, at)
                if abs(safe - end) < 0.001:
                    break
                end = safe
            end = round(min(end, clip["duration"]), 3)
        if end - at > 0.02:
            out.append((s["id"], at, end))
            at = end
    if out and out[-1][2] < clip["duration"]:
        out[-1] = (*out[-1][:2], clip["duration"])
    return out or [("", 0.0, clip["duration"])]


def arrange(tl: Timeline, plan: list, found: dict | None, count: int) -> list[dict]:
    """Pieces of the film in their final order. Without a story: as filmed. With one: point after point, then all that fits none of them."""
    pieces = []
    for c, ranges in plan:
        parts = units(tl, c) if found is not None else [("", 0.0, c["duration"])]
        for a, b in ranges:
            for shot, s, e in parts:
                s, e = max(a, s), min(b, e)
                if e - s < 0.001:
                    continue
                fits = (found or {}).get(shot) or []
                point = fits[0][0] if fits else count
                last = pieces[-1] if pieces else None
                if last and last["clip"] is c and last["point"] == point and abs(last["end"] - s) < 0.001:
                    last["end"] = e
                else:
                    last = {"clip": c, "start": s, "end": e, "point": point, "shots": []}
                    pieces.append(last)
                if shot:
                    last["shots"].append({"id": shot, "start": s, "end": e, "fits": fits})
    tidy(pieces)
    return sorted(pieces, key=lambda p: p["point"]) if found is not None else pieces  # sorted() keeps the order of filming


def tidy(pieces: list) -> None:
    """A scrap at the edge of a shot, shorter than half a second, goes with the piece it was filmed together with."""
    n = 0
    while n < len(pieces):
        p = pieces[n]
        for m in (n - 1, n + 1):
            if p["end"] - p["start"] >= 0.5 or not 0 <= m < len(pieces) or pieces[m]["clip"] is not p["clip"]:
                continue
            q = pieces[m]
            if m < n and abs(q["end"] - p["start"]) < 0.001:
                q["end"], q["shots"] = p["end"], q["shots"] + p["shots"]
            elif m > n and abs(p["end"] - q["start"]) < 0.001:
                q["start"], q["shots"] = p["start"], p["shots"] + q["shots"]
            else:
                continue
            for s in p["shots"]:  # it counts as a candidate of its own point, at the place where it is now
                s["guest"] = True
            pieces.pop(n)
            n = max(0, n - 2)
            break
        n += 1


# ---- the project
def build_keep(work: Work, footage: Path, media: dict, day: dict, points: list = (), found: dict | None = None) -> tuple[Path, dict]:
    clips, cfg = day["clips"], work.cfg
    guesses = found or {}  # what is too unsure to be sorted by is told in the report
    if found is not None:
        found = enough(found)
    seen, loud, sounds = {}, {}, {}
    for n, c in enumerate(clips, 1):
        seen[c["id"]] = look(work, c)
        wav = clip_dir(work, c) / "audio.wav"
        loud[c["id"]] = levels(read_wav(wav)) if c["audio"] and wav.exists() else []
        say(f"  looked at {n}/{len(clips)}: {c['file']}")
    twins = {}
    for n, c in enumerate(clips):
        for d in clips[:n]:
            if d["id"] not in twins and same_film(seen[c["id"]], seen[d["id"]], loud[c["id"]], loud[d["id"]]):
                worse, good = (c, d) if c["width"] * c["bytes"] <= d["width"] * d["bytes"] else (d, c)
                twins[worse["id"]] = good["file"]
                break
    tl = Timeline(work, footage, day)
    removed, doubts, plan = [], [], []
    for c in clips:
        if c["id"] in twins:
            parts, dd = [{"start": 0.0, "end": c["duration"], "reason": "duplicate picture", "detail": twins[c["id"]]}], []
        else:
            x = read_wav(clip_dir(work, c) / "audio.wav") if any(l["drop"] == "repeat" for l in c["lines"]) else None
            parts, dd = find_waste(c, seen[c["id"]], loud[c["id"]], x)
            for p in parts:  # see safe_start: rather keep a little more than begin at a bad place
                p["end"] = round(min(c["duration"], tl.entry(c, p["end"], p["start"])), 3)
        removed += [{"file": c["file"], **p, "seconds": round(p["end"] - p["start"], 3)} for p in parts]
        doubts += [{"file": c["file"], "clip": c, **d} for d in dd]
        plan.append((c, kept(parts, c["duration"])))
    for c in clips:
        doubts += [{"file": c["file"], "clip": c, "at": l["start"], "kind": "字幕可能听错", "text": f"{a}→{b}？"} for l in c["lines"] for a, b in l.get("maybe", [])]
    total, unknown = sum(c["duration"] for c in clips), []
    for p in media["problems"]:
        if p.get("duration"):
            total += p["duration"]
            reason = "duplicate file" if p["problem"].startswith("same content") else "too short" if "half a second" in p["problem"] else "damaged"
            removed.append({"file": p["file"], "start": 0.0, "end": p["duration"], "reason": reason, "detail": p["problem"], "seconds": p["duration"]})
        else:
            unknown.append({"file": p["file"], "reason": "damaged", "detail": p["problem"]})

    used = [c for c, ranges in plan if ranges]
    room(work, used)
    for c in used:
        c["boost"] = 0  # no second copy of the film only for the sound
    conform(work, footage, used)
    pieces, markers, last = arrange(tl, plan, found, len(points)), [], None
    count = {}
    for p in pieces:
        c, a, b = p["clip"], p["start"], p["end"]
        here = p["point"] if found is not None else c["id"]
        if here != last:
            label = f"{c['when']} {c['file']}" if found is None else f"{here + 1}. {points[here]}" if here < len(points) else "未对应素材"
            markers.append({"time": round(tl.n / tl.fps, 3), "label": " ".join(label.split())[:60], "kind": "section"})
            last = here
        level = sorted(l["level"] for l in c["lines"] if not l["drop"])
        f = max(1, int((b - a) * tl.fps + 0.5))
        if b >= c["duration"] - 0.001:  # never past the end of the file
            f = max(1, int((b - a) * tl.fps + 1e-6))
        count[c["id"]] = count.get(c["id"], 0) + 1
        piece = tl.piece(c, tl.n, f, a, f"K{c['id'][1:]}-{count[c['id']]} {Path(c['file']).stem[:24]}", gain(level[len(level) // 2], VOICE, 1.0, 1.5) if level else 1)
        piece["trimStart"], p["at"] = round(a, 3), tl.n
        tl.main.append(piece)
        tl.n += f
        if cfg["captions"]:
            tl.captions([l for l in c["lines"] if l["drop"] in ("", "repeat") and l["start"] < b and l["end"] > a], [(a, b, p["at"])])
    for c in used:
        first = next((p["at"] for p in pieces if p["clip"] is c), None)
        if first is not None and c["snr"] is not None and c["snr"] < 8:
            tl.note(first, f"{c['file']} 的说话声被环境音盖住，字幕要核对")

    def place(c, t):
        here = [p for p in pieces if p["clip"] is c and p["start"] - 0.01 <= t <= p["end"] + 0.01]
        p = max(here, key=lambda p: p["start"], default=None)  # at a cut the piece that begins there
        return p and p["at"] + max(0, round((t - p["start"]) * tl.fps))
    spot = lambda p, s: p["at"] + round((s["start"] - p["start"]) * tl.fps)
    groups = {}
    for d in doubts:
        at = place(d["clip"], d["at"])
        if at is not None:
            groups.setdefault((d["clip"]["id"], d["kind"]), []).append((at, d))
    clock = lambda f: f"{int(f / tl.fps) // 60}:{int(f / tl.fps) % 60:02d}"
    some = lambda items: "；".join(items[:8]) + ("；其余见 report.md" if len(items) > 8 else "")
    for (_, kind), items in groups.items():  # one note per clip and kind, however many places
        tl.note(items[0][0], f"{kind}，拿不准所以" + ("没改" if kind == "字幕可能听错" else "保留了") + f"，共 {len(items)} 处：" + some([f"{clock(at)} {d['text'][:16]}" for at, d in items]))
    told, what = [], {s["id"]: (s.get("tag") or {}).get("what", "") for c in clips for s in c["shots"]}
    for n, point in enumerate(points):
        own = [(p, s) for p in pieces if p["point"] == n for s in p["shots"] if not s.get("guest")]
        weak = [clock(spot(p, s)) for p, s in own if s["fits"][0][1] < LOOK]
        also = [(p, s) for p in pieces for s in p["shots"] if (p["point"] != n or s.get("guest")) and any(f[0] == n for f in s["fits"])]
        if own and weak:
            tl.note(own[0][0]["at"], f"情节 {n + 1} 有 {len(weak)} 个镜头把握不高，请看一眼：" + some(weak))
        if also:
            tl.note(own[0][0]["at"] if own else 0, f"情节 {n + 1}「{point[:20]}」还可以用别处的镜头：" + some([clock(spot(p, s)) for p, s in also]))
        row = lambda p, s: {"shot": s["id"], "file": p["clip"]["file"], "start": round(s["start"], 3), "end": round(s["end"], 3),
                            "at": round(spot(p, s) / tl.fps, 3), "sure": next(f[1] for f in s["fits"] if f[0] == n), "what": what[s["id"]]}
        near = sorted(((next(f[1] for f in guesses[s["id"]] if f[0] == n), p, s) for p in pieces for s in p["shots"]
                       if any(f[0] == n for f in guesses.get(s["id"], [])) and not any(f[0] == n for f in s["fits"])), key=lambda g: -g[0])
        told.append({"near": [{**row(p, {**s, "fits": guesses[s["id"]]})} for _, p, s in near], "point": n + 1, "text": point, "found": bool(own or also), "seconds": round(sum(s["end"] - s["start"] for _, s in own), 3),
                     "shots": [row(p, s) for p, s in own], "also": [row(p, s) for p, s in also]})
    missing = [f"{t['point']}. {t['text']}" + ("（最接近的：" + "、".join(clock(s["at"] * tl.fps) for s in t["near"][:5]) + "，把握很低）" if t["near"] else "") for t in told if not t["found"]]
    if missing:
        tl.note(0, "故事里这些情节没找到画面：" + "；".join(missing))
    tl.notes.sort(key=lambda n: n["time"])
    tracks = [{"id": "main", "type": "video", "name": "主线", "clips": tl.main}, {"id": "voice", "type": "audio", "name": "后期口播", "clips": []},
              {"id": "captions", "type": "text", "name": "字幕", "clips": tl.text}]
    number(tracks)
    for n in tl.notes:
        if n["clipId"] is None:
            del n["clipId"]
    project = {"version": "1.0", "meta": {"title": footage.name, "width": cfg["width"], "height": cfg["height"], "fps": cfg["fps"], "background": "#000000"},
               "assets": tl.assets, "tracks": tracks, "annotations": tl.notes, "markers": markers}
    removed.sort(key=lambda r: (r["file"], r["start"]))
    account = {"footage_seconds": round(total, 3), "kept_seconds": round(sum(c["duration"] for c in tl.main), 3),
               "removed_seconds": round(sum(r["seconds"] for r in removed), 3), "by_reason": {}, "removed": removed, "length_unknown": unknown,
               "kept": [{"file": c["file"], "start": round(a, 3), "end": round(b, 3), "at": round(n / tl.fps, 3)} for c, a, b, n in ((p["clip"], p["start"], p["end"], p["at"]) for p in pieces)],
               "doubtful": [{"file": d["file"], "at": d["at"], "kind": d["kind"], "text": d["text"]} for d in doubts if d["kind"] != "字幕可能听错"]}
    source = sum(p["end"] - p["start"] for p in pieces) + sum(r["seconds"] for r in removed)
    if abs(source - total) > 0.002 * (len(pieces) + len(removed) + 1):  # exact, without the rounding to whole pictures
        raise Stop(f"{source:.3f} s of footage are kept or removed, but there are {total:.3f} s. Nothing was written. This is a fault of nightcut.")
    if found is not None:
        account["story"] = told
        account["story_seconds"] = round(sum(c["duration"] for c, p in zip(tl.main, pieces) if p["point"] < len(points)), 3)
        account["unmatched_seconds"] = round(sum(c["duration"] for c, p in zip(tl.main, pieces) if p["point"] == len(points)), 3)
        account["unmatched"] = [{"file": p["clip"]["file"], "start": round(p["start"], 3), "end": round(p["end"], 3), "at": round(p["at"] / tl.fps, 3)}
                                for p in pieces if p["point"] == len(points)]
    for r in removed:
        account["by_reason"][r["reason"]] = round(account["by_reason"].get(r["reason"], 0) + r["seconds"], 3)
    balance(account, len(tl.main), tl.fps)
    target = save_project(work, project, {"keep": True, "story": found is not None, "slots": [], "spare": []})
    write_json(target.with_name(f"removed-{target.stem}.json"), account)
    return target, account


def balance(account: dict, pieces: int, fps: float) -> None:
    """Kept + removed = footage, but for the rounding of each piece to whole pictures."""
    off = account["kept_seconds"] + account["removed_seconds"] - account["footage_seconds"]
    if "story_seconds" in account:
        off = max(off, account["story_seconds"] + account["unmatched_seconds"] + account["removed_seconds"] - account["footage_seconds"], key=abs)
    if abs(off) > (pieces + 1) / fps + 0.001 * (len(account["removed"]) + 1):
        raise Stop(f"The times do not add up: {account['kept_seconds']} s kept + {account['removed_seconds']} s removed is not {account['footage_seconds']} s "
                   "of footage. Nothing was written. This is a fault of nightcut.")


def room(work: Work, clips: list) -> None:
    """HEVC and HDR clips get a working copy. All of them are used here, so look first whether the disk holds that."""
    need = sum(c["duration"] * 24.2e6 / 8 for c in clips if hard_picture(c) and needs_copy(work.cfg, {**c, "boost": 0}) and not copy_path(work, {**c, "boost": 0}).exists())
    free = shutil.disk_usage(work.out).free
    if need and need + 5e9 > free:
        raise Stop(f"The HEVC and HDR clips need about {need / 1e9:.0f} GB of working copies, only {free / 1e9:.0f} GB are free. "
                   'Make room, or set conform = "off" in nightcut.toml to use the originals (HDR then looks dull in JsonCut).')


# ---- looking at parts of a long project
def samples(project: dict, seconds: float = 6.0, most: int = 8) -> dict:
    """A short project made of places from the long one: around the cuts first, the rest spread evenly."""
    main = next(t for t in project["tracks"] if t["id"] == "main")["clips"]
    end = main[-1]["start"] + main[-1]["duration"]
    joins = [c["start"] for c in main[1:]]
    want = joins[::max(1, -(-len(joins) // (most // 2)))][:most // 2]
    want += [end * (i + 0.5) / (most - len(want)) for i in range(most - len(want))]
    fps, windows = project["meta"]["fps"], []
    for t in sorted(want):
        a = max(round(max(0, min(t - seconds / 2, end - seconds)) * fps) / fps, windows[-1][1] if windows else 0)
        b = min(end, a + seconds)
        if b - a >= 1:
            windows.append([a, b])
    out, at = {**project, "tracks": [{**t, "clips": []} for t in project["tracks"]], "annotations": [], "markers": []}, 0.0
    for a, b in windows:
        for t, new in zip(project["tracks"], out["tracks"]):
            for c in t["clips"]:
                s, e = max(a, c["start"]), min(b, c["start"] + c["duration"])
                if e - s > 1.5 / fps:
                    cut = {**c, "id": f"{c['id']}_{len(new['clips'])}", "start": round(at + s - a, 4), "duration": round(e - s, 4)}
                    if "trimStart" in c:
                        cut["trimStart"] = round(c["trimStart"] + s - c["start"], 3)
                    new["clips"].append(cut)
        at = round(at + b - a, 4)
    return out


# ---- narration recorded later
def add_voice_keep(work: Work, files: list, ear, project_file: Path) -> list[str]:
    """In JsonCut the user puts a note "口播 1" where 1.m4a shall begin. The film keeps its length, its own sound goes down meanwhile."""
    import time
    from .common import run_ffmpeg
    from .speech import mark_repeats
    project, log, cfg = read_json(project_file), [], work.cfg
    fps, tracks = project["meta"]["fps"], {t["id"]: t for t in project["tracks"]}
    notes = {}
    for n in project["annotations"]:
        m = re.match(r"\s*(?:口播|voice)\s*(\d+)", n["text"], re.I)
        if m and not n.get("resolved"):
            notes[int(m[1])] = n
    for f in files:
        m = re.search(r"(\d+)\D*$", f.stem)
        n = notes.pop(int(m[1]), None) if m else None
        if not n:
            log.append(f"{f.name}: put a note that begins with 口播 {m[1] if m else 1} into the project where it shall start, nothing was placed")
            continue
        wav = work.cache / "voice" / f"{f.stem}.wav"
        wav.parent.mkdir(exist_ok=True)
        run_ffmpeg(["-v", "error", "-i", f, "-vn", "-ac", "1", "-ar", "16000", wav])
        x = read_wav(wav)
        lines = ear.listen(x)
        for i, l in enumerate(lines):
            l["id"] = f"V{i}"
        mark_repeats(lines, cfg)
        lines = [l for l in lines if not l["drop"]]
        if not lines:
            log.append(f"{f.name}: no speech was heard, nothing was placed")
            continue
        a = quiet_point(x, lines[0]["start"] - 0.3, lines[0]["start"] - 0.02, lines[0]["start"] - 0.1)
        b = quiet_point(x, lines[-1]["end"], lines[-1]["end"] + 0.35, lines[-1]["end"] + 0.1)
        start, length, k = round(n["time"] * fps) / fps, round((b - a) * fps) / fps, int(m[1])
        keep = work.out / "voice" / f.name
        if f.resolve() != keep.resolve():
            keep.parent.mkdir(exist_ok=True)
            shutil.copy2(f, keep)
        project["assets"][f"voice_{k}"] = {"type": "audio", "src": keep.relative_to(work.out).as_posix(), "duration": round(len(x) / RATE, 3)}
        from .speech import loudness
        level = max(loudness(x, l["start"], l["end"]) for l in lines)
        tracks["voice"]["clips"].append({"id": f"voice_{k}_clip", "name": f"口播 {k}", "assetId": f"voice_{k}", "start": round(start, 4),
                                         "duration": round(length, 4), "trimStart": round(a, 3), "volume": gain(level, VOICE, 0.4, 1.5)})
        for c in tracks["main"]["clips"]:
            duck(c, start, start + length)
        if cfg["captions"]:
            t = Timeline(work, work.out, {"clips": []})
            t.n = round((start + length) * fps)
            t.captions(lines, [(a, b, round(start * fps))])
            for i, c in enumerate(t.text, 1):
                c["id"], c["transform"] = f"voice_{k}_text_{i}", {**c["transform"], "y": round(project["meta"]["height"] * 0.3)}  # above those of the film
            if "voice_captions" not in tracks:
                tracks["voice_captions"] = {"id": "voice_captions", "type": "text", "name": "口播字幕", "clips": []}
                project["tracks"].append(tracks["voice_captions"])
            tracks["voice_captions"]["clips"] = sorted(tracks["voice_captions"]["clips"] + t.text, key=lambda c: c["start"])
        n["resolved"] = True
        log.append(f"narration {k}: placed at {start:.1f} s, {length:.1f} s long")
    if any(l.startswith("narration") for l in log):
        tracks["voice"]["clips"].sort(key=lambda c: c["start"])
        backup = work.cache / "backup" / f"{project_file.stem}-{time.strftime('%Y%m%d-%H%M%S')}.json"
        backup.parent.mkdir(exist_ok=True)
        shutil.copy2(project_file, backup)
        write_json(project_file, project)
        log.append(f"the project before this step is kept as {backup.relative_to(work.out).as_posix()}")
    return log


def duck(clip: dict, a: float, b: float, to: float = 0.4) -> None:
    """Lower the sound of a clip between two times of the film."""
    a, b = max(a, clip["start"]) - clip["start"], min(b, clip["start"] + clip["duration"]) - clip["start"]
    if b - a < 0.2:
        return
    v = clip.get("volume", 1)
    keys = clip.setdefault("keyframes", {}).get("volume") or [{"t": 0, "v": v, "ease": "linear"}]
    new = [(max(0, a - 0.2), v), (a, round(v * to, 2)), (b, round(v * to, 2)), (min(clip["duration"], b + 0.3), v)]
    keys = [k for k in keys if not new[0][0] <= k["t"] <= new[-1][0]] + [{"t": round(t, 3), "v": w, "ease": "linear"} for t, w in new]
    clip["keyframes"]["volume"] = sorted({k["t"]: k for k in keys}.values(), key=lambda k: k["t"])


# ---- report
def usage(work: Work) -> list[str]:
    f = work.cache / "usage.jsonl"
    u = [json.loads(x) for x in f.read_text("utf-8").splitlines()] if f.exists() else []
    return [f"- Claude：{len(u)} 次，读 {sum(x.get('in', 0) for x in u)}、写 {sum(x.get('out', 0) for x in u)} token"] if u else ["- 没有使用 Claude"]


def report(work: Work, target: Path, media: dict, account: dict, seen: dict) -> str:
    clock = lambda t: f"{int(t) // 3600}:{int(t) // 60 % 60:02d}:{t % 60:04.1f}" if t >= 3600 else f"{int(t) // 60}:{t % 60:04.1f}"
    total, r = account["footage_seconds"], account["removed"]
    share = lambda s: f"{s / 60:.1f} 分（{s / max(total, 0.001):.1%}）"
    out = [f"# {read_json(target)['meta']['title']}：{'按故事整理' if account.get('story') else '保留模式'}", "", f"用 JsonCut 打开 `{target.name}`。",
           ("故事里的情节按你说的顺序排在前面，对不上的素材按拍摄顺序全部放在最后，只去掉有明确依据的废片。" if account.get("story")
            else "这里只去掉有明确依据的废片，其余按拍摄顺序全部保留。") + (f"抽查片：`{seen['film']}`" if seen.get("film") else ""), "",
           "## 时长", "", f"- 素材 {total / 60:.1f} 分", f"- 保留 {share(account['kept_seconds'])}", f"- 去掉 {share(account['removed_seconds'])}"]
    out += [f"  - {REASONS[k]}：{v:.1f} 秒，{sum(x['reason'] == k for x in r)} 段" for k, v in account["by_reason"].items()]
    if account.get("story"):
        out.insert(-1 - len(account["by_reason"]), f"  - 对上故事 {share(account['story_seconds'])}，未对应 {share(account['unmatched_seconds'])}")
        cell = lambda t: str(t).replace("|", "/").replace("\n", " ")
        lost = [t for t in account["story"] if not t["found"]]
        out += ["", "## 没找到画面的情节", ""] + ([f"- 情节 {t['point']}：{t['text']}" + ("（有几个很没把握的，见下面）" if t["near"] else "") for t in lost] or ["每个情节都找到了画面。"]) + ["", "## 故事"]
        for t in account["story"]:
            out += ["", f"### {t['point']}. {cell(t['text'])}", ""]
            if not t["found"]:
                out.append("没找到。")
            else:
                out.append(f"{len(t['shots'])} 个镜头，共 {t['seconds']:.1f} 秒。" if t["shots"] else "没有单独的镜头，只能借用别的情节里的。")
            rows = [(s, "") for s in t["shots"]] + [(s, "放在别的情节") for s in t["also"]]
            if t["near"]:  # not moved, only told
                out += ["", f"另有 {len(t['near'])} 个可能沾边、把握太低，没有挪过来（编号、工程里的位置）：" + "、".join(f"{s['shot']} {clock(s['at'])[:-2]}" for s in t["near"][:40]) + ("……" if len(t["near"]) > 40 else "")]
            if not rows:
                continue
            out += ["", "| 镜头 | 工程里 | 原片起止 | 把握 | 内容 | |", "|---|---|---|---|---|---|"]
            out += [f"| {s['shot']} | {clock(s['at'])} | {s['file']} {clock(s['start'])}–{clock(s['end'])} | {s['sure']:.2f}{'，请核对' if s['sure'] < LOOK else ''} | {cell(s['what'])} | {x} |" for s, x in rows]
        out += ["", "## 未对应素材", "", "都还在工程最后，没有丢。", "", "| 原文件 | 原片起止 | 工程里 |", "|---|---|---|"]
        out += [f"| {u['file']} | {clock(u['start'])}–{clock(u['end'])} | {clock(u['at'])} |" for u in account["unmatched"]]
    out += ["", "## 去掉的每一段", "", f"机器可读的清单：`removed-{target.stem}.json`", ""]
    out += ["| 原文件 | 原片起止 | 秒 | 原因 | 说明 |", "|---|---|---|---|---|"] if r else ["没有去掉任何内容。"]
    out += [f"| {x['file']} | {clock(x['start'])}–{clock(x['end'])} | {x['seconds']:.1f} | {REASONS[x['reason']]} | {x['detail'].replace('|', '/')} |" for x in r]
    out += [f"- 没有用上，时长未知：{x['file']}（{x['detail']}）" for x in account["length_unknown"]]
    if account["doubtful"]:
        out += ["", "## 拿不准，保留了", "", "| 原文件 | 原片时间 | 情况 | 内容 |", "|---|---|---|---|"]
        out += [f"| {d['file']} | {clock(d['at'])} | {d['kind']} | {d['text'].replace('|', '/')} |" for d in account["doubtful"]]
    out += captions_report(work)
    out += ["", "## 检查", "", *(f"- 问题：{e}" for e in seen["errors"]), *(f"- {w}" for w in seen["warnings"][:20])]
    if len(seen["warnings"]) > 20:
        out.append(f"- 另有 {len(seen['warnings']) - 20} 条同类提示")
    sure = [s for s in seen.get("sync") or [] if s["match"] >= 0.5]
    if sure:
        out.append(f"- 声音和原片对比了 {len(sure)} 处，最多差 {max(abs(s['ms']) for s in sure)} 毫秒")
    log = {}
    for line in (work.cache / "log.jsonl").read_text("utf-8").splitlines():
        x = json.loads(line)
        if x["ok"]:
            log[x["stage"]] = log.get(x["stage"], 0) + x["seconds"]
    out += ["", "## 用时", "", *(f"- {k}：{v:.0f} 秒" for k, v in log.items()), *usage(work)]
    return "\n".join(out) + "\n"
