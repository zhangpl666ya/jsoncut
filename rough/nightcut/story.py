"""The traveller tells the story, the program finds the pictures for it. The model only answers with ids and how sure it is."""
import re

from concurrent.futures import ThreadPoolExecutor

from .common import Stop, Work, say, write_json
from .llm import Waiting, ask
from .plan import clip_text
from .speech import bare

BATCH, BEFORE = 120, 8     # shots per question, and how many of the ones before are shown again
SURE, FAIR, WEAK = 0.7, 0.5, 0.4   # see enough()
LOOK = 0.6                         # below this the report and the notes ask to look at it

SPLIT = """Below is the story a traveller tells about a day. Divide it into its story points: one event, place or moment each, in the traveller's order.
Copy the words exactly, all of them, nothing added, nothing changed, nothing left out. Joined together the points have to give the story again.
Answer with this JSON only: {{"points":["...","..."]}}

# Story
{story}
"""

MATCH = """A traveller tells the story of a day in points (B ids). Below them is a part of what was filmed, in time order. S ids are shots with what they show, the lines below a shot are what is said in it.

For EVERY shot say which points it could illustrate. A shot fits when its picture or its words show or speak about that very event, place or thing. Several shots may fit one point: name them all, do not choose the best. A shot may fit several points. A point often names several things, and people remember details wrongly: a shot that shows or speaks about only one of its main things still fits, with 0.4 to 0.6, even when the time of day, the place or the company is different (the point says "fireworks on the beach at night", someone in a shot says "look, fireworks"). Do not leave such a shot out, the traveller decides. What only shares the general surroundings, or belongs to another moment, stays empty. It is normal that many shots fit nothing and that a point has no shot. Never force a match.

Answer with this JSON only, one entry for each of these {count} shots, {first} to {last}. The number is how sure you are, 0.0 to 1.0:
{{"shots":{{"S001":[["B1",0.9]],"S002":[],"S003":[["B2",0.6],["B4",0.5]]}}}}

# Story points
{points}

# Filmed
{material}
"""


def enough(found: dict) -> dict:
    """What counts as found. A point that has a sure shot takes no guesses below FAIR, one without takes them down to WEAK."""
    good = {b for fits in found.values() for b, sure in fits if sure >= SURE}
    return {x: [[b, sure] for b, sure in fits if sure >= (FAIR if b in good else WEAK)] for x, fits in found.items()}


def split_story(work: Work, story: str) -> list[str]:
    """Points in the traveller's own words. If the model changes a word, the sentences are used as they are."""
    def check(a):
        p = a.get("points") if isinstance(a, dict) else None
        if not isinstance(p, list) or not p or not all(isinstance(x, str) and bare(x) for x in p):
            return ['Use the form {"points":["..."]}.']
        return [] if bare("".join(p)) == bare(story) else ["The points joined together are not the story word for word."]
    sentences = [s.strip() for s in re.split(r"(?<=[。！？!?\n])|(?<=\.)\s+", story) if bare(s)]
    if len(bare(story)) < 12:
        return sentences
    try:
        return [p.strip() for p in ask(work, "plan", SPLIT.format(story=story.strip()), [], check)["points"]]
    except Waiting:
        raise
    except Stop as e:
        if "mistakes" not in str(e):
            raise
        say("  the story is divided by its sentences")
        return sentences


def match(work: Work, points: list[str], day: dict) -> dict:
    """{shot id: [[number of the point, how sure], ...]}, best first, those below WEAK too. Every shot has an entry."""
    rows = [(s["id"], c, s) for c in day["clips"] for s in c["shots"]]
    names = {f"B{n}": n - 1 for n in range(1, len(points) + 1)}
    found, batches = {}, [(i, rows[i:i + BATCH]) for i in range(0, len(rows), BATCH)]

    def one(job):
        i, batch = job
        ids = [r[0] for r in batch]

        def check(a):
            got = a.get("shots") if isinstance(a, dict) else None
            if not isinstance(got, dict):
                return ['Use the form {"shots":{"S001":[["B1",0.9]]}}.']
            bad = [f"{x} is missing" for x in ids if x not in got] + [f"{x} is not one of the shots asked for" for x in got if x not in ids]
            for x, fits in got.items():
                if not isinstance(fits, list) or not all(isinstance(f, list) and len(f) == 2 for f in fits):
                    bad.append(f'{x}: use [["B1",0.9]] or []')
                    continue
                for b, sure in fits:
                    if not isinstance(b, str) or b not in names:
                        bad.append(f"{x}: the point {b} does not exist")
                    if isinstance(sure, bool) or not isinstance(sure, (int, float)) or not 0 <= sure <= 1:
                        bad.append(f"{x}: how sure has to be 0.0 to 1.0")
            return bad
        text = clip_text(work, batch)
        if i:
            text = "(for orientation only, do not answer for these)\n" + clip_text(work, rows[max(0, i - BEFORE):i]) + "\n\n(answer for the following)\n" + text
        a = ask(work, "plan", MATCH.format(count=len(ids), first=ids[0], last=ids[-1], material=text,
                                          points="\n".join(f"B{n}: {p}" for n, p in enumerate(points, 1))), [], check)
        return a["shots"]

    waiting = None
    with ThreadPoolExecutor(max(1, int(work.cfg["questions_at_once"]))) as pool:
        for k, job in enumerate([pool.submit(one, b) for b in batches], 1):
            try:
                shots = job.result()
            except Waiting as e:  # let all the questions be written, then wait for all the answers
                waiting = e
                continue
            except BaseException:
                pool.shutdown(cancel_futures=True)
                raise
            for x, fits in shots.items():
                best = {}
                for b, sure in fits:
                    best[names[b]] = max(sure, best.get(names[b], 0))
                found[x] = sorted(([b, s] for b, s in best.items() if s > 0), key=lambda f: (-f[1], f[0]))
            say(f"  matched {k}/{len(batches)}")
    if waiting:
        raise waiting
    write_json(work.cache / "story.json", {"points": points, "shots": found})
    return found
