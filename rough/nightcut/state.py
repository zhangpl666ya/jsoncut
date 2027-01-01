"""run.json in the output folder: what this run is doing, for everyone who looks (command line, MCP, window).
It also listens for a file named "cancel" beside it, so that nobody has to stop this program by its process number."""
import json, os, subprocess, threading, time
from pathlib import Path

_lock = threading.RLock()
_now: dict = {}
_file: Path | None = None


def _write() -> None:
    _now["beat"] = round(time.time(), 1)
    tmp = _file.with_name(f"state.{os.getpid()}.part")
    for _ in range(20):  # Windows: somebody may be reading it just now
        try:
            tmp.write_text(json.dumps(_now, ensure_ascii=False, indent=1), "utf-8")
            os.replace(tmp, _file)
            return
        except OSError:
            time.sleep(0.05)


def begin(cache: Path, **more) -> None:
    """Call it with the lock of the folder held."""
    global _file
    with _lock:
        (cache / "cancel").unlink(missing_ok=True)
        _file = cache / "run.json"
        _now.clear()
        _now.update(run=os.environ.get("JSONCUT_ROUGH_RUN", ""), status="running", pid=os.getpid(), started=round(time.time(), 1),
                    stages=[], detail="", message="", **more)
        _write()
    threading.Thread(target=_watch, daemon=True).start()


def update(**more) -> None:
    with _lock:
        if _file and _now["status"] == "running":
            _now.update(more)
            _write()


def stage(name: str, seconds: float | None = None) -> None:
    """Called when a stage starts and when it has finished, then with its seconds."""
    with _lock:
        if not _file:
            return
        known = next((s for s in _now["stages"] if s["name"] == name), None)
        if not known:
            _now["stages"].append(known := {"name": name})
            _now["detail"] = ""
        if seconds is not None:
            known["seconds"] = seconds
        _write()


def end(status: str, message: str) -> None:
    with _lock:
        if _file and _now["status"] == "running":
            _now.update(status=status, message=message, ended=round(time.time(), 1))
            _write()


def _watch() -> None:
    cancel, beat = _file.with_name("cancel"), time.time()
    while _now["status"] == "running":
        if cancel.exists():
            end("cancelled", "")
            cancel.unlink(missing_ok=True)
            _stop_all()
        if time.time() - beat > 2:
            update()
            beat = time.time()
        time.sleep(0.3)


def _stop_all() -> None:
    """This program and everything it has started. What is finished is on the disk."""
    if os.name == "nt":
        subprocess.run(["taskkill", "/T", "/F", "/PID", str(os.getpid())], capture_output=True, creationflags=0x08000000)
    elif os.getpgrp() == os.getpid():  # JsonCut starts it as the head of its own group
        import signal
        os.killpg(os.getpid(), signal.SIGKILL)
    os._exit(130)
