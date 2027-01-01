"""Plan -> project.json with exact cuts. A project that was edited by hand is never overwritten."""
import hashlib, math, os, re, shutil, time
from pathlib import Path

from .common import Work, read_json, run_ffmpeg, say, write_json, write_text
from .media import TONEMAP, clip_dir, late_picture, safe_start, steadiest
from .plan import narration_seconds
from .speech import bare, filler_words, join, loudness, quiet_point, read_wav, spoken_ranges

VOICE, SCENE = -20.0, -27.0  # target loudness (dBFS, average) of talking and of shots with their own sound
CAPTION = {"fontSize": 54, "fontWeight": 700, "color": "#FFFFFF", "backgroundColor": "transparent",
           "strokeColor": "rgba(0,0,0,0.75)", "strokeWidth": 5, "padding": 6, "borderRadius": 0, "align": "center"}


def gain(level, target, low, high) -> float:
    return round(min(high, max(low, 10 ** ((target - level) / 20))), 2)


class Timeline:
    """Counts in whole frames, so nothing overlaps and no gap appears."""

    def __init__(self, work: Work, footage: Path, day: dict):
        self.work, self.cfg, self.footage, self.fps = work, work.cfg, footage, work.cfg["fps"]
        self.main, self.cover, self.text, self.notes, self.slots, self.assets, self.n = [], [], [], [], [], {}, 0
        self.shots = {s["id"]: (s, c) for c in day["clips"] for s in c["shots"]}
        self.lines = {l["id"]: (l, c) for c in day["clips"] for l in c["lines"]}
        self.wavs, self.used, self.noisy = {}, set(), set()
        self.starts = {}
        self.taken = {}  # clip id -> parts of it that the film shows already, or will show with someone talking

    def now(self) -> float:
        return round(self.n / self.fps, 4)

    def frames(self, seconds: float) -> int:
        return max(1, int(seconds * self.fps + 0.5))

    def sound(self, clip):
        if clip["id"] not in self.wavs:
            self.wavs = {clip["id"]: read_wav(clip_dir(self.work, clip) / "audio.wav")}
        return self.wavs[clip["id"]]

    def asset(self, clip: dict) -> str:
        if clip["id"] not in self.assets:
            self.assets[clip["id"]] = {"type": "video", "src": source(self.work, self.footage, clip), "duration": clip["duration"],
                                       "width": clip["width"], "height": clip["height"]}
        return clip["id"]

    def unseen(self, clip: dict, shot: dict, seconds: float, least: float = 1.0):
        """(start, seconds) of a stretch of the shot that is shown nowhere else, or None."""
        at, gaps = shot["start"], []
        for a, b in sorted(self.taken.get(clip["id"], [])):
            if b > at and a < shot["end"]:
                gaps.append((at, a))
                at = max(at, b)
        gaps.append((at, shot["end"]))
        a, b = max(gaps, key=lambda g: g[1] - g[0])
        if b - a >= shot["end"] - shot["start"] - 0.01:
            return steadiest(self.work, clip, a, b, seconds), seconds
        seconds = min(seconds, b - a - 0.05)
        return (steadiest(self.work, clip, a, b, seconds), seconds) if seconds >= least else None

    def take(self, clip: dict, start: float, end: float) -> None:
        self.taken.setdefault(clip["id"], []).append((start, end))

    def entry(self, clip: dict, at: float, lowest: float = 0.0) -> float:
        if clip["id"] not in self.starts:
            f = self.footage / clip["file"]
            self.starts[clip["id"]] = late_picture(self.work, clip, f) if f.exists() else (0.0, [])
        return safe_start(*self.starts[clip["id"]], at, lowest)

    def fit(self, clip: dict) -> dict:
        a, b = self.cfg["width"] / clip["width"], self.cfg["height"] / clip["height"]
        zoom = max(a, b) / min(a, b)
        return {"x": 0, "y": 0, "scale": round(zoom, 4) if zoom <= 1.34 else 1}

    def piece(self, clip, start_frame, frames, source_in, name, volume) -> dict:
        source_in = max(0.0, min(source_in, clip["duration"] - frames / self.fps - 0.02))
        return {"id": "", "name": name, "assetId": self.asset(clip), "start": round(start_frame / self.fps, 4),
                "duration": round(frames / self.fps, 4), "trimStart": round(source_in, 3), "volume": volume, "transform": self.fit(clip)}

    # ---- talking
    def talk(self, item: dict) -> None:
        lines = [self.lines[i][0] for i in item["lines"]]
        clip = self.lines[item["lines"][0]][1]
        x, start = self.sound(clip), self.n
        words = [w for l in clip["lines"] for w in l["words"]]
        cuts = []
        for l in lines:
            for a, b in spoken_ranges(l, self.cfg, bool(item.get("keep_pauses"))):
                before = max((w for w in words if w[1] < a - 0.01), key=lambda w: w[1], default=None)
                after = min((w[1] for w in words if w[1] >= b - 0.01), default=clip["duration"])
                lo = a - 0.25 if not before or before[2] < a - 0.25 else max(before[1] + 0.1, before[2] - 0.08, a - 0.25)
                hi = min(b + 0.35, after - 0.03) if after - b > 0.05 else after + 0.02
                lo, hi = max(0.0, lo), min(clip["duration"], max(hi, b))
                cuts.append([quiet_point(x, lo, max(lo + 0.07, a - 0.02), max(0, a - 0.08)), quiet_point(x, min(b - 0.05, hi - 0.07), hi, b)])
        merged = [cuts[0]]
        dropped = [l["start"] for l in clip["lines"] if l not in lines]
        for a, b in cuts[1:]:
            silence = item.get("keep_pauses") and a - merged[-1][1] < 6 and not any(merged[-1][1] - 0.1 < t < a for t in dropped)
            if a - merged[-1][1] < 0.12 or silence:
                merged[-1][1] = max(b, merged[-1][1])
            else:
                merged.append([a, b])
        safe = []
        for a, b in merged:  # see safe_start
            a = self.entry(clip, a)
            if safe and a < safe[-1][1] + 0.05 and b > safe[-1][1]:
                safe[-1][1] = b
            else:
                safe.append([a, b])
        merged = safe
        level = max((l["level"] for l in lines), default=VOICE)
        spots, joins = [], []
        for a, b in merged:
            f = self.frames(b - a)
            own = min(lines, key=lambda l: abs(l["start"] - a) if l["end"] > a else 1e9)
            spots.append((a, b, self.n))
            joins.append(self.n)
            self.main.append(self.piece(clip, self.n, f, a, f"{own['id']} {own['text'][:14]}", gain(level + clip.get("boost", 0), VOICE, 0.4, 1.5)))
            self.n += f
        self.covers(item.get("cover") or [], start, joins[1:])
        if self.cfg["captions"]:
            self.captions(lines, spots)
        if clip["snr"] is not None and clip["snr"] < 8 and clip["id"] not in self.noisy:  # once per clip is enough
            self.noisy.add(clip["id"])
            self.note(start, f"{clip['file']} 的说话声被环境音盖住，字幕要核对 / voice is hard to hear, check the captions", self.main[-len(merged)])

    def covers(self, ids: list, start: int, joins: list) -> None:
        total = self.n - start
        head, tail = min(self.frames(1.4), total // 4), min(self.frames(0.8), total // 6)
        room = min(total - head - tail, total * 2 // 3)
        lengths, fits = [], []
        for i in ids:
            s = self.shots[i][0]
            f = min(self.frames(s["end"] - s["start"] - 0.2), self.frames(3.5), room - sum(lengths))
            if f >= self.frames(1.2):
                lengths.append(f)
                fits.append(i)
        if not lengths:
            return
        gap = (total - head - tail - sum(lengths)) / len(lengths)
        at = start + head
        for i, f in zip(fits, lengths):
            s, clip = self.shots[i]
            limit = at + max(0, int(gap))
            hide = [j - self.frames(0.4) for j in joins if at <= j - self.frames(0.4) <= limit]
            here = hide[0] if hide else at + max(0, int(gap / 2))
            found = self.unseen(clip, s, f / self.fps, 1.2)
            if found:
                n = min(f, self.frames(found[1]))
                self.cover.append(self.piece(clip, here, n, self.entry(clip, found[0], s["start"]), f"{i} {s['tag']['what'][:14]}", 0))
                self.take(clip, found[0], found[0] + n / self.fps)
                self.used.add(i)
            at = max(here + f, at + f + int(gap))

    def captions(self, lines: list, spots: list) -> None:
        rows = []

        def place(t):
            for a, b, n in spots:
                if a - 0.02 <= t <= b + 0.02:
                    return n / self.fps + t - a
        for l in lines:
            cur, size, fill = [], 0, filler_words(l["words"], self.cfg)
            words = [w for n, w in enumerate(l["words"]) if n not in fill and place(w[1]) is not None]
            wide = [sum(1 if ord(ch) > 0x2E7F else 0.5 for ch in w[0]) for w in words]
            most = 18
            for n, w in enumerate(words):
                if not cur:  # a stretch that is too long gets equal parts, not one full caption and a scrap
                    end = next((k for k in range(n, len(words)) if words[k][0][-1] in "，,。！？!?；;、"), len(words) - 1)
                    parts = math.ceil(sum(wide[n:end + 1]) / 18)
                    most = sum(wide[n:end + 1]) / parts if parts > 1 else 18
                cur.append(w)
                size += wide[n]
                last = n == len(words) - 1
                if last or (w[0][-1] in "，,。！？!?；;、" and size >= 6 and len(words) - n > 4) or size >= most - 0.01 \
                        or (size >= 12 and new_word(w[0], words[n + 1][0])):
                    rows.append([place(cur[0][1]), (place(cur[-1][2]) or place(cur[-1][1]) + 0.3), join(cur).strip("，,。、；; ")])
                    cur, size = [], 0
        for a, b in zip(rows, rows[1:]):
            a[1] = min(b[0], a[1] + 0.6)
        end = self.n / self.fps
        for a, b, text in rows:
            f0, f1 = round(a * self.fps), min(self.n, round(min(max(b, a + 0.6), end) * self.fps))
            if self.text:
                f0 = max(f0, round((self.text[-1]["start"] + self.text[-1]["duration"]) * self.fps))
            if text and f1 - f0 > 3:
                self.text.append(caption(self.cfg, text, f0, f1 - f0))

    # ---- pictures
    def scenes(self, picks: list, quiet: bool = False) -> list:
        made = []
        for i, seconds in picks:
            s, clip = self.shots[i]
            f = min(self.frames(seconds), self.frames(s["end"] - s["start"] - 0.05))
            found = self.unseen(clip, s, f / self.fps)
            if found:
                a, f = self.entry(clip, found[0], s["start"]), min(f, self.frames(found[1]))
            elif quiet:  # a narration needs its pictures, seen before or not
                a = steadiest(self.work, clip, s["start"], s["end"], f / self.fps)
            else:
                say(f"  {i} is left out, the film shows this part already")
                continue
            self.take(clip, a, a + f / self.fps)
            vol = 0
            if clip["audio"]:
                vol = gain(loudness(self.sound(clip), a, a + f / self.fps), SCENE - (6 if quiet else 0) - clip.get("boost", 0), 0.05, 1.2)
            made.append(self.piece(clip, self.n, f, a, f"{i} {s['tag']['what'][:14]}", vol))
            self.main.append(made[-1])
            self.used.add(i)
            self.n += f
        return made

    def narration(self, item: dict) -> None:
        need, picks = narration_seconds(item["text"]), []
        longest = {i: self.shots[i][0]["end"] - self.shots[i][0]["start"] - 0.1 for i in item["shots"]}
        left = need
        for k, i in enumerate(item["shots"]):
            t = min(longest[i], left / (len(item["shots"]) - k))
            picks.append([i, t])
            left -= t
        for p in picks:  # short shots first came out short, the longer ones take the rest
            add = min(left, longest[p[0]] - p[1])
            p[1], left = p[1] + max(0, add), left - max(0, add)
        start = self.n
        clips = self.scenes(picks, quiet=True)
        k = len(self.slots) + 1
        self.slots.append({"note": f"nc_vo_{k}", "text": item["text"], "clips": clips, "need": need})
        self.note(start, f"待录口播 {k}（约 {(self.n - start) / self.fps:.0f} 秒，建议词，照实改）：{item['text']}", clips[0], f"nc_vo_{k}", self.n)

    def note(self, frame, text, clip=None, name=None, end=None) -> None:
        self.notes.append({"id": name or f"nc_note_{len(self.notes) + 1}", "time": round(frame / self.fps, 3), "clipId": clip, "text": text,
                           "resolved": False, **({"endTime": round(end / self.fps, 3)} if end else {})})


def new_word(a: str, b: str) -> bool:
    """Japanese has no spaces. After hiragana a new word mostly starts with kanji or katakana, a caption may end there."""
    hira = lambda c: "\u3041" <= c <= "\u3096"
    return hira(a[-1]) and not hira(b[0]) and b[0] != "ー"


def caption(cfg: dict, text: str, start: int, frames: int) -> dict:
    k = cfg["height"] / 1080
    style = {**CAPTION, "fontSize": round(CAPTION["fontSize"] * k), "strokeWidth": round(CAPTION["strokeWidth"] * k, 1)}
    return {"id": "", "text": text, "start": round(start / cfg["fps"], 4), "duration": round(frames / cfg["fps"], 4),
            "transform": {"x": 0, "y": round(cfg["height"] * 0.39), "scale": 1}, "style": style}


# ---- which file JsonCut reads
def hard_picture(clip: dict) -> bool:
    return clip["codec"] in ("hevc", "av1", "vp9") or bool(clip["hdr"]) or "10" in clip["pix"]


def needs_copy(cfg: dict, clip: dict) -> bool:
    return cfg["conform"] == "auto" and not clip.get("no_copy") and (hard_picture(clip) or clip.get("boost", 0) > 0)


def set_boost(cfg: dict, clip: dict) -> None:
    """JsonCut can raise a sound to 1.5 times at most. A voice that needs more is raised in the working copy."""
    levels = sorted(l["level"] for l in clip["lines"] if not l["drop"])
    lack = VOICE - levels[len(levels) // 2] - 3.5 if levels else 0
    clip["boost"] = min(24, round(lack)) if cfg["conform"] == "auto" and lack > 1 else 0


def copy_path(work: Work, clip: dict) -> Path:
    loud = f"+{clip['boost']}dB" if clip.get("boost") else ""
    return work.out / "media" / f"{Path(clip['file']).stem}-{clip['key'][:6]}{loud}.mp4"


def source(work: Work, footage: Path, clip: dict) -> str:
    p = copy_path(work, clip) if needs_copy(work.cfg, clip) else footage / clip["file"]
    try:
        rel = os.path.relpath(p.resolve(), work.out.resolve())
    except ValueError:  # another drive on Windows
        return p.resolve().as_posix()
    return Path(rel).as_posix()


def give_up(clip: dict, why) -> None:
    clip["no_copy"], clip["boost"] = True, 0
    say(f"  no working copy of {clip['file']} ({why}), the original is used")


def conform(work: Work, footage: Path, clips: list[dict]) -> None:
    """Same length and same times as the original, only easier to play and in normal colours."""
    cfg = work.cfg
    todo = [c for c in clips if needs_copy(cfg, c) and not copy_path(work, c).exists()]
    encoders = (["h264_nvenc", "h264_qsv", "h264_amf"] if os.name == "nt" else []) + ["libx264"]
    for n, c in enumerate(todo, 1):
        target = copy_path(work, c)
        target.parent.mkdir(parents=True, exist_ok=True)
        if shutil.disk_usage(target.parent).free < c.get("bytes", 0) * 1.2 + 2e9:
            give_up(c, "not enough free disk space")
            continue
        part = target.with_name(f".{os.getpid()}.part.mp4")
        big = max(cfg["width"], cfg["height"])
        vf = f"scale=w='if(gte(iw,ih),min(iw,{big}),-2)':h='if(gte(iw,ih),-2,min(ih,{big}))'"
        vf += ("," + TONEMAP) if c["hdr"] else ",format=yuv420p"
        sound = "aresample=async=1:first_pts=0" + (f",volume={c['boost']}dB,alimiter=limit=0.95:level=0" if c.get("boost") else "")
        if not hard_picture(c):  # only the sound changes, the picture is passed through untouched
            try:
                run_ffmpeg(["-v", "error", "-i", footage / c["file"], "-map", "0:v:0", "-map", "0:a:0?", "-c:v", "copy", "-af", sound,
                            "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", part])
            except RuntimeError as e:
                give_up(c, e)
                continue
            os.replace(part, target)
            say(f"  louder copy {n}/{len(todo)}: {c['file']} (+{c['boost']} dB)")
            continue
        while True:
            enc = encoders[0]
            quality = ["-preset", "veryfast", "-crf", "19"] if enc == "libx264" else ["-b:v", "24M"]
            hw = ["-hwaccel", cfg["hwaccel"]] if cfg["hwaccel"] not in ("", "off") else []
            try:
                run_ffmpeg(["-v", "error", *hw, "-i", footage / c["file"], "-map", "0:v:0", "-map", "0:a:0?", "-vf", vf,
                            "-fps_mode", "cfr", "-r", round(c["fps"] or cfg["fps"], 3), "-c:v", enc, *quality, "-g", "30", "-af", sound, "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", part])
                break
            except RuntimeError as e:
                if len(encoders) == 1:
                    give_up(c, e)
                    break
                encoders.pop(0)
        if c.get("no_copy"):
            continue
        os.replace(part, target)
        say(f"  JsonCut copy {n}/{len(todo)}: {c['file']} ({encoders[0]})")


# ---- project.json
def number(tracks: list) -> None:
    for t in tracks:
        for n, c in enumerate(t["clips"], 1):
            c["id"] = c["id"] or f"{t['id']}_{n:03d}"


def stamp(path: Path) -> str:
    return hashlib.sha1(path.read_bytes()).hexdigest() if path.exists() else ""


def build(work: Work, footage: Path, day: dict, plan: dict, recap: str) -> Path:
    cfg, tl = work.cfg, Timeline(work, footage, day)
    ids = [i for s in plan["sections"] for it in s["items"] for i in
           [*(it.get("lines") or []), *(it.get("cover") or []), *[x["id"] if isinstance(x, dict) else x for x in it.get("shots") or []]]]
    needed = {(tl.lines.get(i) or tl.shots.get(i))[1]["id"] for i in ids}
    conform(work, footage, [c for c in day["clips"] if c["id"] in needed])
    for it in (it for sec in plan["sections"] for it in sec["items"] if it["type"] == "talk"):
        spoken = [tl.lines[i] for i in it["lines"]]
        if it.get("keep_pauses"):
            tl.take(spoken[0][1], spoken[0][0]["start"] - 0.25, spoken[-1][0]["end"] + 0.35)
        for l, clip in spoken:
            tl.take(clip, l["start"] - 0.25, l["end"] + 0.35)
    markers = []
    for sec in plan["sections"]:
        markers.append({"time": tl.now(), "label": sec.get("name", ""), "kind": "section"})
        for it in sec["items"]:
            if it["type"] == "talk":
                tl.talk(it)
            elif it["type"] == "montage":
                tl.scenes([(s["id"], s["seconds"]) for s in it["shots"]])
            else:
                tl.narration(it)
    for m in plan.get("recap_moments") or []:
        if not m.get("ids"):
            tl.note(0, f"复盘提到「{m.get('moment')}」，但没有拍到对应素材 / mentioned in the recap, nothing filmed shows it")
    tracks = [{"id": "main", "type": "video", "name": "主线", "clips": tl.main}, {"id": "cover", "type": "video", "name": "空镜覆盖", "clips": tl.cover},
              {"id": "voice", "type": "audio", "name": "后期口播", "clips": []}, {"id": "captions", "type": "text", "name": "字幕", "clips": tl.text}]
    number(tracks)
    for n in tl.notes:
        n["clipId"] = n["clipId"]["id"] if n["clipId"] else None
        if n["clipId"] is None:
            del n["clipId"]
    project = {"version": "1.0", "meta": {"title": plan.get("title") or work.out.name, "width": cfg["width"], "height": cfg["height"],
                                          "fps": cfg["fps"], "background": "#000000"},
               "assets": tl.assets, "tracks": tracks, "annotations": tl.notes, "markers": markers}
    spare = sorted((s for s, _ in tl.shots.values() if s["id"] not in tl.used and s["tag"]["score"] >= 3 and s["tag"]["kind"] != "presenter"),
                   key=lambda s: -s["tag"]["score"])
    slots = [{"note": s["note"], "text": s["text"], "clips": [c["id"] for c in s["clips"]], "volumes": [c["volume"] for c in s["clips"]]} for s in tl.slots]
    return save_project(work, project, {"slots": slots, "spare": [s["id"] for s in spare]})


def save_project(work: Work, project: dict, memo: dict) -> Path:
    state = read_json(work.cache / "state.json", {}) or {}
    target = work.project
    mine, other = stamp(target) == state.get("project"), any(state.get(k, False) != memo.get(k, False) for k in ("keep", "story"))
    if target.exists() and (not mine or other):
        k = 2
        while (work.out / f"project.new{k}.json").exists():
            k += 1
        target = work.out / f"project.new{k}.json"
        why = "was made in another way (short film, everything kept or by the story)" if mine else "was edited by hand"
        say(f"project.json {why}, so it stays as it is. The new cut is {target.name}")
    write_json(target, project)
    write_json(work.cache / f"slots-{target.stem}.json", memo)
    if target == work.project:
        write_json(work.cache / "state.json", {**state, "project": stamp(target), "keep": memo.get("keep", False), "story": memo.get("story", False)})
    return target


# ---- narration that was recorded later
def add_voice(work: Work, footage: Path, day: dict, files: list[Path], ear, project_file: Path) -> list[str]:
    """Works on the project as it is now, hand edits included. Touches only the gaps it fills and what comes after them."""
    project = read_json(project_file)
    memo = read_json(work.cache / f"slots-{project_file.stem}.json")
    if not project or not memo:
        raise RuntimeError(f"{project_file.name} was not made by nightcut")
    fps, cfg, log = project["meta"]["fps"], work.cfg, []
    tracks = {t["id"]: t for t in project["tracks"]}
    where = {c["id"]: (t, c) for t in project["tracks"] for c in t["clips"]}
    if "voice" not in tracks:
        tracks["voice"] = {"id": "voice", "type": "audio", "name": "后期口播", "clips": []}
        project["tracks"].append(tracks["voice"])
    notes = {n["id"]: n for n in project["annotations"]}
    open_slots = [s for s in memo["slots"] if s["note"] in notes and not notes[s["note"]].get("resolved") and any(c in where for c in s["clips"])]
    parts = []  # (slot, file, lines)
    for f in files:
        wav = work.cache / "voice" / f"{f.stem}.wav"
        wav.parent.mkdir(exist_ok=True)
        run_ffmpeg(["-v", "error", "-i", f, "-vn", "-ac", "1", "-ar", "16000", wav])
        x = read_wav(wav)
        lines = ear.listen(x)
        for n, l in enumerate(lines):
            l["id"] = f"V{n}"
        from .speech import mark_repeats
        mark_repeats(lines, cfg)
        lines = [l for l in lines if not l["drop"]]
        if not lines:
            log.append(f"{f.name}: no speech was heard, nothing was placed")
            continue
        m = re.search(r"(\d+)\D*$", f.stem)
        if len(files) > 1 or len(open_slots) == 1 or (m and f"nc_vo_{int(m[1])}" in {s["note"] for s in open_slots}):
            slot = next((s for s in open_slots if m and s["note"] == f"nc_vo_{int(m[1])}"), open_slots[0] if len(open_slots) == 1 else None)
            if slot:
                parts.append((slot, f, x, lines))
            else:
                log.append(f"{f.name}: no open gap has this number, nothing was placed")
        else:  # one recording for several gaps: match each line with the suggested wording, never going back
            groups, at = {}, 0
            for l in lines:
                grams = lambda t: {bare(t)[i:i + 2] for i in range(len(bare(t)) - 1)}
                fit = [len(grams(l["text"]) & grams(s["text"])) / max(1, len(grams(l["text"]))) for s in open_slots]
                best = max(range(at, len(open_slots)), key=lambda i: fit[i])
                at = best if fit[best] > 0.25 else at
                groups.setdefault(at, []).append(l)
            parts += [(open_slots[i], f, x, g) for i, g in groups.items()]
    for slot, f, x, lines in sorted(parts, key=lambda p: -min(where[c][1]["start"] for c in p[0]["clips"] if c in where)):
        a = quiet_point(x, lines[0]["start"] - 0.3, lines[0]["start"] - 0.02, lines[0]["start"] - 0.1)
        b = quiet_point(x, lines[-1]["end"], lines[-1]["end"] + 0.35, lines[-1]["end"] + 0.1)
        clips = sorted((where[c][1] for c in slot["clips"] if c in where), key=lambda c: c["start"])
        start, end = clips[0]["start"], max(c["start"] + c["duration"] for c in clips)
        lead, length = 0.3, round((b - a) * fps) / fps
        short = round((start + lead + length + 0.3 - end) * fps) / fps
        if short > 0.001:
            stretch(project, project_file, clips, end, short, work, footage, day, memo, log, slot)
        k = slot["note"].rsplit("_", 1)[1]
        asset = f"voice_{k}"
        keep = work.out / "voice" / f"{f.stem}{f.suffix}"
        if f.resolve() != keep.resolve():
            keep.parent.mkdir(exist_ok=True)
            shutil.copy2(f, keep)
        project["assets"][asset] = {"type": "audio", "src": keep.relative_to(work.out).as_posix(), "duration": round(len(x) / 16000, 3)}
        level = max(l["level"] if "level" in l else loudness(x, l["start"], l["end"]) for l in lines)
        tracks["voice"]["clips"].append({"id": f"voice_{k}_clip", "name": f"口播 {k}", "assetId": asset, "start": round(start + lead, 4),
                                         "duration": round(length, 4), "trimStart": round(a, 3), "volume": gain(level, VOICE, 0.4, 1.5)})
        for c, v in zip(slot["clips"], slot["volumes"]):
            if c in where and where[c][1].get("volume") == v:  # a level set by hand stays
                where[c][1]["volume"] = round(v * 0.6, 2)
        if cfg["captions"] and "captions" in tracks:
            fake = Timeline(work, footage, {"clips": []})
            fake.n = round((start + lead + length) * fps)
            fake.captions(lines, [(a, b, round((start + lead) * fps))])
            for n, c in enumerate(fake.text, 1):
                c["id"] = f"voice_{k}_text_{n}"
            tracks["captions"]["clips"] += fake.text
            tracks["captions"]["clips"].sort(key=lambda c: c["start"])
        notes[slot["note"]]["resolved"] = True
        log.append(f"narration {k}: placed at {start + lead:.1f} s, {length:.1f} s long" + (f", the cut grew by {short:.1f} s" if short > 0.001 else ""))
    tracks["voice"]["clips"].sort(key=lambda c: c["start"])
    if parts:
        was = stamp(project_file) == (read_json(work.cache / "state.json", {}) or {}).get("project")
        backup = work.cache / "backup" / f"{project_file.stem}-{time.strftime('%Y%m%d-%H%M%S')}.json"
        backup.parent.mkdir(exist_ok=True)
        shutil.copy2(project_file, backup)
        write_json(project_file, project)
        if was and project_file == work.project:
            write_json(work.cache / "state.json", {**read_json(work.cache / "state.json", {}), "project": stamp(project_file) + "+voice"})
        log.append(f"the project before this step is kept as {backup.relative_to(work.out).as_posix()}")
    return log


def stretch(project, project_file, clips, end, extra, work, footage, day, memo, log, slot) -> None:
    """Make room for a longer narration: use more of the same shots, then unused shots. Later clips move back."""
    fps, need = project["meta"]["fps"], extra
    for t in project["tracks"]:
        for c in t["clips"]:
            if c["start"] >= end - 0.5 / fps:
                c["start"] = round(c["start"] + extra, 4)
    for n in [*project["annotations"], *project.get("markers", [])]:
        if n["time"] >= end - 0.5 / fps and n.get("id") != slot["note"]:
            n["time"] = round(n["time"] + extra, 3)
            if "endTime" in n:
                n["endTime"] = round(n["endTime"] + extra, 3)
    for i in reversed(range(len(clips))):
        c = clips[i]
        rest = project["assets"][c["assetId"]].get("duration", 0) - c.get("trimStart", 0) - c["duration"] * c.get("speed", 1) - 0.1
        add = int(min(need, max(0, rest / c.get("speed", 1)), 3.0) * fps) / fps
        if add > 0:
            c["duration"] = round(c["duration"] + add, 4)
            for later in clips[i + 1:]:
                later["start"] = round(later["start"] + add, 4)
            need -= add
        if need < 0.5 / fps:
            return
    track = next(t for t in project["tracks"] if clips[-1] in t["clips"])
    at = clips[-1]["start"] + clips[-1]["duration"]
    tl = Timeline(work, footage, day)
    while need > 0.5 / fps and memo["spare"]:
        near = lambda i: abs(int(tl.shots[i][1]["id"][1:]) - int(re.sub(r"\D", "", clips[0]["assetId"]) or 0))
        i = min(memo["spare"], key=near)  # filmed closest in time to the gap
        memo["spare"].remove(i)
        s, clip = tl.shots[i]
        if needs_copy(work.cfg, clip):
            conform(work, footage, [clip])
        f = min(round(need * fps), tl.frames(s["end"] - s["start"] - 0.05))
        c = tl.piece(clip, round(at * fps), f, s["start"], f"{i} {s['tag']['what'][:14]}", 0)
        c["id"] = f"{slot['note']}_{i}"
        project["assets"].setdefault(clip["id"], tl.assets[clip["id"]])
        track["clips"].append(c)
        at, need = at + f / fps, need - f / fps
    track["clips"].sort(key=lambda c: c["start"])
    if need > 0.5 / fps:
        log.append(f"{slot['note']}: {need:.1f} s have no picture, add a shot there")
