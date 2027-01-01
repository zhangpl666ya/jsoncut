"""Proofreading may miss a mistake, but it must not make one, and it never moves a time."""
import copy, tempfile, unittest
from pathlib import Path
from unittest import mock

from nightcut import captions as cp
from nightcut.__main__ import read_names
from nightcut.common import DEFAULTS, Stop, Work, read_json, write_json
from nightcut.llm import Waiting
from nightcut.speech import speech_file
from tests.test_speech import said


def fix(a, b, sure=0.9, proof="lines", line="L001"):
    return {"id": line, "from": a, "to": b, "why": "", "proof": proof, "sure": sure}


class Judge(unittest.TestCase):
    def j(self, line, a, b, **k):
        f = fix(a, b, k.pop("sure", 0.9), k.pop("proof", "lines"))
        return cp.judge(said(line)[0], f, k.pop("text", line), **k)

    def test_same_sound_is_changed(self):
        self.assertEqual(self.j("躲不开第二次雄的攻击", "雄", "熊"), "")
        self.assertEqual(self.j("我带了解读剂来的", "解读剂", "解毒剂"), "")
        self.assertEqual(self.j("躲不开第二次雄的攻击", "雄", "熊", sure=0.6), "note")

    def test_other_sound_only_with_the_story(self):
        line = "把那个绞牌装上去了"
        self.assertEqual(self.j(line, "绞牌", "绞盘", proof="picture"), "note")
        self.assertEqual(self.j(line, "绞牌", "绞盘", story="用绞盘把船拉上来"), "")
        self.assertEqual(self.j("这里要换铰链才行啊", "铰链", "绞盘", story="用绞盘把船拉上来"), "note")  # another word altogether
        self.assertEqual(self.j(line, "绞牌", "绞盘", story="用绞盘", text="绞牌绞牌绞牌"), "note")       # said all the time: it may be right
        self.assertEqual(self.j("少了这么多材料怎么办", "材料", "汽车"), "sounds different")

    def test_no_polishing(self):
        self.assertEqual(self.j("我我不知道你去哪", "我我", "我"), "adds or drops words")
        self.assertEqual(self.j("他跑的很快啊", "的", "得"), "only spelling")
        self.assertEqual(self.j("今天天气很好", "天气", "天气"), "changes nothing")
        self.assertEqual(self.j("今天天气很好", "海边", "海滨"), "not in the line")
        self.assertEqual(self.j("是是他是他吧", "是他", "视他"), "note")  # which of the two?
        self.assertEqual(self.j("今天我们要去那个地方", "今天我们要去那个地方", "金田窝门药曲娜葛低芳"), "too large")

    def test_names_are_left_to_the_traveller(self):
        people = ["李伟", "李维"]
        self.assertEqual(self.j("李维你在干什么呀", "李维", "李伟", people=people), "name")
        self.assertEqual(self.j("李维你在干什么呀", "李维", "李伟", people=people, story="我和李伟爬山"), "")
        self.assertEqual(self.j("李伟你车机不如我", "李伟你车机", "李伟你车技", people=people), "")

    def test_japanese_and_english(self):
        self.assertEqual(self.j("ラーメンを食べに行く橋", "橋", "箸"), "note")  # the reading of kanji is not known here
        self.assertEqual(self.j("we saw a bare in the wood", "bare", "bear", proof="sense"), "note")
        self.assertEqual(self.j("we saw a hoarse in the wood", "hoarse", "horse", proof="picture"), "")


class Names(unittest.TestCase):
    NAMES = {"林小满": ["林满", "小满哥"]}

    def put(self, line, names=None):
        l = said(line)[0]
        for l_, a, b in cp.from_list(names or self.NAMES, [l]):
            cp.put_all(l_, a, b)
        return l["text"]

    def test_the_list(self):
        self.assertEqual(self.put("林满你看林满快来"), "林小满你看林小满快来")
        self.assertEqual(self.put("林晓满你在哪里"), "林小满你在哪里")          # same sound, as many signs
        self.assertEqual(self.put("林小满和小满都来"), "林小满和小满都来")      # a short name nobody called wrong
        self.assertEqual(self.put("林小满你好", {"林小满": ["小满"]}), "林小满你好")  # right already
        self.assertEqual(self.put("小满你好", {"林小满": ["小满"]}), "林小满你好")
        self.assertEqual(self.put("我叫李薇呀", {"李维": []}), "我叫李薇呀")      # two signs: only where somebody is called by it

    def test_times_stay(self):
        l = said("我说林满你快来")[0]
        start, end = l["words"][2][1], l["words"][3][2]
        cp.put_all(l, "林满", "林小满")
        self.assertEqual((l["words"][2][1], l["words"][4][2], "".join(w[0] for w in l["words"][2:5])), (start, end, "林小满"))

    def test_the_model_only_helps_with_the_list(self):
        j = Judge().j
        self.assertEqual(j("李薇你快过来看", "李薇", "李维", names=["李维"]), "")
        self.assertEqual(j("林满你快过来看", "林满", "林小满", names=["林小满"]), "adds or drops words")  # may be a short name
        self.assertEqual(j("李薇你快过来看", "李薇", "李维", people=["李维", "李薇"]), "name")

    def test_reading_the_list(self):
        with tempfile.TemporaryDirectory() as t:
            self.assertEqual(read_names("", Path(t)), {})
            (Path(t) / "名单.txt").write_text("# 同伴\n林小满（向导） = 林满、小满哥, 林曼\n浅草寺\n", "utf-8")
            self.assertEqual(read_names("", Path(t)), {"林小满": ["林满", "小满哥", "林曼"], "浅草寺": []})
            self.assertEqual(read_names("李维=李薇；浅草寺", Path(t)), {"李维": ["李薇"], "浅草寺": []})


class Put(unittest.TestCase):
    def test_times_stay(self):
        line = said("躲不开第二次雄的攻击，快跑。")[0]
        old = copy.deepcopy(line)
        self.assertTrue(cp.put(line, "雄的攻击", "熊的攻击"))
        self.assertEqual(line["text"], "躲不开第二次熊的攻击，快跑。")
        self.assertEqual([w[1:] for w in line["words"]], [w[1:] for w in old["words"]])
        self.assertEqual((line["start"], line["end"]), (old["start"], old["end"]))

    def test_another_number_of_words_shares_the_time(self):
        line = said("今天去浅草寺玩")[0]
        a, b = line["words"][3][1], line["words"][5][2]
        cp.put(line, "浅草寺", "Senso ji")
        self.assertEqual((line["words"][3][1], line["words"][4][2], len(line["words"])), (a, b, 6))
        self.assertTrue(all(x[2] <= y[1] + 0.001 and x[1] < x[2] for x, y in zip(line["words"], line["words"][1:])))
        self.assertFalse(cp.put(line, "没有的字", "熊"))


class Whole(unittest.TestCase):
    def run_it(self, t, answers, lines=("躲不开第二次雄的攻击", "前斤顶放在哪里"), **cfg):
        work = Work(Path(t), {**DEFAULTS, "questions_at_once": 1, **cfg})
        d = work.cache / "clips/k"
        self.kept = speech_file(work.cfg, d)
        write_json(self.kept, {"lines": said(*lines), "snr": 20})
        self.calls = []

        def ask(work, kind, prompt, images, check, waits=None):
            a = answers[len(self.calls)]
            self.calls.append((kind, prompt, waits))
            if isinstance(a, Exception):
                raise a
            self.assertEqual(check(a), [])
            return a
        with mock.patch.object(cp, "ask", side_effect=ask), mock.patch.object(cp, "sheet"), mock.patch.object(cp, "say"):
            return work, d, cp.proofread(work, {"clips": [{"id": "C001", "key": "k", "file": "a.mp4"}]}, "")

    def read(self, work, d):
        lines = read_json(self.kept)["lines"]
        cp.correct(work, d, lines)
        return lines

    KNOWN = {"about": "", "words": [{"word": "千斤顶", "also_written": ["前斤顶"], "what": "tool"}]}

    def test_changes_and_notes(self):
        with tempfile.TemporaryDirectory() as t:
            work, d, r = self.run_it(t, [self.KNOWN, {"fixes": [fix("雄", "熊"), fix("二次", "两次", 0.5), fix("雄", "熊", line="L099")]}])
            l = self.read(work, d)
            self.assertEqual([x["text"] for x in l], ["躲不开第二次熊的攻击", "千斤顶放在哪里"])  # the second comes from the word list
            self.assertEqual(l[0]["heard"], "躲不开第二次雄的攻击")
            self.assertEqual(read_json(self.kept)["lines"][0]["text"], "躲不开第二次雄的攻击")     # what was understood is kept
            self.assertEqual(sorted(f["done"] for f in r["fixes"]), ["changed", "changed", "line was not asked for", "sounds different"])
            text = "\n".join(cp.report(work))
            self.assertIn("| 雄 | 熊 | 躲不开第二次雄的攻击 |", text)
            work.cfg["check_captions"] = False
            self.assertEqual(self.read(work, d)[0]["text"], "躲不开第二次雄的攻击")

    def test_without_claude_the_run_goes_on(self):
        with tempfile.TemporaryDirectory() as t:
            work, d, r = self.run_it(t, [Stop("usage limit")])
            self.assertEqual((r["problem"], r["checked"], self.calls[0][2]), ("usage limit", 0, []))
            self.assertEqual(self.read(work, d)[0]["text"], "躲不开第二次雄的攻击")
            self.assertIn("没有检查完", "\n".join(cp.report(work)))
        with tempfile.TemporaryDirectory() as t:
            _, _, r = self.run_it(t, [{"about": "", "words": []}, {"fixes": []}, Stop("usage limit"), Stop("x")], lines=["走吧走吧"] * 100)
            self.assertEqual((r["checked"], bool(r["problem"])), (40, True))

    def test_names_without_ai_and_without_a_list(self):
        with tempfile.TemporaryDirectory() as t:
            work, d, r = self.run_it(t, [], lines=["林满你看林满快来"], names={"林小满": ["林满"]}, check_captions=False)
            self.assertEqual((self.calls, r["fixes"][0]["count"], self.read(work, d)[0]["text"]), ([], 2, "林小满你看林小满快来"))
        known = {"about": "", "words": [{"word": "李维", "also_written": ["李薇"], "what": "person"}]}
        with tempfile.TemporaryDirectory() as t:
            work, d, r = self.run_it(t, [known, {"fixes": [fix("李薇", "李维")]}], lines=["李薇你快过来看", "李维你在哪里"])
            l = self.read(work, d)
            self.assertEqual((l[0]["text"], "maybe" in l[0]), ("李薇你快过来看", False))
            self.assertIn("李维 1 处、李薇 1 处", "\n".join(cp.report(work)))
            self.assertIn("Never work out who a person is", self.calls[1][1])

    def test_another_agent_can_answer(self):
        with tempfile.TemporaryDirectory() as t:
            self.assertRaises(Waiting, self.run_it, t, [Waiting("x")])

    def test_old_fixes_do_not_touch_other_words(self):
        with tempfile.TemporaryDirectory() as t:
            work, d, _ = self.run_it(t, [{"about": "", "words": []}, {"fixes": [fix("雄", "熊")]}])
            write_json(self.kept, {"lines": said("英雄你好啊朋友"), "snr": 20})
            self.assertEqual(self.read(work, d)[0]["text"], "英雄你好啊朋友")


if __name__ == "__main__":
    unittest.main()
