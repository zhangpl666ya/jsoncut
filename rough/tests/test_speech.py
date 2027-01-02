"""Exchangeable speech engines, and Chinese, Japanese and English side by side."""
import re, tempfile, unittest, wave
from pathlib import Path
from unittest import mock

import numpy as np

from nightcut import speech
from nightcut.build import Timeline
from nightcut.common import DEFAULTS, Stop, Work

CFG = dict(DEFAULTS)


def words(text, start=0.0, step=0.25):
    """Single characters and English words, punctuation stays with the word before it."""
    out = []
    for m in re.finditer(r"[A-Za-z0-9']+[.,!?]*|[^\sA-Za-z0-9][，。、！？]*", text):
        out.append([m[0], round(start, 2), round(start + step - 0.05, 2)])
        start += step
    return out


def said(*texts):
    out, t = [], 0.0
    for n, text in enumerate(texts, 1):
        w = words(text, t)
        out.append({"id": f"L{n:03d}", "text": text, "start": w[0][1], "end": w[-1][2], "words": w, "level": -20})
        t = w[-1][2] + 1
    return out


class Fake(speech.Engine):
    calls = 0

    def utterances(self, x):
        Fake.calls += 1
        yield words("大家好。今日は浅草に来ました。"), "Laughter"
        yield words("This is great. Really!", 6), ""


class Engines(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        with wave.open(str(self.dir / "audio.wav"), "wb") as w:
            w.setnchannels(1), w.setsampwidth(2), w.setframerate(16000)
            w.writeframes(b"\x10\x00" * 16000 * 10)
        p = mock.patch.dict(speech.ENGINES, {"fake": Fake})
        p.start()
        self.addCleanup(self.tmp.cleanup)
        self.addCleanup(p.stop)
        Fake.calls = 0

    def hear(self, **cfg):
        cfg = {**CFG, "speech_engine": "fake", **cfg}
        work = Work(self.dir / "out", cfg)
        return speech.transcribe(work, {"audio": True}, self.dir, lambda: speech.engine(cfg)(cfg))

    def test_other_engine_same_form(self):
        r = self.hear()
        self.assertEqual([l["text"] for l in r["lines"]], ["大家好。", "今日は浅草に来ました。", "This is great.", "Really!"])
        self.assertEqual([l["event"] for l in r["lines"]], ["Laughter", "Laughter", "", ""])
        for l in r["lines"]:
            self.assertEqual(set(l), {"start", "end", "text", "words", "event", "level", "over_noise"})
            self.assertEqual((l["start"], l["end"]), (l["words"][0][1], l["words"][-1][2]))

    def test_results_are_kept_per_engine_model_and_language(self):
        self.hear(), self.hear()
        self.assertEqual(Fake.calls, 1)
        self.hear(language=["zh", "ja", "en"]), self.hear(speech_model="big"), self.hear()
        self.assertEqual(Fake.calls, 3)
        files = {speech.speech_file({**CFG, **c}, self.dir) for c in ({}, {"speech_engine": "fake"}, {"language": "ja"})}
        self.assertEqual(len(files), 3)

    def test_wrong_settings_and_answers(self):
        with self.assertRaises(Stop):
            speech.engine({**CFG, "speech_engine": "nobody"})
        self.assertEqual(speech.checked([["a", 1, 0.5], [" ", 1, 2], ["b", 0.4, 99]], 5), [["a", 1, 1.02], ["b", 1, 5]])
        with mock.patch.object(Fake, "uploads", True):
            self.assertRaises(Stop, speech.engine, {**CFG, "speech_engine": "fake"})
            self.assertIs(speech.engine({**CFG, "speech_engine": "fake", "allow_upload": True}), Fake)
        with self.assertRaises(ValueError):
            speech.checked([["a", None, 1]], 5)


class QuietSound(unittest.TestCase):
    def tone(self, db, seconds=3):
        t = np.arange(seconds * 16000) / 16000
        return (np.sin(2 * np.pi * 200 * t) * 10 ** (db / 20) * 2 ** .5).astype(np.float32)

    def test_only_quiet_talking_is_raised(self):
        self.assertAlmostEqual(speech.voice_level(self.tone(-46)), -46, delta=.1)
        self.assertAlmostEqual(speech.voice_level(speech.raise_quiet(self.tone(-46))), -20, delta=.2)
        for x in (self.tone(-30), self.tone(-20), self.tone(-56), self.tone(-70), np.zeros(48000, np.float32), np.zeros(0, np.float32), self.tone(-46)[:500]):
            self.assertIs(speech.raise_quiet(x), x)

    def test_loud_place_is_not_clipped_and_nothing_moves(self):
        x = self.tone(-46, 30)
        x[160000:176000] = self.tone(-6, 1)
        before, y = x.copy(), speech.raise_quiet(x)
        self.assertEqual((len(y), y.dtype), (len(x), x.dtype))
        self.assertTrue((x == before).all())
        self.assertLessEqual(np.abs(y).max(), 0.96)
        self.assertTrue((np.sign(y) == np.sign(x)).all())  # same wave at the same time
        loud = y[164000:172000] / np.where(x[164000:172000] == 0, 1, x[164000:172000])
        self.assertLess(np.ptp(loud[np.abs(x[164000:172000]) > .01]), 0.01)  # even gain, so the wave keeps its shape

    def test_kept_results_of_the_old_way_are_not_used(self):
        self.assertIn("quiet sound raised", speech.Listener.identity(CFG))


class Languages(unittest.TestCase):
    def out(self, *texts):
        lines = said(*texts)
        speech.mark_repeats(lines, CFG)
        return [n + 1 for n, l in enumerate(lines) if l["drop"]]

    def test_reading(self):
        self.assertEqual(speech.reading("东京 Tower！カメラ3台"), ["dong", "jing", "tower", "か", "め", "ら", "3", "tai"])

    def test_repeats(self):
        self.assertEqual(self.out("We are going to the tower", "We are going to the tower now"), [1])
        self.assertEqual(self.out("今日は浅草に来", "今日は浅草に来ました"), [1])
        self.assertEqual(self.out("今日は浅草に来ました", "今日は浅草に来ました"), [1])

    def test_different_sentences_stay(self):
        for pair in [("This ramen is so good", "This sushi is so good"), ("The first one is great", "The third one is great"),
                     ("そうですね", "そうですか"), ("今日は浅草に来ました", "今日は渋谷に来ました"), ("もう一回食べたいです", "行きましょう")]:
            self.assertEqual(self.out(*pair), [], pair)

    def test_retake_calls(self):
        for call in ("Let me try that again.", "もう一回。", "ごめん、もう一度お願いします", "やり直し！", "再来一遍"):
            self.assertEqual(self.out(call, "电车好挤啊"), [1], call)

    def test_fillers_of_several_characters(self):
        self.assertEqual(self.out("えーと。", "行きます"), [1])
        self.assertEqual(speech.filler_words(words("えーと、行きます"), CFG), {0, 1, 2})
        self.assertEqual(speech.filler_words(words("ねえーとても"), CFG), set())  # only looks like one

    def test_english_sentences(self):
        self.assertEqual([l["text"] for l in speech.sentences(words("It is good. It costs 3. 5 dollars"))], ["It is good.", "It costs 3.5 dollars"])

    def test_language_of_the_day(self):
        self.assertEqual(speech.language(["今天去浅草", "今日は浅草"]), "Chinese")
        self.assertEqual(speech.language(["今日は浅草に行きます", "好的"]), "Japanese")
        self.assertEqual(speech.language(["Let us go to 东京 tower now"]), "English")
        self.assertEqual(speech.language([]), "English")

    def test_japanese_caption_ends_between_words(self):
        with tempfile.TemporaryDirectory() as t:
            tl = Timeline(Work(Path(t), CFG), Path(t), {"clips": []})
            lines = said("私たちは今日とても有名な浅草の雷門を見に来ました")
            tl.n = 900
            tl.captions(lines, [(0, 30, 0)])
            self.assertEqual("".join(c["text"] for c in tl.text), lines[0]["text"])
            self.assertEqual(tl.text[1]["text"][:2], "浅草")


if __name__ == "__main__":
    unittest.main()
