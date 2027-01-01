"""Keeping is the rule, taking away the exception that has to be proven."""
import tempfile, unittest
from pathlib import Path
from unittest import mock

import numpy as np

from nightcut import __main__ as cli
from nightcut import keep as k
from nightcut.common import DEFAULTS, Stop, Work, read_json, run_ffmpeg
from nightcut.speech import mark_repeats
from tests.test_long import save
from tests.test_speech import said

CFG = dict(DEFAULTS)


def clip(lines=(), duration=60.0, **more):
    lines = list(lines)
    mark_repeats(lines, CFG)
    return {"id": "C001", "key": "k", "file": "a.mp4", "duration": duration, "width": 1920, "height": 1080, "fps": 30, "codec": "h264", "pix": "yuv420p",
            "hdr": "", "audio": True, "snr": 20, "bytes": 1000, "when": "01-13 09:00", "lines": lines, "shots": [], **more}


def at(line, start):
    move = start - line["start"]
    return {**line, "start": line["start"] + move, "end": line["end"] + move, "words": [[w, a + move, b + move] for w, a, b in line["words"]]}


class Waste(unittest.TestCase):
    def find(self, c, still=(), black=(), loud=-70.0):
        loud = loud if isinstance(loud, list) else [loud] * int(c["duration"] * 10)
        parts, doubts = k.find_waste(c, {"still": list(still), "black": list(black)}, loud)
        return [(p["reason"], p["start"], p["end"]) for p in parts], [d["kind"] for d in doubts]

    def test_no_speech_is_no_reason(self):
        self.assertEqual(self.find(clip(), loud=-40.0), ([], []))
        self.assertEqual(self.find(clip(), loud=-80.0), ([], []))  # silent, but the picture moves

    def test_still_and_silent(self):
        self.assertEqual(self.find(clip(), still=[[10, 40]])[0], [("still", 12, 38)])
        self.assertEqual(self.find(clip(), still=[[10, 18]])[0], [])  # not long
        self.assertEqual(self.find(clip(), still=[[10, 40]], loud=-40.0), ([], ["画面不动但有声音"]))
        one_sound = [-70.0] * 600
        one_sound[250] = -30.0
        self.assertEqual(self.find(clip(), still=[[10, 40]], loud=one_sound)[0], [])

    def test_talking_over_a_still_picture_stays(self):
        a, b = said("我们到了海边", "这里真好看")
        c = clip([at(a, 10), at(b, 30)])
        got, _ = self.find(c, still=[[5, 45]], loud=-40.0)
        self.assertEqual([g[0] for g in got], ["pause"])
        self.assertGreaterEqual(got[0][1], c["lines"][0]["end"] + 0.99)
        self.assertLessEqual(got[0][2], 29.01)
        self.assertEqual(self.find(c, loud=-40.0)[0], [])  # the picture moves: the pause stays

    def test_black(self):
        self.assertEqual(self.find(clip(), black=[[3, 8]]), ([("black", 3, 8)], []))
        self.assertEqual(self.find(clip(), black=[[3, 8]], loud=-30.0), ([], ["全黑但有声音"]))
        self.assertEqual(self.find(clip(), black=[[3, 4]]), ([], []))

    def test_retake_needs_a_call(self):
        got, doubts = self.find(clip(said("今天我们要去浅草寺", "不对，重来", "今天我们要去浅草寺")))
        self.assertEqual(([g[0] for g in got], doubts), (["retake"], []))
        for pair in [("都上车了吗我们走吧", "都上车了吗我们走吧"), ("今天我们要去浅草", "今天我们要去浅草寺门口")]:
            self.assertEqual(self.find(clip(said(*pair))), ([], ["可能是重说"]))
        # something else was said in between: do not lose it
        self.assertEqual(self.find(clip(said("今天我们要去浅草寺", "你们看那边有只猫", "重来", "今天我们要去浅草寺")))[0], [])
        self.assertEqual(self.find(clip(said("重来", "电车好挤啊")))[0], [])

    def test_parts_do_not_overlap(self):
        parts = []
        k.cut_out(parts, 5, 10, "black"), k.cut_out(parts, 0, 20, "still"), k.cut_out(parts, 6, 9, "still")
        self.assertEqual(sorted((p["start"], p["end"]) for p in parts), [(0, 5), (5, 10), (10, 20)])
        self.assertEqual(k.kept([{"start": 5, "end": 10}, {"start": 0, "end": 2}], 12), [[2, 5], [10, 12]])

    def test_same_film(self):
        r = np.random.default_rng(1)
        marks, sound = r.integers(0, 255, (20, 144)), list(r.uniform(-50, -20, 200))
        a = {"marks": marks.tolist(), "seconds": 20.0}
        self.assertTrue(k.same_film(a, {"marks": (marks + 2).tolist(), "seconds": 20.1}, sound, [s - 1 for s in sound]))
        self.assertFalse(k.same_film(a, a, sound, list(r.uniform(-50, -20, 200))))  # other sound
        self.assertFalse(k.same_film(a, {"marks": r.integers(0, 255, (20, 144)).tolist(), "seconds": 20.0}, sound, sound))
        flat = {"marks": [[100] * 144] * 20, "seconds": 20.0}
        self.assertFalse(k.same_film(flat, flat, sound, sound))  # a still picture proves nothing


class Whole(unittest.TestCase):
    """A real small film: 6 s moving, 14 s frozen, 4 s black, 6 s moving, all silent."""

    def build(self, t, problems=(), lines=(), shots=(), points=(), found=None):
        work = Work(Path(t) / "out", dict(CFG))
        c = clip(lines, 30.0, shots=list(shots))
        d = work.cache / "clips/k"
        d.mkdir(parents=True)
        run_ffmpeg(["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=320x180:r=10:d=6", "-f", "lavfi", "-i", "color=gray:s=320x180:r=10:d=14", "-f", "lavfi", "-i",
                    "color=black:s=320x180:r=10:d=4", "-f", "lavfi", "-i", "testsrc2=s=320x180:r=10:d=6", "-filter_complex", "concat=n=4", "-pix_fmt", "yuv420p", d / "proxy.mp4"])
        save(d / "audio.wav", np.zeros(16000 * 30))
        with mock.patch.object(k, "say"):
            return (work, *k.build_keep(work, Path(t), {"problems": list(problems)}, {"clips": [c]}, list(points), found))

    def test_moving_silent_picture_stays_and_times_add_up(self):
        with tempfile.TemporaryDirectory() as t:
            work, target, account = self.build(t, problems=[{"file": "b.mp4", "problem": "same content as a.mp4", "duration": 30.0}, {"file": "c.mp4", "problem": "damaged"}])
            self.assertEqual([r["reason"] for r in account["removed"]], ["still", "black", "duplicate file"])
            self.assertEqual([(x["start"], x["end"]) for x in account["kept"]], [(0, 8), (18, 20), (24, 30)])
            self.assertEqual((account["footage_seconds"], account["kept_seconds"], account["removed_seconds"]), (60, 16, 44))
            self.assertEqual(account["length_unknown"][0]["file"], "c.mp4")
            self.assertEqual(read_json(target.with_name("removed-project.json")), account)
            p = read_json(target)["tracks"][0]["clips"]
            self.assertEqual([(c["start"], c["trimStart"]) for c in p], [(0, 0), (8, 18), (10, 24)])

    def test_a_short_film_is_not_written_over(self):
        with tempfile.TemporaryDirectory() as t:
            work, project = Work(Path(t), CFG), {"tracks": []}
            for memo, name in [({}, "project"), ({}, "project"), ({"keep": True}, "project.new2"), ({}, "project")]:
                with mock.patch("nightcut.build.say"):
                    self.assertEqual(k.save_project(work, project, memo).stem, name)

    def test_balance(self):
        good = {"kept_seconds": 50.0, "removed_seconds": 10.0, "footage_seconds": 60.0, "removed": []}
        k.balance(good, 1, 30)
        self.assertRaises(Stop, k.balance, {**good, "kept_seconds": 49.0}, 1, 30)

    def test_many_doubts_make_one_note(self):
        with tempfile.TemporaryDirectory() as t:
            lines = said(*["往这边来往这边来", "往这边来往这边来"] * 6)
            _, target, account = self.build(t, lines=lines)
            texts = [n["text"] for n in read_json(target)["annotations"]]
            self.assertGreater(len(account["doubtful"]), 5)
            self.assertEqual([x[:6] for x in texts].count("可能是重说，"), 1)

    def test_samples(self):
        main = [{"id": f"m{i}", "assetId": "a", "start": i * 100.0, "duration": 100.0, "trimStart": i * 110.0} for i in range(20)]
        p = {"meta": {"fps": 30}, "tracks": [{"id": "main", "type": "video", "clips": main}]}
        cs = k.samples(p)["tracks"][0]["clips"]
        self.assertLessEqual(sum(c["duration"] for c in cs), 48.1)
        self.assertTrue(all(abs(a["start"] + a["duration"] - b["start"]) < 0.002 for a, b in zip(cs, cs[1:])))

    def test_voice_goes_to_its_note(self):
        with tempfile.TemporaryDirectory() as t:
            work, target, _ = self.build(t)
            p = read_json(target)
            p["annotations"].append({"id": "u1", "time": 3.0, "text": "口播 1 说说天气", "resolved": False})
            k.write_json(target, p)
            save(Path(t) / "1.wav", np.random.default_rng(1).uniform(-.1, .1, 16000 * 5))
            ear = mock.Mock(listen=lambda x: [at(l, 1) for l in said("今天的天气真好")])
            log = k.add_voice_keep(work, [Path(t) / "1.wav", Path(t) / "2.wav"], ear, target)
            self.assertIn("narration 1: placed at 3.0 s", log[0])
            self.assertIn("nothing was placed", log[1])
            p = {x["id"]: x["clips"] for x in read_json(target)["tracks"]}
            self.assertEqual((p["voice"][0]["start"], len(p["voice_captions"]) > 0), (3.0, True))
            keys = p["main"][0]["keyframes"]["volume"]
            self.assertEqual([x["t"] for x in keys], sorted(x["t"] for x in keys))
            self.assertEqual(sum(c["duration"] for c in p["main"]), 16)


class Modes(unittest.TestCase):
    def way(self, *args, toml="", story="", tags=Stop("short")):
        with tempfile.TemporaryDirectory() as t, mock.patch.dict("os.environ", {"NIGHTCUT_HOME": t}), \
                mock.patch.object(cli, "analyse", return_value=({}, {"clips": []}, story)) as analyse, \
                mock.patch("nightcut.story.split_story", return_value=["a"]), mock.patch("nightcut.story.match", return_value={}), mock.patch.object(cli, "keep_all") as keep_all, \
                mock.patch("nightcut.tag.tag_all", side_effect=[tags]), mock.patch.object(cli, "say"), mock.patch.object(cli, "keep_awake"):
            day = Path(t) / "day"
            day.mkdir()
            (day / "nightcut.toml").write_text(toml, "utf-8")
            with mock.patch("sys.argv", ["nightcut", "run", str(day), *args]), mock.patch.object(Work, "lock"):
                cli.main()
            way = "short" if not keep_all.called else "story" if keep_all.call_args[0][5] is not None else "keep"
            return way, analyse.call_args[0][4](story)

    def test_short_film_only_when_asked_for(self):
        self.assertEqual(self.way(), ("keep", False))
        self.assertEqual(self.way("--minutes", "3"), ("short", True))
        self.assertEqual(self.way(toml="minutes = 5"), ("short", True))
        self.assertEqual(self.way("--keep", toml="minutes = 5"), ("keep", False))

    def test_a_story_puts_the_shots_in_its_order(self):
        self.assertEqual(self.way(story="先坐车，再看海", tags={}), ("story", True))
        self.assertEqual(self.way("--keep", story="先坐车，再看海", toml="minutes = 5", tags={}), ("story", True))
        self.assertEqual(self.way("--minutes", "3", story="先坐车，再看海"), ("short", True))


if __name__ == "__main__":
    unittest.main()
