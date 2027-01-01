"""Commands: setup, run, voice, check, status. JsonCut starts this program (server/rough.ts) and reads state.json."""
import argparse, json, re, sys, time
from pathlib import Path

from . import __version__, state
from .common import AUDIO, Stop, Work, app_home, find_jsoncut, keep_awake, load_config, read_json, run_ffmpeg, say, utf8_output, write_text


def recap_text(work: Work, given: str, footage: Path, ear) -> tuple[str, set]:
    """Recap: a sentence, a text file or a recording. Without one, recap.* in the footage folder is used."""
    if given and not (len(given) < 400 and Path(given).is_file()):
        return given, set()
    if given:
        f = Path(given)
    else:
        f = next((p for p in sorted(footage.glob("recap*")) if p.suffix.lower() in AUDIO | {".txt", ".md"}), None)
    if not f:
        return "", set()
    if f.suffix.lower() in (".txt", ".md"):
        return f.read_text("utf-8-sig"), {f.resolve()}
    from .speech import mark_repeats, read_wav
    wav = work.cache / "recap.wav"
    run_ffmpeg(["-v", "error", "-i", f, "-vn", "-ac", "1", "-ar", "16000", wav])
    lines = ear().listen(read_wav(wav))
    for n, l in enumerate(lines):
        l["id"] = f"R{n}"
    mark_repeats(lines, work.cfg)
    text = "\n".join(l["text"] for l in lines if not l["drop"])
    write_text(work.cache / "recap.txt", text)
    return text, {f.resolve()}


def read_names(given: str, footage: Path) -> dict:
    """The user's list, one name a line: right = wrong, wrong. Without one, 名单.txt or names.txt in the footage folder is used."""
    if given and len(given) < 400 and Path(given).is_file():
        given = Path(given).read_text("utf-8-sig")
    elif not given:
        f = next((f for n in ("名单.txt", "names.txt") if (f := footage / n).is_file()), None)
        given = f.read_text("utf-8-sig") if f else ""
    names = {}
    for line in re.split(r"[\n;；]", given):
        right, _, wrong = re.sub(r"[（(].*?[)）]", "", line.split("#")[0]).replace("＝", "=").partition("=")
        if right.strip():
            names.setdefault(right.strip(), []).extend(w.strip() for w in re.split(r"[,，、/]", wrong) if w.strip())
    return names


def load_day(work: Work, media: dict, need_shots: bool = True) -> dict:
    """Join what is known about every clip and give lines and shots their ids."""
    from .media import clip_dir
    from .captions import correct
    from .speech import mark_repeats, speech_file
    ln = sn = 0
    clips = []
    for c in media["clips"]:
        d = clip_dir(work, c)
        speech = read_json(speech_file(work.cfg, d)) or read_json(d / "speech.json")  # the second is from version 0.1.0
        shots = read_json(d / "shots.json") if need_shots else []
        if speech is None or shots is None:
            raise Stop("语音设置和上次不一样了，先对这个文件夹重新运行一次粗剪。")
        correct(work, d, speech["lines"])
        for l in speech["lines"]:
            ln += 1
            l["id"] = f"L{ln:03d}"
        for s in shots:
            sn += 1
            s["id"], s["dir"] = f"S{sn:03d}", d
        clips.append({**c, "snr": speech["snr"], "lines": speech["lines"], "shots": shots})
    from .build import set_boost
    for c in clips:
        mark_repeats(c["lines"], work.cfg)
        set_boost(work.cfg, c)
    return {"clips": clips}


def attach(day: dict, tags: dict) -> None:
    """Three frames cannot show whether someone talks, the sound can."""
    for c in day["clips"]:
        for s in c["shots"]:
            talk = sum(max(0, min(l["end"], s["end"]) - max(l["start"], s["start"])) for l in c["lines"] if l["drop"] != "probably no speech")
            kind = tags[s["id"]]["kind"]
            s["tag"] = {**tags[s["id"]], "kind": "presenter" if kind == "people" and talk > 0.3 * (s["end"] - s["start"]) else kind}


def analyse(work: Work, footage: Path, recap: str, listener, shots=lambda text: True):
    from . import media as m
    from .speech import transcribe
    with work.stage("index") as rec:
        text, own = recap_text(work, recap, footage, listener)
        media = m.index(work, footage, own)
        if not media["clips"]:
            raise Stop(f"{footage} 里没有能用的视频")
        rec.update(clips=len(media["clips"]), footage_seconds=round(sum(c["duration"] for c in media["clips"])),
                   gigabytes=round(sum(c["bytes"] for c in media["clips"]) / 1e9, 2))
        say(f"  {rec['clips']} clips, {rec['footage_seconds'] / 60:.1f} min, {rec['gigabytes']} GB")
    with work.stage("small copies"):
        m.make_proxies(work, footage, media)
    for p in media["problems"]:
        say(f"  SKIPPED {p['file']}: {p['problem']}")
    with work.stage("speech") as rec:
        lines = [transcribe(work, c, m.clip_dir(work, c), listener) for c in media["clips"]]
        rec["lines"] = sum(len(s["lines"]) for s in lines)
    if work.cfg["check_captions"] or work.cfg["names"]:
        from .captions import proofread
        with work.stage("captions") as rec:
            if work.cfg["check_captions"]:
                say("  轻模型检查字幕：字幕文字和小图会交给 AI")
            done = [f["done"] for f in proofread(work, media, text)["fixes"]]
            rec.update(changed=done.count("changed"), noted=done.count("note"))
            say(f"  改了 {done.count('changed')} 处，另有 {done.count('note')} 处只提示")
    if not shots(text):
        return media, load_day(work, media, False), text
    with work.stage("shots") as rec:
        rec["shots"] = sum(len(m.split_shots(work, c, s["lines"])) for c, s in zip(media["clips"], lines))
    return media, load_day(work, media), text


def cmd_run(a) -> None:
    from .build import build
    from .plan import make_plan
    from .speech import language
    from .tag import tag_all
    footage = Path(a.folder).resolve()
    if not footage.is_dir():
        raise Stop(f"文件夹不存在：{footage}")
    out = Path(a.out).resolve() if a.out else footage.parent / f"{footage.name}-cut"
    if out == footage:
        raise Stop("输出目录不能就是素材文件夹。")
    cfg = load_config(footage, out)
    for key in ("minutes", "tagger", "planner", "tag_model", "plan_model"):
        if getattr(a, key) is not None:
            cfg[key] = getattr(a, key)
    cfg["names"] = read_names(a.names or "", footage) or cfg["names"]
    if a.keep:
        cfg["minutes"] = 0
    if a.no_caption_check:
        cfg["check_captions"] = False
    if a.full_preview:
        cfg["preview"] = "full"
    short = cfg["minutes"] > 0
    if short and a.minutes is None:
        say(f"minutes = {cfg['minutes']:g} is set in nightcut.toml, so this makes a SHORT film of picked moments. Take that line out, or add --keep, to keep everything.")
    work = Work(out, cfg)
    work.lock()
    state.begin(work.cache, footage=str(footage), out=str(out))
    write_text(work.cache / "footage.txt", str(footage))
    for old in (work.cache / "answers").glob("*.request.md"):  # questions from an earlier try are asked again if still open
        old.unlink()
    keep_awake()
    ears = []

    def listener():
        if not ears:
            from .speech import engine
            ears.append(engine(cfg)(cfg))
        return ears[0]
    media, day, recap = analyse(work, footage, a.recap or "", listener, lambda text: short or bool(text.strip()))
    if a.until == "analyse":
        return
    if not short and not recap.strip():
        keep_all(work, footage, media, day, [], None, not a.no_render)
        return
    shots = [s for c in day["clips"] for s in c["shots"]]
    if not short:
        say("按故事排画面：小图和转写文字会交给 AI")
    lang = language([recap] if recap.strip() else [l["text"] for c in day["clips"] for l in c["lines"]])
    with work.stage("tags"):
        tags = tag_all(work, shots, lang)
        attach(day, tags)
    if not short:
        from .story import match, split_story
        with work.stage("story") as rec:
            points = split_story(work, recap)
            found = match(work, points, day)
            rec.update(points=len(points))
        keep_all(work, footage, media, day, points, found, not a.no_render)
        return
    with work.stage("plan"):
        plan = make_plan(work, day, recap)
    with work.stage("project"):
        target = build(work, footage, day, plan, recap)
    finish(work, target, media, day, plan, not a.no_render)


def keep_all(work: Work, footage: Path, media: dict, day: dict, points: list, found: dict | None, render: bool) -> None:
    from .check import inspect
    from .keep import build_keep, report as keep_report
    with work.stage("project") as rec:
        target, account = build_keep(work, footage, media, day, points, found)
        rec.update(kept=account["kept_seconds"], removed=account["removed_seconds"])
    with work.stage("check") as rec:
        seen = inspect(work, target, render) if find_jsoncut(work.cfg) else \
            {"errors": [], "warnings": ["JsonCut was not found, so the project was not checked or rendered"]}
        rec["errors"], rec["warnings"] = len(seen["errors"]), len(seen["warnings"])
    write_text(work.out / "report.md", keep_report(work, target, media, account, seen))
    state.update(project=str(target), report=str(work.out / "report.md"), kept=account["kept_seconds"], footage_seconds=account["footage_seconds"],
                 warnings=seen["warnings"][:20], preview=seen.get("film"))
    say(f"Kept {account['kept_seconds'] / 60:.1f} of {account['footage_seconds'] / 60:.1f} min")
    say(f"Project: {target}")
    say(f"Report:  {work.out / 'report.md'}")
    for e in seen["errors"]:
        say(f"  PROBLEM {e}")
    if seen["errors"]:
        raise Stop("工程写好了，但体检发现问题，见 report.md。")


def finish(work: Work, target: Path, media: dict, day: dict, plan: dict, render: bool) -> None:
    from .check import inspect
    with work.stage("check") as rec:
        if find_jsoncut(work.cfg):
            seen = inspect(work, target, render)
        else:
            seen = {"errors": [], "warnings": ["JsonCut was not found, so the project was not checked or rendered"]}
        rec["errors"], rec["warnings"] = len(seen["errors"]), len(seen["warnings"])
    write_text(work.out / "report.md", report(work, target, media, day, plan, seen))
    state.update(project=str(target), report=str(work.out / "report.md"), warnings=seen["warnings"][:20], preview=seen.get("film"))
    say(f"Project: {target}")
    say(f"Report:  {work.out / 'report.md'}")
    for e in seen["errors"]:
        say(f"  PROBLEM {e}")
    if seen["errors"]:
        raise Stop("工程写好了，但体检发现问题，见 report.md。")


def report(work, target, media, day, plan, seen) -> str:
    from .captions import report as captions_report
    p = read_json(target)
    notes = [n for n in p["annotations"] if not n.get("resolved")]
    used = {c.get("name", "")[:4] for t in p["tracks"] for c in t["clips"]}
    spare = [s for c in day["clips"] for s in c["shots"] if s["tag"]["score"] >= 4 and s["id"] not in used and s["tag"]["kind"] != "presenter"]
    log = {}
    for line in (work.cache / "log.jsonl").read_text("utf-8").splitlines():
        r = json.loads(line)
        if r["ok"]:
            log[r["stage"]] = log.get(r["stage"], 0) + r["seconds"]
    usage = [json.loads(x) for x in (work.cache / "usage.jsonl").read_text("utf-8").splitlines()] if (work.cache / "usage.jsonl").exists() else []
    out = [f"# {p['meta']['title']}", "", f"Open `{target.name}` in JsonCut. Length {seen.get('seconds', 0):.0f} s."
           + (f" Preview: `{seen['film']}`" if seen.get("film") else ""), "", "## For you to decide"]
    out += [f"- {n['time']:.0f} s: {n['text']}" for n in notes] + [f"- {q}" for q in plan.get("questions") or []] or ["- nothing"]
    out += ["", "## Check", *(f"- PROBLEM: {e}" for e in seen["errors"]), *(f"- {w}" for w in seen["warnings"])]
    if seen.get("sync"):
        sure = [s for s in seen["sync"] if s["match"] >= 0.5]
        worst = max((abs(s["ms"]) for s in sure), default=0)
        out.append(f"- voice against original, {len(sure)} places measured: at most {worst} ms apart")
    out += [f"- not used: {x['file']} ({x['problem']})" for x in media["problems"]]
    out += captions_report(work)
    out += ["", "## Sections"]
    out += [f"- **{s.get('name', '')}**: {s.get('why', '')}" for s in plan["sections"]]
    out += ["", "## Good shots that were left out", *(f"- {s['id']} {s['tag']['what']}" for s in spare[:20])]
    out += ["", "## Time", *(f"- {k}: {v:.0f} s" for k, v in log.items())]
    if usage:
        out.append(f"- Claude: {len(usage)} questions, {sum(u.get('in', 0) for u in usage)} tokens read, {sum(u.get('out', 0) for u in usage)} written")
    return "\n".join(out) + "\n"


def opened(a) -> tuple[Work, Path, dict]:
    out = Path(a.out).resolve()
    if not (out / ".nightcut/footage.txt").exists():
        raise Stop(f"{out} 不是粗剪的输出目录")
    footage = Path((out / ".nightcut/footage.txt").read_text("utf-8"))
    return Work(out, load_config(footage, out)), footage, read_json(out / ".nightcut/media.json")


def cmd_voice(a) -> None:
    from .build import add_voice
    from .check import inspect
    from .speech import engine
    work, footage, media = opened(a)
    work.lock()
    state.begin(work.cache, footage=str(footage), out=str(work.out))
    files = [Path(f) for f in a.files]
    for f in files:
        if not f.is_file():
            raise Stop(f"文件不存在：{f}")
    target = Path(a.project).resolve() if a.project else work.project
    state.update(project=str(target))
    if (read_json(work.cache / f"slots-{target.stem}.json") or {}).get("keep"):
        from .keep import add_voice_keep
        with work.stage("voice"):
            for line in add_voice_keep(work, files, engine(work.cfg)(work.cfg), target):
                say("  " + line)
        seen = inspect(work, target, not a.no_render)
        for x in [*seen["errors"], *seen["warnings"]][:20]:
            say("  " + x)
        if seen["errors"]:
            raise Stop("体检发现问题。")
        return
    day = load_day(work, media)
    attach(day, read_json(work.cache / "tags.json"))
    with work.stage("voice"):
        for line in add_voice(work, footage, day, files, engine(work.cfg)(work.cfg), target):
            say("  " + line)
    seen = inspect(work, target, not a.no_render)
    for x in [*seen["errors"], *seen["warnings"]]:
        say("  " + x)
    if seen.get("sync"):
        say(f"  voice against original: at most {max(abs(s['ms']) for s in seen['sync'])} ms apart")
    if seen["errors"]:
        raise Stop("体检发现问题。")


def cmd_check(a) -> None:
    from .check import inspect
    work, _, _ = opened(a)
    seen = inspect(work, Path(a.project).resolve() if a.project else work.project, not a.no_render)
    print(json.dumps(seen, ensure_ascii=False, indent=1))
    if seen["errors"]:
        sys.exit(1)


def cmd_status(a) -> None:
    work, footage, media = opened(a)
    print(f"footage {footage}\nclips {len(media['clips'])}, skipped {len(media['problems'])}")
    for line in (work.cache / "log.jsonl").read_text("utf-8").splitlines()[-12:]:
        r = json.loads(line)
        print(f"{r['at']}  {'ok   ' if r['ok'] else 'STOP '} {r['stage']:13} {r['seconds']:8.1f} s  {r.get('error', '')}")
    waiting = [f for f in (work.cache / "answers").glob("*.request.md") if not f.with_name(f.name.replace(".request.md", ".json")).exists()]
    if waiting:
        print(f"{len(waiting)} questions wait for an agent in {work.cache / 'answers'}")


def cmd_setup(a) -> None:
    from .llm import ask_claude, claude_command
    from .speech import download
    cfg = load_config()
    download(cfg)
    say("speech model: ready")
    run_ffmpeg(["-version"])
    say("ffmpeg: ready")
    say("JsonCut: " + (" ".join(find_jsoncut(cfg)) if find_jsoncut(cfg) else "NOT FOUND"))
    say("Claude Code: " + (claude_command(cfg) or "NOT FOUND"))
    if a.test_claude:
        import tempfile
        from PIL import Image
        with tempfile.TemporaryDirectory() as t:
            work, pic = Work(Path(t), cfg), Path(t) / "red.png"
            Image.new("RGB", (300, 200), "red").save(pic)
            for model in (cfg["tag_model"], cfg["plan_model"]):
                answer, used = ask_claude(work, model, 'Which colour fills the picture? Answer {"colour":"..."}', [pic])
                say(f"Claude Code with {model}: {answer} {used}")


def main() -> int:
    from .llm import PROVIDERS
    utf8_output()
    p = argparse.ArgumentParser(prog="nightcut", description="Turn a day of travel clips into an editable JsonCut rough cut: waste goes, the rest stays in order.")
    p.add_argument("--version", action="version", version=__version__)
    sub = p.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("setup", help="download the speech model and look for JsonCut and Claude Code")
    s.add_argument("--test-claude", action="store_true", help="send one tiny test question to each model")
    s.set_defaults(go=cmd_setup)
    s = sub.add_parser("run", help="make the rough cut; run it again to continue after a stop")
    s.add_argument("folder")
    s.add_argument("--recap", help="your story of the day: text, a .txt file or a recording. The shots are put in its order")
    s.add_argument("--names", help="names and places as you write them: text or a .txt file, one a line, right = wrong, wrong")
    s.add_argument("--out", help="default: <folder>-cut next to the footage")
    s.add_argument("--minutes", type=float, help="make a short film of about this length instead of keeping everything")
    s.add_argument("--keep", action="store_true", help="keep everything but the certain waste, even if nightcut.toml has minutes")
    s.add_argument("--no-caption-check", action="store_true", help="leave the captions as they were understood, nothing goes to Claude for them")
    s.add_argument("--full-preview", action="store_true", help="render all of a long project, this takes long and much memory")
    s.add_argument("--tagger", choices=[*PROVIDERS, "files"])
    s.add_argument("--planner", choices=[*PROVIDERS, "files"])
    s.add_argument("--tag-model", help="the light model: pictures and captions")
    s.add_argument("--plan-model", help="the strong model: the story")
    s.add_argument("--until", choices=["analyse"])
    s.add_argument("--no-render", action="store_true")
    s.set_defaults(go=cmd_run)
    s = sub.add_parser("voice", help="put narration that you recorded later into its gaps")
    s.add_argument("out")
    s.add_argument("files", nargs="+")
    s.add_argument("--project")
    s.add_argument("--no-render", action="store_true")
    s.set_defaults(go=cmd_voice)
    s = sub.add_parser("check", help="check and render the project as it is now")
    s.add_argument("out")
    s.add_argument("--project")
    s.add_argument("--no-render", action="store_true")
    s.set_defaults(go=cmd_check)
    s = sub.add_parser("status", help="what is done, what waits")
    s.add_argument("out")
    s.set_defaults(go=cmd_status)
    a = p.parse_args()
    from .llm import Waiting
    try:
        a.go(a)
    except Waiting as e:
        state.end("waiting", str(e))
        say(f"WAITING: {e}")
        return 3
    except Stop as e:
        state.end("failed", str(e))
        say(f"STOPPED: {e}")
        return 1
    except Exception as e:
        import traceback
        traceback.print_exc()
        state.end("failed", f"意外错误 {type(e).__name__}: {e}"[:600])
        say("STOPPED by an unexpected error. Finished steps are saved: run the same command to continue, and keep the text above.")
        return 2
    except KeyboardInterrupt:
        state.end("cancelled", "")
        say("STOPPED by you. Run the same command to continue.")
        return 130
    state.end("done", "")
    return 0


if __name__ == "__main__":
    sys.exit(main())
