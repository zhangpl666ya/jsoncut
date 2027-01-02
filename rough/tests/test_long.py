"""Faults that showed with long recordings."""
import math, tempfile, unittest, wave
from pathlib import Path
from unittest import mock

import numpy as np

from nightcut import build as b
from nightcut import check
from nightcut.common import DEFAULTS, Work, write_json
from nightcut.media import safe_start
from nightcut.plan import describe
from tests.test_speech import said

CFG = dict(DEFAULTS)


def save(path, x):
    path.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1), w.setsampwidth(2), w.setframerate(16000)
        w.writeframes((x * 32000).astype(np.int16).tobytes())


class Sync(unittest.TestCase):
    def measure(self, late, clean=True):
        """The last clip of a film: its sound comes a little late, nothing follows it."""
        rng = np.random.default_rng(1)
        source, film = rng.uniform(-.5, .5, 16000 * 10), np.zeros(16000 * 4)
        shift = int(late * 16)
        film[32000 + shift:] = (source if clean else rng.uniform(-.5, .5, 160000))[16000:16000 + 32000 - shift]
        with tempfile.TemporaryDirectory() as t:
            work = Work(Path(t), CFG)
            write_json(work.cache / "media.json", {"clips": [{"id": "C001", "key": "k"}]})
            save(work.cache / "clips/k/audio.wav", source)
            clip = {"id": "main_001", "name": "L001 x", "assetId": "C001", "start": 2.0, "duration": 2.0, "trimStart": 1.0}
            with mock.patch.object(check, "run_ffmpeg", lambda a: save(a[-1], film)):
                return check.sync(work, {"tracks": [{"id": "main", "type": "video", "clips": [clip]}]}, None, Path("film.mp4"))[0]

    def test_last_clip(self):
        for late in (0, 6, 100):
            r = self.measure(late)
            self.assertAlmostEqual(r["ms"], late, delta=0.2)
            self.assertGreater(r["match"], 0.9)

    def test_other_sound_is_no_match(self):
        self.assertLess(self.measure(0, clean=False)["match"], 0.5)


class Preview(unittest.TestCase):
    def test_a_lost_preview_is_reported(self):
        with tempfile.TemporaryDirectory() as t:
            work, film = Work(Path(t), CFG), Path(t) / "preview-project.mp4"
            write_json(work.project, {"tracks": []})

            def jsoncut(cfg, what, *a, **k):
                film.touch() if what == "export" else film.unlink(missing_ok=True)
                return mock.Mock(returncode=0, stdout="[]", stderr="")
            with mock.patch.object(check, "jsoncut", jsoncut):
                seen = check.inspect(work, work.project)
        self.assertIn("not there any more", seen["errors"][0])
        self.assertNotIn("film", seen)


class Captions(unittest.TestCase):
    def test_no_scrap_at_the_end(self):
        with tempfile.TemporaryDirectory() as t:
            tl = b.Timeline(Work(Path(t), CFG), Path(t), {"clips": []})
            tl.n = 900
            tl.captions(said("他好像是根据你喝了多少酒来确定你的增长经验"), [(0, 30, 0)])
            self.assertEqual([len(c["text"]) for c in tl.text], [11, 10])

    def test_short_parts_stay_together(self):
        with tempfile.TemporaryDirectory() as t:
            tl = b.Timeline(Work(Path(t), CFG), Path(t), {"clips": []})
            tl.n = 900
            tl.captions(said("哎呀，手机不好啊。"), [(0, 30, 0)])
            self.assertEqual([c["text"] for c in tl.text], ["哎呀，手机不好啊"])


class Twice(unittest.TestCase):
    def build(self, *items):
        lines = said("我们到了海边这里风好大", "再见")
        for l in lines:
            l["drop"] = ""
        tag = {"what": "海", "kind": "scenery", "score": 4}
        clip = {"id": "C001", "key": "k", "file": "a.mp4", "duration": 40, "width": 1920, "height": 1080, "codec": "h264", "pix": "yuv420p", "hdr": "",
                "audio": False, "snr": 20, "lines": lines, "shots": [{"id": "S001", "start": 0, "end": 8.0, "tag": tag}, {"id": "S002", "start": 0, "end": 2.5, "tag": tag}]}
        with tempfile.TemporaryDirectory() as t, mock.patch.object(b.Timeline, "sound", return_value=np.zeros(16000 * 40, np.float32)):
            work = Work(Path(t), CFG)
            p = b.read_json(b.build(work, Path(t), {"clips": [clip]}, {"sections": [{"items": list(items)}]}, ""))
        return [(c["name"][:4], c["trimStart"], c["trimStart"] + c["duration"]) for c in p["tracks"][0]["clips"]]

    def test_scenes_leave_out_what_is_shown_with_speech(self):
        talk = {"type": "talk", "lines": ["L001"]}
        got = self.build({"type": "montage", "shots": [{"id": "S001", "seconds": 3}, {"id": "S002", "seconds": 2}]}, talk)
        self.assertEqual([g[0] for g in got], ["S001", "L001"])  # S002 lies wholly inside the talking
        self.assertGreaterEqual(got[0][1], got[1][2])

    def test_narration_always_has_a_picture(self):
        got = self.build({"type": "narration", "text": "海边", "shots": ["S002"]}, {"type": "talk", "lines": ["L001"]})
        self.assertEqual([g[0] for g in got], ["S002", "L001"])


class LatePicture(unittest.TestCase):
    def test_safe_start(self):
        keys = [0.3, 5.0, 10.0]
        for at, late, want in [(4.8, 0, 4.8), (3.0, 0.3, 3.0), (4.8, 0.3, 4.6), (4.95, 0.3, 5.005), (5.0, 0.3, 5.0), (11, 0.3, 11)]:
            self.assertAlmostEqual(safe_start(late, keys, at), want, msg=(at, late))
        self.assertAlmostEqual(safe_start(0.3, keys, 4.8, lowest=4.7), 5.005)


class Copies(unittest.TestCase):
    def test_full_disk(self):
        clip = {"id": "C001", "key": "aaaaaa", "file": "a.mp4", "bytes": 5e9, "codec": "h264", "hdr": "", "pix": "yuv420p", "boost": 9}
        with tempfile.TemporaryDirectory() as t, mock.patch.object(b.shutil, "disk_usage", return_value=mock.Mock(free=6e9)), \
                mock.patch.object(b, "run_ffmpeg") as ff:
            b.conform(Work(Path(t), CFG), Path(t), [clip])
            ff.assert_not_called()
        self.assertEqual((clip["no_copy"], clip["boost"]), (True, 0))


class Material(unittest.TestCase):
    def test_lines_stand_below_their_shot(self):
        lines = said("到了", "再见")
        for l, at in zip(lines, (7, 130)):
            l.update(start=at, end=at + 1, drop="")
        shots = [{"id": f"S{n}", "start": a, "end": a + 5, "tag": {"kind": "street", "score": 3, "what": "路"}} for n, a in enumerate((0, 6, 126))]
        with tempfile.TemporaryDirectory() as t:
            text = describe(Work(Path(t), CFG), {"clips": [{"id": "C001", "when": "", "duration": 200, "file": "a.mp4", "snr": 20, "lines": lines, "shots": shots}]})
        self.assertEqual([r.split()[0] for r in text.strip().splitlines()[1:]], ["S0", "S1", "L001", "--", "S2", "L002"])


if __name__ == "__main__":
    unittest.main()
