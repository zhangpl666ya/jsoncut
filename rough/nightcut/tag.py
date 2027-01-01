"""Contact sheets for the light model: one picture holds several shots, three frames each."""
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

from .common import Work, digest, read_json, say, write_json
from .llm import Waiting, ask
from .media import clip_dir

KINDS = ["presenter", "scenery", "street", "food", "detail", "transit", "people", "indoor", "other"]
PROMPT = """The contact sheet shows shots from one day of a personal travel vlog. Each row is one shot: its id on the left, then three frames in time order.

For every row return one object. Write "what" in the language of the traveller's own words ({lang}), at most 25 characters or 12 words, naming what is really visible. Do not guess a place name unless a readable sign shows it.

{{"shots":[{{"id":"S001","what":"...","kind":"one of {kinds}","score":1-5 as a cutaway (3 = usable, 5 = beautiful or telling, 1 = useless),"issue":"" or one of "blurry","shaky","dark","overexposed","accidental","duplicate look","confidence":0.0-1.0}}]}}

"presenter" means that someone talks to the camera. Lower the confidence whenever you are unsure.
Rows on this sheet: {ids}
Answer with the JSON only."""


def sheet(work: Work, shots: list[dict], target: Path) -> None:
    from PIL import Image, ImageDraw, ImageFont
    w, h, left = 256, 144, 58
    img = Image.new("RGB", (left + 3 * w, h * len(shots)), "black")
    draw, font = ImageDraw.Draw(img), ImageFont.load_default(20)
    for row, s in enumerate(shots):
        draw.text((4, row * h + h // 2 - 12), s["id"], fill="yellow", font=font)
        for col, name in enumerate(s["frames"]):
            with Image.open(s["dir"] / name) as f:
                f.thumbnail((w - 2, h - 2))
                img.paste(f, (left + col * w + (w - f.width) // 2, row * h + (h - f.height) // 2))
    target.parent.mkdir(parents=True, exist_ok=True)
    img.save(target, quality=82)


def tag_all(work: Work, shots: list[dict], lang: str) -> dict:
    """{shot id: tag}. Each sheet is saved when answered, so a restart asks only for the missing ones."""
    key = lambda s: f"{s['dir'].name}@{s['start']}-{s['end']}"
    memory = read_json(work.cache / "tagged.json", {}) or {}  # by content, so clips added later do not cost a second look
    tags = {s["id"]: {**memory[key(s)], "id": s["id"]} for s in shots if key(s) in memory}
    shots = [s for s in shots if s["id"] not in tags]
    size, waiting = work.cfg["shots_per_sheet"], []
    batches = [shots[i:i + size] for i in range(0, len(shots), size)]

    def look(batch):
        ids = [s["id"] for s in batch]
        pic = work.cache / "sheets" / f"{digest(ids, [str(s['dir'].name) for s in batch], [s['start'] for s in batch])}.jpg"
        if not pic.exists():
            sheet(work, batch, pic)

        def check(a):
            rows = a.get("shots") if isinstance(a, dict) else None
            if not isinstance(rows, list) or not all(isinstance(r, dict) for r in rows):
                return ['Use the form {"shots":[...]}.']
            got = [r.get("id") for r in rows]
            bad = [f"{i} is missing" for i in ids if i not in got] + [f"{i} is not on this sheet" for i in got if i not in ids]
            for r in rows:
                if r.get("kind") not in KINDS:
                    bad.append(f"{r.get('id')}: kind must be one of {', '.join(KINDS)}")
                if not isinstance(r.get("score"), (int, float)) or not 1 <= r["score"] <= 5:
                    bad.append(f"{r.get('id')}: score must be 1 to 5")
                if not str(r.get("what") or "").strip():
                    bad.append(f"{r.get('id')}: what is empty")
            return bad
        return ask(work, "tag", PROMPT.format(lang=lang, kinds=", ".join(KINDS), ids=", ".join(ids)), [pic], check)

    with ThreadPoolExecutor(max(1, work.cfg["questions_at_once"])) as pool:
        todo = {pool.submit(look, b): b for b in batches}
        try:
            for n, job in enumerate(as_completed(todo), 1):
                try:
                    a = job.result()
                except Waiting as w:
                    waiting.append(str(w))
                    continue
                own = {s["id"]: s for s in todo[job]}
                for r in a["shots"]:
                    tags[r["id"]] = r
                    memory[key(own[r["id"]])] = r
                write_json(work.cache / "tagged.json", memory)
                say(f"  tagged sheet {n}/{len(batches)}")
        except BaseException:  # one sheet failed for good: do not start the others
            pool.shutdown(wait=False, cancel_futures=True)
            raise
    if waiting:
        raise Waiting(f"{len(waiting)} 张小图等 AI 打标签")
    write_json(work.cache / "tags.json", tags)
    return tags
