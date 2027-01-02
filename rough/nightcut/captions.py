"""The light model proofreads what was understood: it sees the lines around and small pictures of the same moment.
It only names a piece of a line and what was really said. Whether that is believed is decided here, and no time is ever changed."""
import difflib, re
from concurrent.futures import ThreadPoolExecutor

from .common import Stop, Work, digest, read_json, say, write_json
from .llm import Waiting, ask
from .media import clip_dir
from .speech import KANA, LATIN, PUNCT, bare, join, reading, size, speech_file, units

BATCH, AROUND = 40, 8      # lines per question, and how many before and after are shown with them
SURE = 0.75                # below this it is only noted
NEAR = 0.65                # words that sound only nearly the same: changed only to a word of the story
SAME = [set("的地得"), set("他她它"), set("吗嘛"), set("啊呀阿"), set("做作"), set("哦噢喔")]   # a matter of spelling, nobody heard wrongly

ABOUT = """Below is everything a speech recogniser understood in one video, {lang} and maybe other languages. It makes mistakes: it writes another word that sounds the same.

Read all of it and say what it is about, so that someone can proofread it later. Name the words that come back often or matter here: things, animals, places, tools, people. For a name that is written in several ways give the one that is most likely right. Where a word makes no sense, look for one with exactly the same sound that does ("the bare attacked us" is about a bear). Name only what the text supports.
Do not work out who somebody is. List a name only as a word that is said, and only other writings with nearly the same sound as its "also_written".
{names}{story}
Answer with this JSON only:
{{"about":"one or two sentences","words":[{{"word":"...","also_written":["..."],"what":"person, animal, place, thing or other"}}]}}

# Understood
{text}
"""

PROMPT = """Proofread the captions of a video. A speech recogniser wrote them from the sound. It sometimes writes another word that SOUNDS alike, which makes no sense in this place. Find those words.

The picture shows moments of the video, each with the id of the line that is spoken just then. Use it together with the lines around: what is there to be seen, what do they talk about?

Rules
1. Report a word only when it is certainly or probably not what was said, and you know what was said instead. What you put in has to sound like what stands there. Look first for a word with exactly the same sound and as many characters, and only then for one that sounds nearly the same.
2. Spoken language is not a mistake. Leave slang, swearing, stutter, repeated words, filler words, unfinished sentences, odd word order and missing words as they are. Do not polish, shorten, complete, translate or change punctuation. Keep the language that is spoken, also inside a mixed line.
3. Leave 的/地/得, 他/她/它 and the like alone. Leave numbers as they are.
4. A line that is nonsense as a whole and that you cannot hear in your head: leave it. Never guess a new sentence.
5. Never work out who a person is, not from looks, voice or behaviour. A name of a person stays as it is. The only exception is a name of the traveller's list below: when a word sounds like it and somebody is plainly called or spoken of by name there, give the writing of the list.
6. Most lines are right. An empty list is a good answer.

"from" is copied exactly out of the line, as short as possible, but whole words, and long enough to stand in the line only once. "to" replaces it. "proof" is "picture" when the picture shows the thing, "story" when the traveller's story or the word list names it, "lines" when lines nearby do, otherwise "sense". "sure" is 0.0 to 1.0: 0.9 and more only when nothing else is possible.

{{"fixes":[{{"id":"L012","from":"...","to":"...","why":"short reason","proof":"picture","sure":0.9}}]}}

What the video is about: {about}
Words that matter in it (found by a program, may be wrong): {words}
{names}{story}
# Lines to proofread: {first} to {last}. Those marked (around) are only there to understand the others.
{text}

Answer with the JSON only."""


# ---- what is believed
def sound(text: str) -> str:
    """How it sounds, roughly: pinyin without tones and without what speakers and recognisers mix up."""
    out = []
    for r in reading(text):
        r = re.sub(r"^(z|c|s)h", r"\1", r)
        r = re.sub(r"^n(?=[aeiouv])", "l", re.sub(r"^r", "l", r))
        out.append(re.sub(r"([aeiou])ng$", r"\1n", r))
    return "".join(out)


def alike(a: str, b: str) -> float:
    return difflib.SequenceMatcher(None, sound(a), sound(b), autojunk=False).ratio()


def place(words: list, piece: str) -> tuple[int, int] | None | str:
    """Which words of the line the piece covers: (first, last + 1). None: not there, "twice": not clear which."""
    want, found = bare(piece), []
    texts = [bare(w[0]) for w in words]
    for a in range(len(texts)):
        have = ""
        for b in range(a, len(texts)):
            have += texts[b]
            if have == want and texts[a] and texts[b]:
                found.append((a, b + 1))
                break
            if not want.startswith(have):
                break
    return None if not want or not found else found[0] if len(found) == 1 else "twice"


def core(a: list, b: list) -> tuple[list, list]:
    """Both without what they share at the ends."""
    while a and b and a[0] == b[0]:
        a, b = a[1:], b[1:]
    while a and b and a[-1] == b[-1]:
        a, b = a[:-1], b[:-1]
    return a, b


def judge(line: dict, fix: dict, text: str = "", story: str = "", people=(), names=()) -> str:
    """"" = change it, "note" = only tell the user, "name" = a doubt about a name, told once for all, anything else = why it is thrown away. A wrong change is worse than a missed one.
    text: all that was understood. people: words said as names of persons, names: the traveller's list. Only the traveller knows how a name is written."""
    spot = place(line["words"], fix["from"])
    if spot is None:
        return "not in the line"
    whole = bare(fix["to"])
    old, new = core(units(bare(fix["from"])), units(whole))
    if not old and not new:
        return "changes nothing"
    a, b = "".join(old), "".join(new)
    if any(set(a) <= s and set(b) <= s for s in SAME if a and b):
        return "only spelling"
    if not new or not old:  # leaving out or adding words is not proofreading
        return "adds or drops words"
    if max(len(old), len(new)) > 6 or size(a) > max(4, 0.6 * size(line["text"])):
        return "too large"
    near = alike(a, b)
    if near < 0.35 and not (KANA.search(line["text"]) and re.search(r"[\u4e00-\u9fff]", a + b)):  # kanji in Japanese have other readings
        return "sounds different"
    listed = any(new_name(bare(p), bare(fix["from"]), whole) for p in names)
    told = len(whole) >= 2 and (whole in bare(story) or listed)
    if listed or any(new_name(bare(p), bare(fix["from"]), whole) for p in people):
        if spot == "twice" or fix["sure"] < SURE or len(old) != len(new) or not told:
            return "name"
    elif spot == "twice" or fix["sure"] < SURE or len(old) != len(new):
        return "note"
    if KANA.search(line["text"]):  # how kanji are read is not known here, kana are compared as they are
        return "" if near >= 0.99 and all(KANA.match(u) for u in old + new) else "note"
    if any(LATIN.match(u) for u in old + new):
        return "" if near >= 0.8 and (told or fix["proof"] == "picture") else "note"
    if near >= 0.99:
        return ""
    # only nearly the same sound: a word of the story, part of it understood rightly, and not something that is said all the time
    return "" if told and near >= NEAR and len(new) < len(units(whole)) and (listed or bare(text).count(bare(fix["from"])) <= 2) else "name" if listed else "note"


def new_name(name: str, old: str, new: str) -> bool:
    return bool(name) and (name in new and name not in old or new in name)


def sure_words(known: dict, lines: list[dict], people: list) -> list[dict]:
    """Words of three signs or more that the word list gives in two spellings of the same sound. The model does not find each of them each time."""
    out = []
    for w in known["words"]:
        for wrong in map(str, w.get("also_written") or []):
            a, b = bare(wrong), bare(w["word"])
            if a == b or len(units(a)) < 3 or len(units(a)) != len(units(b)) or w["word"] in people or KANA.search(a + b) or LATIN.search(a + b) or alike(a, b) < 0.99:
                continue
            out += [{"id": l["id"], "from": a, "to": b, "why": "同一个词在全片里的另一种写法", "proof": "list", "sure": 0.9} for l in lines if a in bare(l["text"])]
    return out


def from_list(names: dict, lines: list[dict]) -> list[tuple[dict, str, str]]:
    """(line, wrong, right): what the traveller calls wrong, and other writings of a name of three signs or more with exactly its sound."""
    out = []
    for right, wrong in names.items():
        r = units(bare(right))
        for l in lines:
            found = [w for w in wrong if everywhere(l, w, right)]
            if len(r) >= 3 and not KANA.search(l["text"]) and not LATIN.search(right):
                u = units(bare(l["text"]))
                for i in range(len(u) - len(r) + 1):
                    w = "".join(u[i:i + len(r)])
                    if w != bare(right) and w not in found and alike(w, bare(right)) >= 0.99:
                        found.append(w)
            out += [(l, w, right) for w in found]
    return out


def everywhere(line: dict, piece: str, new: str) -> list[tuple[int, int]]:
    """All places of a wrong name in a line, the last first. Inside the right name it is not wrong."""
    words, whole, out = line["words"], bare(new), []
    texts = [bare(w[0]) for w in words]
    for a in range(len(words)):
        spot = place(words[a:a + len(bare(piece))], piece)
        if isinstance(spot, tuple) and spot[0] == 0:
            b, around = a + spot[1], len(whole)
            left, mid = "".join(texts[max(0, a - around):a]), bare(piece)
            right = "".join(texts[b:b + around])
            k = whole.find(mid)
            inside = k >= 0 and left.endswith(whole[:k]) and right.startswith(whole[k + len(mid):])
            if not inside and (not out or a >= out[-1][1]):
                out.append((a, b))
    return out[::-1]


def put_all(line: dict, piece: str, new: str) -> int:
    return sum(put(line, piece, new, spot) for spot in everywhere(line, piece, new))


def put(line: dict, piece: str, new: str, spot=None) -> bool:
    """Replace the words, keep their time and the punctuation behind them. One sign for one sign keeps each time, otherwise they share it."""
    spot = spot or place(line["words"], piece)
    fresh = re.findall(r"[0-9A-Za-z\u00c0-\u024f]+(?:['’][A-Za-z]+)*|[^\W_]|ー", PUNCT.sub(" ", new))
    if not isinstance(spot, tuple) or not fresh:
        return False
    a, b = spot
    old = line["words"][a:b]
    tail = [re.search(r"[^\w'’]*$", w[0])[0] for w in old]
    if len(fresh) == len(old):
        made = [[f + t, w[1], w[2]] for f, t, w in zip(fresh, tail, old)]
    else:
        start, step = old[0][1], (old[-1][2] - old[0][1]) / len(fresh)
        made = [[f, round(start + n * step, 2), round(start + (n + 1) * step, 2)] for n, f in enumerate(fresh)]
        made[-1][0] += tail[-1]
        made[-1][2] = old[-1][2]
    line["words"][a:b] = made
    line["text"] = join(line["words"])
    return True


# ---- asking
def numbered(work: Work, media: dict) -> list[dict]:
    """All lines with the ids that load_day gives them too."""
    out = []
    for c in media["clips"]:
        d = clip_dir(work, c)
        speech = read_json(speech_file(work.cfg, d)) or read_json(d / "speech.json") or {"lines": []}
        out += [{**l, "clip": c, "dir": d, "n": n} for n, l in enumerate(speech["lines"])]
    for n, l in enumerate(out, 1):
        l["id"] = f"L{n:03d}"
    return out


def sheet(lines: list[dict], target) -> None:
    """Up to 24 moments of these lines, at least 3 s apart."""
    import cv2
    from PIL import Image, ImageDraw, ImageFont
    picks, last = [], None
    for l in lines:
        t = (l["start"] + l["end"]) / 2
        if last is None or l["dir"] != last[0] or t - last[1] >= 3:
            picks.append((l, t))
            last = (l["dir"], t)
    picks = [picks[int(i * len(picks) / min(24, len(picks)))] for i in range(min(24, len(picks)))]
    w, h, cols = 384, 216, 4
    img = Image.new("RGB", (cols * w, -(-len(picks) // cols) * h), "black")
    draw, font, films = ImageDraw.Draw(img), ImageFont.load_default(22), {}
    for n, (l, t) in enumerate(picks):
        if l["dir"] not in films:
            films[l["dir"]] = cv2.VideoCapture(str(l["dir"] / "proxy.mp4"))
        film = films[l["dir"]]
        film.set(cv2.CAP_PROP_POS_MSEC, t * 1000)
        ok, g = film.read()
        if ok:
            f = Image.fromarray(cv2.cvtColor(g, cv2.COLOR_BGR2RGB))
            f.thumbnail((w - 4, h - 4))
            img.paste(f, (n % cols * w, n // cols * h))
        draw.text((n % cols * w + 6, n // cols * h + 4), l["id"], fill="yellow", font=font, stroke_width=3, stroke_fill="black")
    for f in films.values():
        f.release()
    target.parent.mkdir(parents=True, exist_ok=True)
    img.save(target, quality=85)


def show(l: dict) -> str:
    return f"{l['id']} {int(l['start'] // 60)}:{int(l['start'] % 60):02d} {l['text']}"


def proofread(work: Work, media: dict, story: str) -> dict:
    names = work.cfg["names"]
    """fixes.json: every suggestion and what became of it. Without Claude the captions stay as they were understood."""
    from .speech import language
    lines = numbered(work, media)
    told = f"\nThe traveller tells this about the day, names in it are right:\n{story.strip()}\n" if story.strip() else ""
    given = ("\nThe traveller's list of names and places, this is how they are written:\n" + "\n".join(f"- {n}" for n in names) + "\n") if names else ""
    result = {"fixes": [], "lines": len(lines), "checked": 0, "problem": "", "names": [], "writings": []}
    for l, wrong, right in from_list(names, lines):
        row = record(l, {"id": l["id"], "from": wrong, "to": right, "why": "名单", "proof": "names", "sure": 1.0})
        if count := put_all(l, wrong, right):
            l.setdefault("heard", row["heard"])
            result["fixes"].append({**row, "done": "changed", "count": count})
    result["names"] = list(names)
    if not lines or not work.cfg["check_captions"]:
        write_json(work.cache / "fixes.json", result)
        return result
    lang = language([l["text"] for l in lines])

    def about(a):
        good = isinstance(a, dict) and isinstance(a.get("words"), list) and all(isinstance(w, dict) and isinstance(w.get("word"), str) for w in a["words"])
        return [] if good else ['Use the form {"about":"...","words":[{"word":"...","also_written":[],"what":"..."}]}.']

    def form(a):
        rows = a.get("fixes") if isinstance(a, dict) else None
        if not isinstance(rows, list):
            return ['Use the form {"fixes":[...]}. When nothing is wrong: {"fixes":[]}.']
        return [f"{r}: id, from and to have to be text and sure a number from 0 to 1" for r in rows
                if not (isinstance(r, dict) and all(isinstance(r.get(k), str) for k in ("id", "from", "to")) and not isinstance(r.get("sure"), bool)
                        and isinstance(r.get("sure"), (int, float)) and 0 <= r["sure"] <= 1)]
    try:
        text = "\n".join(l["text"] for l in lines)
        known = ask(work, "captions", ABOUT.format(lang=lang, story=told, names=given, text=text[:60000]), [], about, waits=[])
    except Waiting:
        raise
    except Stop as e:
        result["problem"] = str(e).splitlines()[0]
        say(f"  字幕保持原样：{result['problem']}")
        write_json(work.cache / "fixes.json", result)
        return result
    people = [n for w in known["words"] if re.search("person|人|name|player", str(w.get("what")), re.I) for n in [w["word"], *map(str, w.get("also_written") or [])]]
    everything = bare(text)
    for w in known["words"]:
        ways = [x for x in dict.fromkeys([w["word"], *map(str, w.get("also_written") or [])]) if x in people and x not in names and bare(x) in everything]
        if ways:
            result["writings"].append(ways)
    words = "; ".join(w["word"] + (f" (also written {', '.join(map(str, w['also_written']))})" if w.get("also_written") else "") for w in known["words"][:60])
    listed = sure_words(known, lines, people)
    parts = [(i, lines[i:i + BATCH]) for i in range(0, len(lines), BATCH)]

    def one(job):
        i, part = job
        pic = work.cache / "sheets" / f"lines-{digest([(l['dir'].name, l['start'], l['id']) for l in part])}.jpg"
        if not pic.exists():
            sheet(part, pic)
        rows = [f"(around) {show(l)}" for l in lines[max(0, i - AROUND):i]] + [show(l) for l in part] + \
               [f"(around) {show(l)}" for l in lines[i + len(part):i + len(part) + AROUND]]
        a = ask(work, "captions", PROMPT.format(about=known.get("about", ""), words=words, story=told, names=given, first=part[0]["id"], last=part[-1]["id"],
                                                text="\n".join(rows)), [pic], form, waits=[])
        return a["fixes"]

    waiting, by_id = None, {l["id"]: l for l in lines}
    with ThreadPoolExecutor(max(1, int(work.cfg["questions_at_once"]))) as pool:
        for (i, part), job in [(p, pool.submit(one, p)) for p in parts]:
            try:
                fixes = job.result()
            except Waiting as e:
                waiting = e
                continue
            except Stop as e:  # do not ask the others in vain; what was answered counts
                result["problem"] = result["problem"] or str(e).splitlines()[0]
                pool.shutdown(wait=False, cancel_futures=True)
                continue
            except BaseException as e:
                if type(e).__name__ == "CancelledError":
                    continue
                pool.shutdown(wait=False, cancel_futures=True)
                raise
            own = {l["id"] for l in part}
            result["checked"] += len(part)
            for f in fixes + [f for f in listed if f["id"] in own and not any(g["id"] == f["id"] and bare(f["from"]) in bare(g["from"]) and judge(by_id[g["id"]], g, text, story, people, names) == "" for g in fixes)]:
                f = {"id": f["id"], "from": f["from"].strip(), "to": f["to"].strip(), "why": str(f.get("why") or ""), "proof": str(f.get("proof") or ""), "sure": f["sure"]}
                if f["id"] not in own:
                    result["fixes"].append({**f, "done": "line was not asked for"})
                    continue
                l = by_id[f["id"]]
                done = judge(l, f, text, story, people, names)
                row = record(l, f)
                if not done:
                    l.setdefault("heard", l["text"])
                    put(l, f["from"], f["to"])
                result["fixes"].append({**row, "done": done or "changed"})
    if waiting:
        raise waiting
    left = "".join(bare(l["text"]) for l in lines)  # as it is now, after the changes
    counted = [[[x, left.count(bare(x))] for x in ways] for ways in result["writings"]]
    result["writings"] = [w for w in ([[x, n] for x, n in ways if n] for ways in counted) if w]
    if result["problem"]:
        say(f"  {len(lines)} 句里只检查了 {result['checked']} 句：{result['problem']}")
    write_json(work.cache / "fixes.json", result)
    return result


def record(l: dict, f: dict) -> dict:
    return {**f, "clip": l["clip"]["id"], "key": l["dir"].name, "n": l["n"], "file": l["clip"]["file"], "start": l["start"], "heard": l.get("heard", l["text"])}


def correct(work: Work, folder, lines: list[dict]) -> None:
    """Used each time the lines are read. What was understood first stays in the speech file and in "heard"."""
    if not work.cfg["check_captions"] and not work.cfg["names"]:
        return
    for f in (read_json(work.cache / "fixes.json") or {"fixes": []})["fixes"]:
        if f["done"] not in ("changed", "note") or f["key"] != folder.name or f["n"] >= len(lines):
            continue
        l = lines[f["n"]]
        if l.get("heard", l["text"]) != f["heard"]:  # from other speech settings
            continue
        if f["done"] == "note":
            l.setdefault("maybe", []).append([f["from"], f["to"]])
        else:
            heard = l.get("heard", l["text"])
            if (put_all if f["proof"] == "names" else put)(l, f["from"], f["to"]):
                l["heard"] = heard


def report(work: Work) -> list[str]:
    r = read_json(work.cache / "fixes.json")
    if not work.cfg["check_captions"] and not work.cfg["names"]:
        return ["", "## 字幕检查", "", "已关闭，字幕是原始识别结果。"]
    if not r:
        return []
    clock = lambda t: f"{int(t) // 60}:{t % 60:04.1f}"
    cell = lambda t: str(t).replace("|", "/").replace("\n", " ")
    out = ["", "## 字幕检查", "", f"共 {r['lines']} 句，" + (f"AI 检查了 {r['checked']} 句。" if work.cfg["check_captions"] else "只按名单改了名字，AI 检查已关闭。") + (f"没有检查完：{r['problem']}。其余保留原字幕，再运行一次会接着检查。" if r["problem"] else "")]
    for what, title in (("changed", "改了的"), ("note", "可能听错，没有改，请看一眼")):
        rows = [f for f in r["fixes"] if f["done"] == what]
        out += ["", f"### {title}：{len(rows)} 处"]
        if rows:
            out += ["", "| 原文件 | 原片时间 | 听成 | " + ("改为" if what == "changed" else "可能是") + " | 原句 | 理由 |", "|---|---|---|---|---|---|"]
            same = {}
            for f in rows:
                same.setdefault((f["file"], f["from"], f["to"]), []).append(f)
            for (name, a, b), fs in same.items():  # the same doubt ten times is one row
                out.append(f"| {cell(name)} | {'、'.join(clock(f['start']) for f in fs)} | {cell(a)} | {cell(b)} | {cell(fs[0]['heard'])} | {cell(fs[0]['why'])} |")
    if r.get("writings"):
        out += ["", "### 名字", "", "程序不判断谁是谁，下面这些当作名字的写法都没有改：" + "；".join("、".join(f"{x} {n} 处" for x, n in ways) for ways in r["writings"]) + "。",
                "想统一的话，在素材文件夹里放一个“名单.txt”，每行写“正确写法 = 误写1、误写2”，再运行一次。"]
    return out
