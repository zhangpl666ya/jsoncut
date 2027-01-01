import tempfile, threading, time, unittest
from pathlib import Path
from unittest import mock

from nightcut import tag
from nightcut.common import DEFAULTS, Stop, Work


class Tags(unittest.TestCase):
    def run_with(self, ask, n=30):
        with tempfile.TemporaryDirectory() as t, mock.patch.object(tag, "ask", ask), mock.patch.object(tag, "sheet"), mock.patch.object(tag, "say"):
            work = Work(Path(t), {**DEFAULTS, "shots_per_sheet": 2})
            shots = [{"id": f"S{i:03d}", "start": i, "end": i + 1, "dir": Path(t) / "clip"} for i in range(n)]
            first = tag.tag_all(work, shots, "Chinese")
            return first, tag.tag_all(work, shots, "Chinese")

    def test_side_by_side_and_kept(self):
        busy, most, calls, lock = [0], [0], [0], threading.Lock()

        def ask(work, kind, prompt, pics, check):
            with lock:
                busy[0], calls[0] = busy[0] + 1, calls[0] + 1
                most[0] = max(most[0], busy[0])
            time.sleep(0.02)
            with lock:
                busy[0] -= 1
            ids = prompt.split("Rows on this sheet: ")[1].split("\n")[0].split(", ")
            a = {"shots": [{"id": i, "what": "x " + i, "kind": "other", "score": 3} for i in ids]}
            self.assertEqual(check(a), [])
            return a
        first, again = self.run_with(ask)
        self.assertEqual({i: t["what"] for i, t in first.items()}, {f"S{i:03d}": f"x S{i:03d}" for i in range(30)})
        self.assertEqual((first, calls[0]), (again, 15))
        self.assertTrue(1 < most[0] <= 4, most)

    def test_a_stop_ends_the_step(self):
        calls = []

        def ask(*a):
            calls.append(1)
            time.sleep(0.01)
            raise Stop("limit")
        with self.assertRaises(Stop):
            self.run_with(ask, 100)
        self.assertLess(len(calls), 15)


if __name__ == "__main__":
    unittest.main()
