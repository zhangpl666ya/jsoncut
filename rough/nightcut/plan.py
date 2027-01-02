"""The strong model reads text only and answers with ids. It never writes a time code."""
from .common import Work, read_json, write_json
from .llm import ask
from .media import clip_dir
from .speech import bare, reading, size, spoken_ranges

PROMPT = """You are the editor of a personal travel vlog. The traveller is the host. The day as it really happened is the story: talking to the camera carries it, scenery and details illustrate it. No grand theme, no invented drama. Honest reactions, laughter and surprises are worth more than pretty pictures.

Below are the traveller's evening recap and everything that was filmed, in time order. L ids are spoken lines, S ids are shots. A line stands below the shot during which it is said. Build a rough cut of about {minutes:g} minutes (between {low:g} and {high:g}). When there is less good material, make it shorter.

Rules
1. Use only ids from the list. Never write times, the program works out the exact cuts.
2. A "talk" item plays spoken lines with their own picture. List lines of ONE clip in rising order. Lines marked OUT are repeats or slips: leave them out.
3. "cover" lays shots over the talking while the voice goes on. Use it where the words speak about what a shot shows, or to hide a jump. The program trims each cover shot to at most 3.5 seconds and keeps the face visible for at least a third of the time.
4. A "montage" item shows shots with their own sound. Give each a length of 1.5 to 6 seconds, never longer than the shot.
5. Use each shot once. A shot that shows the presenter belongs to talk, not to cover or montage.
6. Prefer score 3 and up. Use a low score or low confidence shot only when it alone shows a key moment.
7. When a moment from the recap, or a link between two places, has no spoken line, add a "narration" item: a gap for a voiceover that the traveller records later. Suggest wording, but only with facts from the recap or the lines. Copy each fact word for word into "facts". Never make up a feeling, a name, a price or an event. Give it shots to show meanwhile.
8. List every moment the recap mentions under "recap_moments" with the ids that show it. When nothing shows it, leave the ids empty.
9. Set "keep_pauses": true only where the silence itself matters.
10. Write names, reasons and narration in the language of the recap.

Answer with this JSON only:
{{"title":"...","sections":[{{"name":"...","why":"...","items":[
{{"type":"talk","lines":["L001","L002"],"cover":["S004"],"keep_pauses":false}},
{{"type":"montage","shots":[{{"id":"S007","seconds":3}}]}},
{{"type":"narration","text":"...","facts":["..."],"why":"...","shots":["S009"]}}]}}],
"recap_moments":[{{"moment":"...","ids":["L001"]}}],
"questions":["what the traveller has to decide, if anything"]}}

# Evening recap
{recap}

# Material
{material}
"""


def seconds_of(line: dict, cfg: dict, keep=False) -> float:
    return sum(b - a for a, b in spoken_ranges(line, cfg, keep)) + 0.2


def describe(work: Work, day: dict) -> str:
    out = []
    for c in day["clips"]:
        head = f"\n## {c['id']} {c['when']} {c['duration']:.0f}s {c['file']}"
        if c["snr"] is not None and c["snr"] < 8:
            head += " | voice hard to hear over noise"
        out.append(head)
        rows = []
        for l in c["lines"]:
            mark = f"OUT ({l['drop']}{' of ' + l['better'] if l.get('better') else ''}) " if l["drop"] else ""
            if not mark and l["end"] - l["start"] < 0.8 and size(l["text"]) <= 3:
                mark = "(very short, may only be a sound) "
            rows.append((l["start"], 1, f"{l['id']} {seconds_of(l, work.cfg):.1f}s {mark}{l['text']}" + (f" [{l['event']}]" if l.get("event") else "")))
        for s in c["shots"]:
            t = s["tag"]
            extra = "".join(f" {x}" for x in (t.get("issue"), "unsure" if (t.get("confidence") or 1) < 0.5 else "") if x)
            rows.append((s["start"], 0, f"{s['id']} {s['end'] - s['start']:.1f}s [{t['kind']} {t['score']}{extra}] {t['what']}"))
        minute = 0
        for at, _, text in sorted(rows, key=lambda r: r[:2]):  # what is said stands below the shot it is said in
            if at // 60 > minute:
                minute = int(at // 60)
                out.append(f"-- minute {minute}")
            out.append(text)
    return "\n".join(out)


def make_checker(work: Work, day: dict, source_text: str, recap: bool = True):
    lines = {l["id"]: (l, c) for c in day["clips"] for l in c["lines"]}
    shots = {s["id"]: s for c in day["clips"] for s in c["shots"]}
    known = f" {' '.join(reading(source_text))} "  # by sound, the transcript may hold a wrong character

    def check(p) -> list[str]:
        bad, used = [], {}
        if not isinstance(p, dict) or not isinstance(p.get("sections"), list) or not p["sections"]:
            return ['The answer needs "sections" with at least one item.']
        total = 0.0

        def use(i, where):
            if i in used:
                bad.append(f"{i} is used twice ({used[i]} and {where})")
            used[i] = where
        for si, sec in enumerate(p["sections"], 1):
            items = sec.get("items") if isinstance(sec, dict) else None
            if not isinstance(items, list) or not items:
                bad.append(f"section {si} has no items")
                continue
            for ii, it in enumerate(items, 1):
                at = f"section {si} item {ii}"
                kind = it.get("type") if isinstance(it, dict) else None
                if kind == "talk":
                    ids = it.get("lines") or []
                    if not ids:
                        bad.append(f"{at}: talk without lines")
                    for i in ids:
                        if i not in lines:
                            bad.append(f"{at}: {i} does not exist")
                            continue
                        use(i, at)
                        if lines[i][0]["drop"]:
                            bad.append(f"{at}: {i} is marked OUT ({lines[i][0]['drop']})")
                    got = [lines[i] for i in ids if i in lines]
                    if len({c["id"] for _, c in got}) > 1:
                        bad.append(f"{at}: lines come from different clips, make one talk item per clip")
                    elif [l["start"] for l, _ in got] != sorted(l["start"] for l, _ in got):
                        bad.append(f"{at}: lines are not in rising order")
                    total += sum(seconds_of(l, work.cfg, bool(it.get("keep_pauses"))) for l, _ in got)
                    pics = it.get("cover") or []
                elif kind == "montage":
                    pics = []
                    for s in it.get("shots") or []:
                        i, sec_ = (s.get("id"), s.get("seconds")) if isinstance(s, dict) else (s, None)
                        if not isinstance(sec_, (int, float)) or not 1 <= sec_ <= 10:
                            bad.append(f"{at}: {i} needs seconds between 1.5 and 6")
                        else:
                            total += sec_
                        pics.append(i)
                    if not pics:
                        bad.append(f"{at}: montage without shots")
                elif kind == "narration":
                    pics = it.get("shots") or []
                    text, facts = str(it.get("text") or ""), it.get("facts") or []
                    if not text.strip() or not pics:
                        bad.append(f"{at}: narration needs text and shots")
                    if not facts:
                        bad.append(f"{at}: narration needs the facts it rests on, copied from the recap or a line")
                    for f in facts:
                        if len(bare(str(f))) < 2 or f" {' '.join(reading(str(f)))} " not in known:
                            bad.append(f"{at}: this fact is not in the recap or the lines word for word: {f}")
                    total += narration_seconds(text)
                else:
                    bad.append(f"{at}: type must be talk, montage or narration")
                    continue
                for i in pics:
                    if i not in shots:
                        bad.append(f"{at}: {i} does not exist")
                    else:
                        use(i, at)
        top = work.cfg["minutes"] * 60 * 1.35
        if total > top:
            bad.append(f"The cut is {total:.0f} s long, the limit is {top:.0f} s. Leave out the weakest parts.")
        if recap and not isinstance(p.get("recap_moments"), list):  # without a recap there is nothing to list
            bad.append("recap_moments is missing")
        return bad
    return check


def narration_seconds(text: str) -> float:
    import re
    wide = len(re.findall(r"[\u3040-\u9fff\uac00-\ud7af]", text))
    words = len(re.findall(r"[A-Za-z0-9']+", text))
    return round(max(2.0, wide / 4.3 + words / 2.4 + 0.8), 1)


def make_plan(work: Work, day: dict, recap: str) -> dict:
    m = work.cfg["minutes"]
    spoken = "\n".join(l["text"] for c in day["clips"] for l in c["lines"])
    prompt = PROMPT.format(minutes=m, low=round(m * 0.7, 1), high=round(m * 1.2, 1),
                           recap=recap.strip() or "(none was given, follow the order of the day)", material=describe(work, day))
    p = ask(work, "plan", prompt, [], make_checker(work, day, recap + "\n" + spoken, bool(recap.strip())))
    write_json(work.cache / "plan.json", p)
    return p


def clip_text(work: Work, rows: list) -> str:
    """The lines of describe() for some of the shots only: rows of (id, clip, shot)."""
    clips = {}
    for _, c, s in rows:
        clips.setdefault(c["id"], (c, []))[1].append(s)
    part = []
    for c, shots in clips.values():
        first, last = shots[0]["start"], shots[-1]["end"]
        end = last if shots[-1] is not c["shots"][-1] else c["duration"] + 1
        part.append({**c, "shots": shots, "lines": [l for l in c["lines"] if first <= l["start"] < end]})
    return describe(work, {"clips": part}).strip()
