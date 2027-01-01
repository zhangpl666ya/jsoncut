"""Paths, settings, atomic files, ffmpeg and the stage log."""
import hashlib, json, os, shutil, subprocess, sys, time, tomllib
from contextlib import contextmanager
from pathlib import Path

from . import state

VIDEO = {".mp4", ".mov", ".m4v", ".mkv", ".avi", ".mts", ".m2ts", ".webm", ".insv", ".3gp"}
IMAGE = {".jpg", ".jpeg", ".png", ".webp"}
AUDIO = {".m4a", ".mp3", ".wav", ".aac", ".flac", ".ogg", ".opus", ".wma"}

DEFAULTS = {
    # finished video
    "width": 1920, "height": 1080, "fps": 30,
    # 0 = keep everything but the certain waste. A number = a short film of about that many minutes, a model picks the best
    "minutes": 0,
    # "auto" renders a long project only in parts, "full" always all of it
    "preview": "auto",
    # who tags and who plans: "claude" = Claude Code on this computer, "files" = any agent through request files
    "tagger": "claude", "tag_model": "haiku",
    "planner": "claude", "plan_model": "opus",
    "claude_path": "", "retry_minutes": [1, 5],  # then it stops, and the same command goes on later
    # speech
    # who writes the speech down: "local" = SenseVoice on this computer; others are added in speech.ENGINES
    "speech_engine": "local", "speech_model": "", "allow_upload": False,
    "language": "auto",  # or one language, or a list with the main one first
    # the light model proofreads the captions; this sends them and small pictures to Claude, in every mode
    "check_captions": True,
    # names and places as the user writes them, each with known wrong writings: {"right": ["wrong", ...]}
    "names": {},
    "max_pause": 0.45,
    "fillers": ["嗯", "呃", "额", "唔", "um", "uh", "erm", "えーと", "えっと", "ええと", "えー", "あー", "んー", "うーん", "あのー"],
    # shots
    "max_shot": 8.0, "shots_per_sheet": 10, "questions_at_once": 4,
    # "auto" makes an H.264 working copy of used HEVC / 10-bit / HDR clips; "off" always points at the original
    "conform": "auto", "captions": True,
    "jobs": 0, "jsoncut": "", "models_dir": "", "hwaccel": "auto",
}


class Stop(Exception):
    """A problem the user has to know about. The message is shown as is."""


def app_home() -> Path:
    base = os.environ.get("NIGHTCUT_HOME")
    if base:
        return Path(base)
    if os.name == "nt":
        return Path(os.environ.get("LOCALAPPDATA", Path.home())) / "nightcut"
    return Path.home() / ".local/share/nightcut"


def load_config(*folders: Path) -> dict:
    cfg = dict(DEFAULTS)
    for folder in (app_home(), *folders):
        f = folder / "nightcut.toml"
        if f.exists():
            try:
                extra = tomllib.loads(f.read_text("utf-8-sig"))
            except tomllib.TOMLDecodeError as e:
                raise Stop(f"{f} 写错了：{e}")
            unknown = set(extra) - set(DEFAULTS)
            if unknown:
                raise Stop(f"{f} 里有不认识的设置：{', '.join(sorted(unknown))}")
            cfg.update(extra)
    return cfg


def write_text(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".part")
    tmp.write_text(text, "utf-8", newline="\n")
    for n in range(20):  # Windows: the target can be open in JsonCut or a virus scanner for a moment
        try:
            os.replace(tmp, path)
            return
        except PermissionError:
            time.sleep(0.1)
    os.replace(tmp, path)


def write_json(path: Path, data) -> None:
    write_text(path, json.dumps(data, ensure_ascii=False, indent=1) + "\n")


def read_json(path: Path, default=None):
    """A half-written or damaged cache file counts as missing, so the step simply runs again."""
    try:
        return json.loads(path.read_text("utf-8-sig"))
    except (OSError, ValueError):
        return default


def digest(*parts) -> str:
    return hashlib.sha1(json.dumps(parts, ensure_ascii=False, sort_keys=True).encode()).hexdigest()[:12]


def say(msg: str, show: bool = True) -> None:
    """show: also as the detail that command line and window show. The stages have their own list there."""
    print(time.strftime("%H:%M:%S ") + msg, flush=True)
    if show:
        state.update(detail=msg.strip())


def quiet() -> dict:
    """Programs started from a process without a console would each open one on Windows."""
    return {"creationflags": 0x08000000} if os.name == "nt" else {}


def ffmpeg_bin() -> str:
    import imageio_ffmpeg
    return imageio_ffmpeg.get_ffmpeg_exe()


def run_ffmpeg(args: list, timeout: float | None = None) -> str:
    cmd = [ffmpeg_bin(), "-hide_banner", "-nostdin", "-y", *map(str, args)]
    r = subprocess.run(cmd, capture_output=True, timeout=timeout, **quiet())
    err = r.stderr.decode("utf-8", "replace")
    if r.returncode:
        raise RuntimeError(err.strip().splitlines()[-1] if err.strip() else f"ffmpeg stopped with code {r.returncode}")
    return err


def find_jsoncut(cfg: dict) -> list[str] | None:
    """Command that runs the JsonCut CLI. JsonCut itself says where it is when it starts this program."""
    if os.environ.get("JSONCUT_CLI"):
        return json.loads(os.environ["JSONCUT_CLI"])
    places = [cfg["jsoncut"]] if cfg["jsoncut"] else []
    if os.name == "nt":
        places.append(str(Path(os.environ.get("LOCALAPPDATA", "")) / "Programs/JsonCut/bin/jsoncut.mjs"))
    places.append(str(Path.home() / ".local/share/jsoncut-app/bin/jsoncut.mjs"))
    for p in places:
        f = Path(p)
        if f.is_dir():
            f = f / "bin/jsoncut.mjs"
        if f.is_file():
            node = shutil.which("node")
            return [node, str(f)] if node else None
    found = shutil.which("jsoncut")
    return [found] if found else None


def jsoncut(cfg: dict, *args: str, timeout: float = 7200) -> subprocess.CompletedProcess:
    cmd = find_jsoncut(cfg)
    if not cmd:
        raise Stop('没有找到 JsonCut。请用 jsoncut rough 启动。')
    return subprocess.run([*cmd, *args], capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout, **quiet())


class Work:
    """The output folder of one day. Everything the tool remembers is below .nightcut."""

    def __init__(self, out: Path, cfg: dict):
        self.out, self.cfg, self.cache = out, cfg, out / ".nightcut"
        self.cache.mkdir(parents=True, exist_ok=True)
        self.project = out / "project.json"

    def lock(self) -> None:
        """One run per output folder. The system frees the lock when the program ends, also after a crash."""
        self._lock = open(self.cache / "lock", "w")
        try:
            if os.name == "nt":
                import msvcrt
                msvcrt.locking(self._lock.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(self._lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            raise Stop(f"另一个粗剪正在处理 {self.out}")

    @contextmanager
    def stage(self, name: str):
        t = time.time()
        state.stage(name)
        say(f"{name} ...", False)
        rec = {"stage": name, "at": time.strftime("%Y-%m-%d %H:%M:%S"), "ok": False}
        try:
            yield rec
            rec["ok"] = True
        except BaseException as e:
            rec["error"] = f"{type(e).__name__}: {e}"[:400]
            raise
        finally:
            rec["seconds"] = round(time.time() - t, 2)
            with open(self.cache / "log.jsonl", "a", encoding="utf-8") as f:
                f.write(json.dumps(rec, ensure_ascii=False) + "\n")
            state.stage(name, rec["seconds"] if rec["ok"] else None)
            if rec["ok"]:
                say(f"{name} finished in {rec['seconds']} s", False)


def keep_awake() -> None:
    """Stop Windows from going to sleep while this program runs. A closed lid still wins."""
    if os.name == "nt":
        import ctypes
        ctypes.windll.kernel32.SetThreadExecutionState(0x80000000 | 0x00000001)


def utf8_output() -> None:
    for s in (sys.stdout, sys.stderr):
        if hasattr(s, "reconfigure"):
            s.reconfigure(encoding="utf-8", errors="replace")
