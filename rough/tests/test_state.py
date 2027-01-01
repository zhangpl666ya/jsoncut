"""Whoever looks at a run sees what it does, and can stop it."""
import os, subprocess, sys, tempfile, time, unittest
from pathlib import Path

from nightcut import state
from nightcut.common import DEFAULTS, Work, read_json, say

ROOT = Path(__file__).resolve().parent.parent


class State(unittest.TestCase):
    def tearDown(self):
        state.end("done", "")
        state._file = None

    def test_stages_and_end(self):
        with tempfile.TemporaryDirectory() as t:
            work = Work(Path(t), DEFAULTS)
            state.begin(work.cache, footage="x")
            with self.assertRaises(ValueError), work.stage("speech"):
                say("  half way")
                self.assertEqual(read_json(work.cache / "run.json")["detail"], "half way")
                raise ValueError
            with work.stage("index"):
                pass
            s = read_json(work.cache / "run.json")
            self.assertEqual([("seconds" in x, x["name"]) for x in s["stages"]], [(False, "speech"), (True, "index")])
            state.end("failed", "why")
            state.end("done", "")  # the first end counts
            state.update(detail="late")
            s = read_json(work.cache / "run.json")
            self.assertEqual((s["status"], s["message"], s["footage"], s["pid"]), ("failed", "why", "x", os.getpid()))

    def test_a_project_nobody_touched_is_written_again(self):
        from nightcut.build import save_project
        with tempfile.TemporaryDirectory() as t:
            work = Work(Path(t), DEFAULTS)
            for n in range(2):  # the progress of a run must not overwrite what is known about the project
                state.begin(work.cache)
                self.assertEqual(save_project(work, {"n": n}, {"keep": True}).name, "project.json")
                state.end("done", "")
            work.project.write_text('{"n": "mine"}', "utf-8")
            self.assertEqual(save_project(work, {"n": 3}, {"keep": True}).name, "project.new2.json")

    def test_cancel_stops_the_children_too(self):
        code = ("import sys,subprocess,time;from pathlib import Path;from nightcut import state;c=Path(sys.argv[1]);state.begin(c);"
                "p=subprocess.Popen([sys.executable,'-c','import time;time.sleep(60)']);(c/'child').write_text(str(p.pid));time.sleep(60)")
        with tempfile.TemporaryDirectory() as t:
            p = subprocess.Popen([sys.executable, "-c", code, t], cwd=ROOT, start_new_session=os.name != "nt")
            until = time.time() + 20
            while not (Path(t) / "child").exists() and time.time() < until:
                time.sleep(0.1)
            (Path(t) / "cancel").touch()
            self.assertNotEqual(p.wait(15), 0)
            self.assertEqual(read_json(Path(t) / "run.json")["status"], "cancelled")
            child = (Path(t) / "child").read_text()
            if os.name == "nt":
                self.assertNotIn(child, subprocess.run(["tasklist", "/FI", f"PID eq {child}", "/NH"], capture_output=True, text=True).stdout)


if __name__ == "__main__":
    unittest.main()
