"""One question to a model, one JSON answer. Answers are kept, so a restart never pays twice.

Who answers is exchangeable. "files": the question is written to a file and whichever AI runs the command answers it.
PROVIDERS: programs on this computer that answer by themselves. A new one is a function (work, model, prompt, images) ->
(answer, usage). It raises Stop when it cannot start, RuntimeError when it has no answer now, ValueError when the answer is no JSON."""
import json, re, shutil, subprocess, time
from pathlib import Path

from .common import Stop, Work, digest, quiet, read_json, say, write_json, write_text


class Waiting(Stop):
    """Request files are written and wait for an agent to answer them."""


def claude_command(cfg: dict) -> str | None:
    return cfg["claude_path"] or shutil.which("claude")


def parse_json(text: str):
    text = re.sub(r"^```\w*\s*|\s*```\s*$", "", text.strip())
    first = min((i for i in (text.find("{"), text.find("[")) if i >= 0), default=-1)
    if first < 0:
        raise ValueError("the answer holds no JSON")
    return json.JSONDecoder().raw_decode(text[first:])[0]


def ask_claude(work: Work, model: str, prompt: str, images: list[Path]) -> tuple[object, dict]:
    exe = claude_command(work.cfg)
    if not exe:
        raise Stop("这台电脑上没有找到 Claude Code。安装并登录，或者加 --ai files 让执行命令的 AI 来答。")
    if images:
        prompt += "\n\nLook at this image with the Read tool first:\n" + "\n".join(str(i.resolve()) for i in images)
    cmd = [exe, "-p", "--model", model, "--output-format", "json", "--tools", "Read" if images else "", "--allowedTools", "Read",
           "--strict-mcp-config", "--no-session-persistence",
           "--system-prompt", "You label and arrange travel video material. Answer with the requested JSON only."]
    try:
        r = subprocess.run(cmd, input=prompt, capture_output=True, text=True, encoding="utf-8", errors="replace",
                           cwd=work.cache, timeout=1800, **quiet())
    except OSError as e:
        raise Stop(f"Claude Code 启动不了（{exe}）：{e}")
    try:
        reply = json.loads(r.stdout)
    except ValueError:
        raise RuntimeError((r.stderr or r.stdout or "no answer").strip()[-400:])
    if r.returncode or reply.get("is_error"):
        raise RuntimeError(str(reply.get("result") or r.stderr)[-400:])
    u = reply.get("usage") or {}
    used = {"in": sum(u.get(k) or 0 for k in ("input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens")),
            "out": u.get("output_tokens") or 0, "usd_at_api_price": reply.get("total_cost_usd")}
    return parse_json(reply["result"]), used


PROVIDERS = {"claude": ask_claude}


def ask(work: Work, kind: str, prompt: str, images: list[Path], check, waits: list | None = None) -> object:
    """waits: minutes to wait when Claude does not answer, [] gives up at once. check(answer) returns a list of mistakes. They are sent back to the model, twice at most."""
    who, model = (work.cfg["tagger"], work.cfg["tag_model"]) if kind != "plan" else (work.cfg["planner"], work.cfg["plan_model"])
    folder = work.cache / "answers"
    name = f"{kind}-{digest(prompt, [i.read_bytes().hex()[:200000] for i in images])}"
    answer_file = folder / f"{name}.json"
    done = read_json(answer_file)
    if done is not None:
        errors = check(done)
        if not errors:
            return done
        if who == "files":
            write_text(folder / f"{name}.request.md", request(prompt, images, answer_file, errors))
            raise Waiting(f"The answer {answer_file.name} has mistakes, they are listed in {name}.request.md")
    if who == "files":
        write_text(folder / f"{name}.request.md", request(prompt, images, answer_file, []))
        raise Waiting(f"{name}.request.md")
    if who not in PROVIDERS:
        raise Stop(f"AI 只能是 {'、'.join(PROVIDERS)} 或 files，不能是 {who}。")
    full, waits = prompt, list(work.cfg["retry_minutes"] if waits is None else waits)
    for attempt in range(3):
        while True:
            t = time.time()
            try:
                answer, used = PROVIDERS[who](work, model, full, images)
                break
            except (ValueError, KeyError) as e:
                answer, used = None, {"error": str(e)}
                break
            except (RuntimeError, subprocess.TimeoutExpired) as e:  # usage limit, network, server busy
                if not waits:
                    raise Stop(f"{who} 没有回答：{e}\n前面做完的都存着，晚些时候再运行同一条命令就会接着做。")
                m = waits.pop(0)
                say(f"  {who} 没有回答（{str(e)[:120]}），{m} 分钟后再试")
                time.sleep(m * 60)
        errors = check(answer) if answer is not None else ["The answer was not valid JSON."]
        with open(work.cache / "usage.jsonl", "a", encoding="utf-8") as f:
            f.write(json.dumps({"kind": kind, "model": model, "seconds": round(time.time() - t, 1), **used,
                                **({"mistakes": errors[:20]} if errors else {})}, ensure_ascii=False) + "\n")
        if errors:
            write_json(folder / f"{name}.refused{attempt + 1}.json", answer)
            say(f"  AI 的回答有 {len(errors)} 处不合格，退回重答：{errors[0][:120]}")
        if not errors:
            write_json(answer_file, answer)
            return answer
        full = prompt + "\n\nYour previous answer had these mistakes:\n- " + "\n- ".join(errors[:20]) + \
            "\n\nPrevious answer:\n" + json.dumps(answer, ensure_ascii=False)[:20000] + "\n\nSend the whole corrected JSON."
    raise Stop(f"AI 的回答（{kind}）改了 3 次还是不合格：{'; '.join(errors[:3])}。再运行同一条命令会重试。")


def request(prompt: str, images: list[Path], answer: Path, errors: list[str]) -> str:
    pics = "".join(f"\nImage to look at: {i.resolve()}\n" for i in images)
    bad = "\n\nThe present answer has these mistakes, correct them:\n- " + "\n- ".join(errors) if errors else ""
    return f"{prompt}\n{pics}\nWrite the answer as plain JSON to: {answer.resolve()}{bad}\n"
