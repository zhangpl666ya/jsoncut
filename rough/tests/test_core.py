"""Run: python -m unittest discover tests   (no models, no JsonCut needed)"""
import json, tempfile, unittest
from pathlib import Path
from unittest import mock

from nightcut import llm
from nightcut.build import Timeline, build
from nightcut.common import DEFAULTS, Work, read_json, write_json, write_text
from nightcut.llm import parse_json
from nightcut.plan import make_checker, narration_seconds
from nightcut.speech import bare, mark_repeats, sentences, spoken_ranges

CFG = dict(DEFAULTS)


def said(*texts, gap=1.0, start=0.0):
    out, t = [], start
    for n, text in enumerate(texts):
        words = []
        for ch in text:
            if words and not bare(ch):
                words[-1][0] += ch
                continue
            words.append([ch, round(t, 2), round(t + 0.2, 2)])
            t += 0.2
        out.append({"id": f"L{n + 1:03d}", "text": text, "start": words[0][1], "end": words[-1][2], "words": words, "level": -20})
        t += gap
    return out


class Repeats(unittest.TestCase):
    def out(self, *texts):
        lines = said(*texts)
        mark_repeats(lines, CFG)
        return [n + 1 for n, l in enumerate(lines) if l["drop"]]

    def test_found(self):
        self.assertEqual(self.out("这家店的拉面真的很好吃", "这家店的拉面真的特别好吃"), [1])
        self.assertEqual(self.out("我们现在到了浅", "我们现在到了浅草寺门口"), [1])  # broke off
        self.assertEqual(self.out("今天要去涩谷看夜景", "不对，重来", "今天我们要去涩谷看夜景"), [1, 2])
        self.assertEqual(self.out("大家好欢迎来到东京", "大家好欢迎来到东京塔", "大家好，欢迎来到东京塔"), [1, 2])
        self.assertEqual(self.out("不对众来", "电车好挤啊"), [1])  # wrong character, right sound
        self.assertEqual(self.out("嗯。", "走吧我们进去"), [1])

    def test_left_alone(self):
        for pair in [("左边这个是抹茶味的", "右边那个是草莓的"), ("真的太好看了", "你们看那边的灯"), ("我想吃拉面", "他想吃寿司"),
                     ("三百日元一个", "五百日元两个"), ("好吃", "好吃到不想走"), ("我又来到了这里", "风景和昨天不一样")]:
            self.assertEqual(self.out(*pair), [], pair)

    def test_far_apart_is_no_repeat(self):
        lines = said("今天的天气真的很好", gap=60) + said("今天的天气真的很好", start=100)
        lines[1]["id"] = "L002"
        mark_repeats(lines, CFG)
        self.assertEqual([l["drop"] for l in lines], ["", ""])


class Pauses(unittest.TestCase):
    def test_filler_and_pause_go(self):
        words = [["我", 0, .2], ["嗯", .5, .8], ["到", 1.4, 1.6], ["了", 1.6, 1.8], ["海", 3.8, 4.0], ["边", 4.0, 4.2]]
        line = {"words": words}
        self.assertEqual(spoken_ranges(line, CFG), [[0, .2], [1.4, 1.8], [3.8, 4.2]])
        self.assertEqual(spoken_ranges(line, CFG, True), [[0, 4.2]])

    def test_sentences(self):
        ls = sentences([["你", 0, .2], ["好。", .2, .4], ["走", .5, .7], ["吧", .7, .9], ["看", 3, 3.2]])
        self.assertEqual([l["text"] for l in ls], ["你好。", "走吧", "看"])


def small_day():
    lines = said("我们到了海边", "风好大啊你们听", "风好大啊你们听听")
    mark_repeats(lines, CFG)
    base = {"file": "a.mp4", "duration": 30.0, "width": 1920, "height": 1080, "fps": 30, "codec": "h264", "pix": "yuv420p", "hdr": "", "audio": False,
            "snr": 20, "boost": 0, "when": ""}
    tag = {"what": "海", "kind": "scenery", "score": 4}
    return {"clips": [{**base, "id": "C001", "key": "aaaaaa", "lines": lines, "shots": []},
                      {**base, "id": "C002", "key": "bbbbbb", "file": "b.mp4", "lines": [],
                       "shots": [{"id": f"S00{n}", "start": n * 6.0, "end": n * 6.0 + 6, "tag": tag} for n in (1, 2, 3)]}]}


class Plan(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.work = Work(Path(self.tmp.name), dict(CFG, minutes=1))
        self.check = make_checker(self.work, small_day(), "晚上吃了拉面")

    def tearDown(self):
        self.tmp.cleanup()

    def plan(self, *items):
        return {"sections": [{"name": "x", "items": list(items)}], "recap_moments": []}

    def test_good(self):
        self.assertEqual(self.check(self.plan({"type": "talk", "lines": ["L001", "L003"], "cover": ["S001"]},
                                              {"type": "montage", "shots": [{"id": "S002", "seconds": 3}]},
                                              {"type": "narration", "text": "晚上吃了拉面", "facts": ["吃了拉面"], "shots": ["S003"]})), [])

    def test_recap_moments_only_with_a_recap(self):
        p = self.plan({"type": "talk", "lines": ["L001"]})
        del p["recap_moments"]
        self.assertEqual(self.check(p), ["recap_moments is missing"])
        self.assertEqual(make_checker(self.work, small_day(), "", False)(p), [])

    def test_refused_answers_are_kept(self):
        good = {"a": 1}
        with mock.patch.dict(llm.PROVIDERS, claude=mock.Mock(side_effect=[({"a": 0}, {}), (good, {})])), mock.patch.object(llm, "say"):
            self.assertEqual(llm.ask(self.work, "plan", "q", [], lambda a: [] if a == good else ["a is wrong"]), good)
        self.assertEqual([read_json(f) for f in (self.work.cache / "answers").glob("*.refused1.json")], [{"a": 0}])
        used = [json.loads(x) for x in (self.work.cache / "usage.jsonl").read_text("utf-8").splitlines()]
        self.assertEqual([u.get("mistakes") for u in used], [["a is wrong"], None])

    def test_mistakes_are_named(self):
        for item, word in [({"type": "talk", "lines": ["L999"]}, "does not exist"), ({"type": "talk", "lines": ["L002"]}, "OUT"),
                           ({"type": "talk", "lines": ["L003", "L001"]}, "rising"), ({"type": "talk", "lines": []}, "without lines"),
                           ({"type": "montage", "shots": [{"id": "S001", "seconds": 3}, {"id": "S001", "seconds": 3}]}, "twice"),
                           ({"type": "montage", "shots": ["S001"]}, "seconds"),
                           ({"type": "narration", "text": "拉面很贵", "facts": ["拉面三千日元"], "shots": ["S001"]}, "word for word"),
                           ({"type": "narration", "text": "拉面", "facts": [], "shots": ["S001"]}, "facts"), ({"type": "dance"}, "type must be")]:
            self.assertIn(word, " ".join(self.check(self.plan(item))), item)
        self.assertTrue(self.check([]) and self.check({"sections": "x"}) and self.check({"sections": [None]}))

    def test_json_with_extra_words(self):
        self.assertEqual(parse_json('Here it is:\n```json\n{"a":[1]}\n``` done'), {"a": [1]})
        with self.assertRaises(ValueError):
            parse_json("sorry")


class HandEdits(unittest.TestCase):
    def test_edited_project_is_kept(self):
        with tempfile.TemporaryDirectory() as t:
            t = Path(t)
            work, day = Work(t / "out", dict(CFG)), small_day()
            plan = {"title": "t", "sections": [{"name": "x", "items": [{"type": "montage", "shots": [{"id": "S001", "seconds": 3}, {"id": "S002", "seconds": 2}]}]}]}
            first = build(work, t, day, plan, "")
            again = build(work, t, day, plan, "")
            self.assertEqual((first.name, again.name), ("project.json", "project.json"))
            p = read_json(first)
            self.assertEqual([c["start"] for c in p["tracks"][0]["clips"]], [0, 3])
            p["meta"]["title"] = "mine"
            write_json(first, p)
            before = first.read_bytes()
            self.assertEqual(build(work, t, day, plan, "").name, "project.new2.json")
            self.assertEqual(first.read_bytes(), before)


class Talking(unittest.TestCase):
    """Real cutting on made-up sound: a short cover is skipped without shifting the next one, wanted silence stays."""

    def cut(self, **item):
        import numpy as np
        with tempfile.TemporaryDirectory() as t:
            day = small_day()
            tl = Timeline(Work(Path(t), dict(CFG)), Path(t), day)
            tl.wavs = {"C001": np.zeros(30 * 16000, np.float32)}
            day["clips"][1]["shots"][0]["end"] = 7.0  # S001 is only one second long
            tl.talk({"lines": ["L001", "L003"], **item})
            return tl

    def test_cover_names_match_pictures(self):
        tl = self.cut(cover=["S001", "S002"])
        self.assertEqual([c["name"][:4] for c in tl.cover], ["S002"])
        self.assertGreaterEqual(tl.cover[0]["trimStart"], 12)

    def test_kept_silence(self):
        day = small_day()
        self.assertEqual(day["clips"][0]["lines"][1]["drop"], "repeat")
        self.assertEqual(len(self.cut(keep_pauses=True).main), 2)  # a dropped take lies between, so it is still cut


class Files(unittest.TestCase):
    def test_damaged_cache_counts_as_missing(self):
        with tempfile.TemporaryDirectory() as t:
            f = Path(t) / "x.json"
            write_text(f, '{"a": ')
            self.assertIsNone(read_json(f))

    def test_narration_length(self):
        self.assertAlmostEqual(narration_seconds("晚上吃了一碗拉面，忘记拍了。"), 3.6, delta=0.5)


if __name__ == "__main__":
    unittest.main()
