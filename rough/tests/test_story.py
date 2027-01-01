"""The story decides the order. Nothing that was filmed gets lost, nothing that was not filmed is made up."""
import tempfile, unittest
from pathlib import Path
from unittest import mock

from nightcut import keep as k, story as st
from nightcut.common import DEFAULTS, Stop, Work, read_json
from tests.test_keep import Whole as Film, at, clip
from tests.test_speech import said


def shot(n, a, b):
    return {"id": f"S{n:03d}", "start": a, "end": b, "tag": {"what": f"画面{n}", "kind": "scenery", "score": 3, "confidence": 0.9}}


SHOTS = [shot(1, 0, 3), shot(2, 3, 6), shot(3, 6, 24), shot(4, 24, 27), shot(5, 27, 30)]


class Arranged(unittest.TestCase):
    """The film of test_keep: 8-18 still and 20-24 black go, 16 of 30 seconds stay."""
    build = Film.build

    def run_story(self, t, points, found, **more):
        _, target, account = self.build(t, shots=SHOTS, points=points, found=found, **more)
        return read_json(target), account

    def test_order_candidates_and_the_rest(self):
        with tempfile.TemporaryDirectory() as t:
            p, a = self.run_story(t, ["先看海", "骑大象", "再吃面"], {"S001": [[2, 0.9]], "S002": [], "S003": [], "S004": [[0, 0.9], [2, 0.8]], "S005": [[0, 0.5]]})
            self.assertEqual([m["label"] for m in p["markers"]], ["1. 先看海", "3. 再吃面", "未对应素材"])
            self.assertEqual([(c["trimStart"], c["duration"]) for c in p["tracks"][0]["clips"]], [(24, 6), (0, 3), (3, 5), (18, 2)])
            self.assertEqual([[s["shot"] for s in x["shots"]] for x in a["story"]], [["S004", "S005"], [], ["S001"]])  # every candidate stays
            self.assertEqual([s["shot"] for s in a["story"][2]["also"]], ["S004"])  # once in the film, named at the other point
            self.assertEqual([x["found"] for x in a["story"]], [True, False, True])
            self.assertEqual((a["story_seconds"], a["unmatched_seconds"], a["removed_seconds"], a["footage_seconds"]), (9, 7, 14, 30))
            texts = " ".join(n["text"] for n in p["annotations"])
            self.assertIn("没找到画面：2. 骑大象", texts)
            self.assertIn("把握不高，请看一眼：0:03", texts)
            self.assertIn("还可以用别处的镜头：0:00", texts)
            self.assertNotIn("骑大象", " ".join(m["label"] for m in p["markers"]))

    def test_nothing_found_keeps_everything(self):
        with tempfile.TemporaryDirectory() as t:
            p, a = self.run_story(t, ["骑大象"], {s["id"]: [] for s in SHOTS})
            self.assertEqual((a["kept_seconds"], a["unmatched_seconds"], a["story_seconds"]), (16, 16, 0))
            self.assertEqual([c["trimStart"] for c in p["tracks"][0]["clips"]], [0, 18, 24])
            self.assertEqual([m["label"] for m in p["markers"]], ["未对应素材"])

    def test_weak_guesses_are_named_but_not_moved(self):
        with tempfile.TemporaryDirectory() as t:
            p, a = self.run_story(t, ["放烟花"], {**{s["id"]: [] for s in SHOTS}, "S004": [[0, 0.3]]})
            self.assertEqual((a["story"][0]["found"], a["story"][0]["shots"], [s["shot"] for s in a["story"][0]["near"]]), (False, [], ["S004"]))
            self.assertEqual(a["unmatched_seconds"], 16)
            self.assertIn("最接近的：0:10", " ".join(n["text"] for n in p["annotations"]))

    def test_guesses_only_where_nothing_better_is(self):
        got = st.enough({"S001": [[0, 0.9]], "S002": [[0, 0.45], [1, 0.45]], "S003": [[0, 0.5]], "S004": [[1, 0.3]]})
        self.assertEqual(got, {"S001": [[0, 0.9]], "S002": [[1, 0.45]], "S003": [[0, 0.5]], "S004": []})

    def test_a_sentence_is_not_cut(self):
        with tempfile.TemporaryDirectory() as t:
            line = at(said("我们终于走到了海边")[0], 2.4)
            p, a = self.run_story(t, ["看海"], {"S001": [], "S002": [[0, 0.9]], "S003": [], "S004": [], "S005": []}, lines=[line])
            self.assertTrue(line["start"] < 3 < line["end"])
            for c in a["kept"]:
                for edge in (c["start"], c["end"]):
                    self.assertFalse(line["start"] < edge < line["end"], c)
            self.assertAlmostEqual(a["kept_seconds"] + a["removed_seconds"], 30, delta=0.05)  # whole pictures

    def test_scraps_go_with_their_neighbour(self):
        c = clip()
        piece = lambda a, b, point, s: {"clip": c, "start": a, "end": b, "point": point, "shots": [{"id": s, "start": a, "end": b, "fits": [[point, 1]]}]}
        ps = [piece(0, 5, 1, "A"), piece(5, 5.1, 0, "B"), piece(5.1, 9, 1, "C"), piece(12, 12.2, 0, "D")]
        k.tidy(ps)
        self.assertEqual([(p["start"], p["end"]) for p in ps], [(0, 5.1), (5.1, 9), (12, 12.2)])
        self.assertEqual([[s["id"] for s in p["shots"]] for p in ps], [["A", "B"], ["C"], ["D"]])
        self.assertTrue(ps[0]["shots"][1]["guest"])


class Questions(unittest.TestCase):
    def ask(self, *answers):
        """What the model says, run through the check of the program."""
        left = list(answers)

        def fake(work, kind, prompt, images, check):
            self.prompts.append(prompt)
            while left:
                a = left.pop(0)
                self.errors = check(a)
                if not self.errors:
                    return a
            raise Stop("The answer still had mistakes after 3 tries")
        self.prompts = []
        return mock.patch.object(st, "ask", side_effect=fake)

    def day(self, shots=SHOTS):
        return {"clips": [clip(duration=30.0, shots=list(shots))]}

    def match(self, *answers, shots=SHOTS):
        with tempfile.TemporaryDirectory() as t, self.ask(*answers), mock.patch.object(st, "say"):
            return st.match(Work(Path(t), {**DEFAULTS, "questions_at_once": 1}), ["看海", "吃面"], self.day(shots))

    def test_wrong_answers_are_refused(self):
        good = {s["id"]: [] for s in SHOTS}
        for bad, words in [({**good, "S999": []}, "S999"), ({x: [] for x in list(good)[1:]}, "S001 is missing"), ({**good, "S001": [["B7", 0.9]]}, "B7"),
                           ({**good, "S001": [["B1", 7]]}, "0.0 to 1.0"), ({**good, "S001": [[["B1"], 0.9]]}, "does not exist"), ({**good, "S001": "B1"}, "use")]:
            self.assertRaises(Stop, self.match, {"shots": bad})
            self.assertIn(words, " ".join(self.errors))
        self.assertRaises(Stop, self.match, ["S001"])
        self.assertEqual(self.match({"shots": {}}, {"shots": good}), good)

    def test_best_first(self):
        got = self.match({"shots": {"S001": [["B2", 0.5], ["B1", 0.9]], "S002": [["B1", 0]], "S003": [["B1", 0.6], ["B1", 0.8]], "S004": [], "S005": []}})
        self.assertEqual((got["S001"], got["S002"], got["S003"]), ([[0, 0.9], [1, 0.5]], [], [[0, 0.8]]))

    def test_many_shots_in_parts(self):
        many = [shot(n + 1, n / 10, (n + 1) / 10) for n in range(300)]
        ids = [s["id"] for s in many]
        parts = [ids[i:i + st.BATCH] for i in range(0, 300, st.BATCH)]
        got = self.match(*({"shots": {x: [["B1", 1]] for x in p}} for p in parts), shots=many)
        self.assertEqual(list(got), ids)
        self.assertEqual(len(self.prompts), 3)
        self.assertIn("S113", self.prompts[1])  # what came just before is shown again
        self.assertNotIn("S112 ", self.prompts[1])

    def split(self, text, *answers):
        with tempfile.TemporaryDirectory() as t, self.ask(*answers), mock.patch.object(st, "say"):
            return st.split_story(Work(Path(t), dict(DEFAULTS)), text)

    def test_the_story_stays_word_for_word(self):
        text = "早上坐船出海，然后看到了海豚。晚上在小店里吃面。"
        self.assertEqual(self.split(text, {"points": ["早上坐船出海，", "然后看到了海豚。", "晚上在小店里吃面。"]}), ["早上坐船出海，", "然后看到了海豚。", "晚上在小店里吃面。"])
        for wrong in (["早上坐船出海"], ["早上坐船出海", "然后看到了很多海豚", "晚上在小店里吃面"]):  # left out, made up
            self.assertEqual(self.split(text, {"points": wrong}), ["早上坐船出海，然后看到了海豚。", "晚上在小店里吃面。"])


if __name__ == "__main__":
    unittest.main()
