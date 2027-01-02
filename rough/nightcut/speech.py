"""Find speech, write it down with times, and mark repeats, filler words and pauses."""
import difflib, hashlib, re, shutil, tarfile, urllib.request
from pathlib import Path

from .common import Stop, Work, app_home, digest, read_json, say, write_json

BASE = "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/"
MODEL = "sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17"
FILES = {"silero_vad.onnx": "9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6",
         MODEL + ".tar.bz2": "7d1efa2138a65b0b488df37f8b89e3d91a60676e416f515b952358d83dfd347e"}
RATE = 16000
STOPS = "。！？!?…"
# compared by sound, because a recogniser often picks another character with the same reading
REDO = re.compile(r"((zh|ch|c)ong ?lai|zai ?lai ?yi ?(bian|ci)|chong ?xin ?(shuo|lu|lai)|shuo ?cuo ?le|let ?me ?(try|do) ?(that|it) ?again|start ?over|^bu ?dui$)", re.I)
REDO_JA = re.compile(r"(じゃあ?|ごめん(なさい)?|すみません|ちょっと)?(もう(一回|いっかい|1回|一度|いちど|1度)|やり直し|やりなおし|撮り直し|言い直し|間違え(た|ました)|まちがえ(た|ました))(します|お願いします|ね)?")
PUNCT = re.compile(r"[\s，。！？、；：,.!?;:…\"'“”‘’（）()《》-]+")


def models_dir(cfg: dict) -> Path:
    return Path(cfg["models_dir"]) if cfg["models_dir"] else app_home() / "models"


def ready(cfg: dict) -> bool:
    d = models_dir(cfg)
    return (d / "silero_vad.onnx").exists() and (d / MODEL / "tokens.txt").exists() and (d / MODEL / "model.int8.onnx").exists()


def download(cfg: dict) -> None:
    d = models_dir(cfg)
    d.mkdir(parents=True, exist_ok=True)
    if ready(cfg):
        return
    for name, sha in FILES.items():
        target = d / name
        say(f"下载 {name}")
        part = target.with_name(name + ".part")
        h = hashlib.sha256()
        try:
            with urllib.request.urlopen(BASE + name, timeout=60) as r, open(part, "wb") as f:
                while chunk := r.read(1 << 20):
                    f.write(chunk)
                    h.update(chunk)
        except OSError as e:
            raise Stop(f"下载失败（{e}）。确认能打开 github.com，再运行一次 jsoncut rough setup。")
        if h.hexdigest() != sha:
            part.unlink()
            raise Stop(f"{name} 下载不完整，再运行一次 jsoncut rough setup。")
        part.replace(target)
        if name.endswith(".tar.bz2"):
            tmp = d / "unpack"
            shutil.rmtree(tmp, ignore_errors=True)
            with tarfile.open(target) as t:
                t.extractall(tmp, filter="data")
            shutil.rmtree(d / MODEL, ignore_errors=True)
            (tmp / MODEL).replace(d / MODEL)
            shutil.rmtree(tmp, ignore_errors=True)
            target.unlink()


class Engine:
    """Writes speech down. A new one needs utterances() and a line in ENGINES. Nothing else has to change.
    Whatever its service needs stays inside utterances(): cutting long sound into parts and adding their start to the times,
    joining pieces to words, milliseconds, trying again, deleting what was sent."""
    uploads = False  # True: the sound leaves this computer, so the user has to switch it on with allow_upload = true

    def __init__(self, cfg: dict):
        self.cfg = cfg

    @classmethod
    def identity(cls, cfg: dict) -> list:
        """Everything that changes the result. Kept results are used again only while this stays the same."""
        return [cfg["speech_engine"], cfg["speech_model"], cfg["language"]]

    def utterances(self, x):
        """x: 16 kHz mono, -1 to 1. Yields (words, event) in time order; words = [[text, start, end], ...] in seconds.
        A word is one Chinese or Japanese character (or a short word) or one English word, with its punctuation at the end.
        event is "" or a sound such as "Laughter"."""
        raise NotImplementedError

    def listen(self, x) -> list[dict]:
        """Lines: {start, end, text, words: [[text, start, end]], event}."""
        lines = []
        for words, event in self.utterances(x):
            lines += [{**l, "event": event} for l in sentences(checked(words, len(x) / RATE))]
        lines.sort(key=lambda l: l["start"])
        return [l for l in lines if bare(l["text"])]


def checked(words: list, length: float) -> list:
    """Times an engine may get slightly wrong are put right, a wrong form is refused before it can spoil a cut."""
    out = []
    for w in words:
        if len(w) != 3 or not isinstance(w[0], str) or not all(isinstance(t, (int, float)) for t in w[1:]):
            raise ValueError(f"the speech engine returned a word that is not [text, start, end]: {w!r}")
        if not w[0].strip():
            continue
        a = min(max(0.0, w[1], out[-1][1] if out else 0.0), length)
        out.append([w[0].strip(), round(a, 2), round(min(max(w[2], a + 0.02), max(length, a + 0.02)), 2)])
    return out


def voice_level(x) -> float:
    """How loud the louder tenth of the 100 ms pieces is, in dBFS: about the level of the talking."""
    import numpy as np
    n = RATE // 10
    if len(x) < n:
        return -120.0
    power = [float((x[i:i + n] ** 2).mean()) for i in range(0, len(x) - n + 1, n)]
    return float(10 * np.log10(np.percentile(power, 90) + 1e-12))


def raise_quiet(x, low: float = -35.0, target: float = -20.0, silent: float = -54.0):
    """Quiet talking is brought to a normal level for the recogniser only, which otherwise misses the start of sentences.
    Near silence stays as it is, or its hiss would be read as words. Loud places get less gain, so nothing is clipped. No time moves."""
    import numpy as np
    level = voice_level(x)
    if not silent < level < low:
        return x
    n = RATE // 10
    peak = np.array([np.abs(x[i:i + n]).max() for i in range(0, len(x), n)])
    gain = np.minimum(10 ** ((target - level) / 20), 0.95 / np.maximum(peak, 1e-6))
    gain = np.minimum(gain, np.minimum(np.append(gain[1:], gain[-1]), np.insert(gain[:-1], 0, gain[0])))  # down before the loud place
    out, middle = np.empty_like(x), (np.arange(len(gain)) + 0.5) * n
    for i in range(0, len(x), 60 * RATE):  # by the minute, an hour of sound needs no extra gigabyte
        part = x[i:i + 60 * RATE]
        out[i:i + len(part)] = part * np.interp(np.arange(i, i + len(part)), middle, gain)
    return np.clip(out, -0.98, 0.98)


class Listener(Engine):
    """Silero finds the speech, SenseVoice writes it down. Both run on the processor, offline."""

    @classmethod
    def identity(cls, cfg: dict) -> list:
        return ["local", cfg["speech_model"] or MODEL, cfg["language"], "quiet sound raised"]

    def __init__(self, cfg: dict):
        super().__init__(cfg)
        if cfg["speech_model"] not in ("", MODEL):
            raise Stop(f'speech_engine "local" knows only the model {MODEL}. Leave speech_model empty.')
        if not ready(cfg):
            raise Stop("缺少语音模型，先运行 jsoncut rough setup")
        import sherpa_onnx
        d = models_dir(cfg)
        self.asr = sherpa_onnx.OfflineRecognizer.from_sense_voice(
            model=str(d / MODEL / "model.int8.onnx"), tokens=str(d / MODEL / "tokens.txt"), num_threads=4,
            use_itn=True, language=cfg["language"] if isinstance(cfg["language"], str) else "auto")  # it takes one language only
        v = sherpa_onnx.VadModelConfig()
        v.silero_vad.model = str(d / "silero_vad.onnx")
        v.silero_vad.threshold = 0.45
        v.silero_vad.min_silence_duration = 0.35
        v.silero_vad.min_speech_duration = 0.2
        v.silero_vad.max_speech_duration = 20
        v.sample_rate = RATE
        self.vad_config, self.sherpa = v, sherpa_onnx

    def segments(self, x):
        vad = self.sherpa.VoiceActivityDetector(self.vad_config, buffer_size_in_seconds=60)
        for i in range(0, len(x), 512):
            vad.accept_waveform(x[i:i + 512])
            while not vad.empty():
                yield vad.front.start, len(vad.front.samples)
                vad.pop()
        vad.flush()
        while not vad.empty():
            yield vad.front.start, len(vad.front.samples)
            vad.pop()

    def utterances(self, x):
        x, last = raise_quiet(x), 0
        for start, size in self.segments(x):
            lo = max(last, start - int(0.25 * RATE))
            hi = min(len(x), start + size + int(0.25 * RATE))
            last = start + size
            s = self.asr.create_stream()
            s.accept_waveform(RATE, x[lo:hi])
            self.asr.decode_stream(s)
            r = s.result
            seg_end = min(len(x), start + size) / RATE
            words = []
            for tok, t in zip(r.tokens, r.timestamps):
                at = lo / RATE + t
                if words and not PUNCT.fullmatch(tok) and re.match(r"[A-Za-z'0-9]", tok) and re.search(r"[A-Za-z'0-9]$", words[-1][0]):
                    words[-1][0] += tok  # pieces of one English word or number
                elif PUNCT.fullmatch(tok) and words:
                    words[-1][0] += tok
                elif not PUNCT.fullmatch(tok):
                    words.append([tok.strip(), round(at, 2), 0])
            for a, b in zip(words, words[1:]):
                a[2] = round(min(b[1], a[1] + 0.45), 2)
            if words:
                words[-1][2] = round(max(words[-1][1] + 0.15, min(seg_end, words[-1][1] + 0.6)), 2)
            event = re.sub(r"[<|>]", "", getattr(r, "event", "") or "")
            yield words, event if event != "Speech" else ""


ENGINES = {"local": Listener}


def engine(cfg: dict) -> type[Engine]:
    if cfg["speech_engine"] not in ENGINES:
        raise Stop(f'speech_engine can be {", ".join(ENGINES)}, not "{cfg["speech_engine"]}".')
    found = ENGINES[cfg["speech_engine"]]
    if found.uploads and cfg["allow_upload"] is not True:
        raise Stop(f'speech_engine "{cfg["speech_engine"]}" sends your sound to a service on the internet. If you want that, set allow_upload = true.')
    return found


def speech_file(cfg: dict, folder: Path) -> Path:
    return folder / f"speech-{digest(engine(cfg).identity(cfg))}.json"


def join(words) -> str:
    out = ""
    for w in words:
        space = out and re.search(r"[A-Za-z0-9,.!?]$", out) and re.match(r"[A-Za-z0-9]", w[0])
        if space and (re.search(r"\d\.$", out) and w[0][0].isdigit() or re.search(r"\d,$", out) and re.match(r"\d{3}(\D|$)", w[0])):
            space = False  # 3.5 and 1,000 arrive in two pieces
        out += (" " if space else "") + w[0]
    return out


def sentences(words: list) -> list[dict]:
    lines, cur = [], []
    for n, w in enumerate(words):
        cur.append(w)
        after = words[n + 1] if n + 1 < len(words) else None
        gap = after[1] - w[1] if after else 9
        stop = w[0][-1] in STOPS or (w[0][-1] == "." and not (after and re.search(r"\d\.$", w[0]) and after[0][0].isdigit()))
        if stop or gap > 1.0 or (w[0][-1] in "，,、；;" and size("".join(c[0] + " " for c in cur)) > 28):
            lines.append({"start": cur[0][1], "end": cur[-1][2], "text": join(cur), "words": cur})
            cur = []
    return lines


def bare(text: str) -> str:
    return PUNCT.sub("", text).lower()


UNIT = re.compile(r"[0-9A-Za-z\u00c0-\u024f\uac00-\ud7af]+(?:['’][A-Za-z]+)*|[^\W_]|ー")
KANA = re.compile(r"[\u3041-\u3096\u30a1-\u30faー]")
LATIN = re.compile(r"[A-Za-z\u00c0-\u024f]")


def units(text: str) -> list[str]:
    """What gets compared: single characters of Chinese and Japanese, whole words of the rest."""
    return UNIT.findall(text)


def size(text: str) -> float:
    """Length as a listener feels it: an English word counts like two characters."""
    return sum(2 if LATIN.match(u) else 1 for u in units(text))


def reading(text: str) -> list[str]:
    """Pinyin without tones for Chinese characters, hiragana for kana, lower case words for the rest."""
    from pypinyin import lazy_pinyin
    out = []
    for u in units(text):
        if KANA.match(u):
            out.append(chr(ord(u) - 0x60) if "\u30a1" <= u <= "\u30f6" else u)
        else:
            out += [p.lower() for p in lazy_pinyin(u)]
    return out


def language(texts: list[str]) -> str:
    """Language of most of the lines. Kana makes a line Japanese, its kanji alone would look like Chinese."""
    votes = {"Chinese": 0.0, "Japanese": 0.0, "English": 0.0}
    for t in texts:
        kana, latin = len(KANA.findall(t)), sum(2 for u in units(t) if LATIN.match(u))
        han = sum("\u4e00" <= ch <= "\u9fff" for ch in t)
        votes["Japanese" if kana > 0.2 * (kana + han) and kana >= latin else "Chinese" if han >= latin else "English"] += size(t)
    return max(votes, key=votes.get) if any(votes.values()) else "English"


def retake_call(text: str) -> bool:
    if size(text) > 16:
        return False
    return bool(REDO.search(" ".join(reading(text))) or REDO_JA.fullmatch(bare(text)))


def filler_words(words: list, cfg: dict) -> set[int]:
    """Places of filler words. えーと arrives as three words, so it counts only when it stands apart from its neighbours."""
    fill, out = {bare(f) for f in cfg["fillers"]}, set()
    most, n = max(map(len, fill), default=0), 0
    while n < len(words):
        end = n
        for k in range(n, min(len(words), n + most)):
            if k > n and bare("".join(w[0] for w in words[n:k + 1])) in fill:
                before = n == 0 or PUNCT.search(words[n - 1][0][-1]) or words[n][1] - words[n - 1][2] >= 0.2
                after = k == len(words) - 1 or PUNCT.search(words[k][0][-1]) or words[k + 1][1] - words[k][2] >= 0.2
                end = k + 1 if before and after else end
        if end == n and bare(words[n][0]) in fill:
            end = n + 1
        out |= set(range(n, end))
        n = max(end, n + 1)
    return out


def mark_repeats(lines: list[dict], cfg: dict) -> None:
    """The last full version of a repeated line wins. 'drop' says why a line is out."""
    for l in lines:
        l["drop"], l["loose"] = "", loosely(l["text"])
        if len(filler_words(l["words"], cfg)) == len(l["words"]):
            l["drop"] = "filler"
    for n, l in enumerate(lines):
        if retake_call(l["text"]):
            l["drop"] = "retake call"
        elif size(l["text"]) <= 4 and l.get("over_noise", 99) < 3:
            l["drop"] = "probably no speech"
    for n, l in enumerate(lines):
        if l["drop"]:
            continue
        a = strip_fill(l, cfg)
        seen = 0
        for later in lines[n + 1:]:
            if later["drop"]:
                continue
            seen += 1
            if seen > 3 or later["start"] - l["end"] > 45:
                break
            b = strip_fill(later, cfg)
            if len(a) < 3 or len(b) < 3:
                continue
            same = difflib.SequenceMatcher(None, a, b, autojunk=False)
            head = same.find_longest_match(0, len(a), 0, len(b))
            # Chinese characters say much each. Kana endings and English words are shared by quite different sentences.
            loose = l["loose"] or later["loose"]
            least, alike = (5 if l["loose"] == "kana" else 3, 0.86) if loose else (3, 0.72)
            broke_off = len(a) <= len(b) and head.a <= 1 and head.b <= 1 and head.size >= max(least, 0.6 * len(a))
            if (same.ratio() >= alike and len(b) >= 0.7 * len(a)) or broke_off:
                l["drop"], l["better"] = "repeat", later["id"]
                break


def loosely(text: str) -> str:
    u = units(text)
    kana, latin = sum(bool(KANA.match(x)) for x in u), sum(bool(LATIN.match(x)) for x in u)
    return "kana" if 3 * kana >= len(u) > 0 else "latin" if 2 * latin > len(u) else ""


def strip_fill(l: dict, cfg: dict) -> list[str]:
    fill = filler_words(l["words"], cfg)
    return reading(join([w for n, w in enumerate(l["words"]) if n not in fill]))


def spoken_ranges(line: dict, cfg: dict, keep_pauses: bool = False) -> list[list[float]]:
    """Parts of a line to keep: filler words out, long pauses shortened."""
    fill = filler_words(line["words"], cfg)
    words, runs = line["words"], []
    for n, w in enumerate(words):
        if n in fill and not keep_pauses:
            continue
        joined = runs and runs[-1][2] == n - 1
        if joined and (keep_pauses or w[1] - runs[-1][1] <= cfg["max_pause"]):
            runs[-1][1:] = [w[2], n]
        else:
            runs.append([w[1], w[2], n])
    return [[a, b] for a, b, _ in runs]


def read_wav(path: Path):
    import wave
    import numpy as np
    with wave.open(str(path)) as w:
        return np.frombuffer(w.readframes(w.getnframes()), np.int16).astype(np.float32) / 32768


def loudness(x, a: float, b: float) -> float:
    import numpy as np
    part = x[int(a * RATE):int(b * RATE)]
    return float(20 * np.log10(np.sqrt((part ** 2).mean()) + 1e-6)) if len(part) else -120.0


def transcribe(work: Work, clip: dict, folder: Path, listener) -> dict:
    """speech-*.json of one clip: its lines and how far the voice stands out from the noise."""
    import numpy as np
    kept = speech_file(work.cfg, folder)
    done = read_json(kept)
    if done is not None:
        return done
    if not clip["audio"]:
        result = {"lines": [], "snr": None}
    else:
        x = read_wav(folder / "audio.wav")
        lines = listener().listen(x)
        talk = np.zeros(len(x), bool)
        for l in lines:
            l["level"] = round(loudness(x, l["start"], l["end"]), 1)
            talk[int(l["start"] * RATE):int(l["end"] * RATE)] = True
        rms = lambda y: 20 * np.log10(np.sqrt((y ** 2).mean()) + 1e-6)
        rest = x[~talk]
        floor = rms(rest) if len(rest) > RATE // 4 else -120
        for l in lines:
            l["over_noise"] = round(float(l["level"] - floor), 1)
        snr = round(float(rms(x[talk]) - rms(rest)), 1) if lines and len(rest) > RATE // 4 else None
        result = {"lines": lines, "snr": snr, "level": round(float(rms(x)), 1) if len(x) else -120}
    write_json(kept, result)
    return result


def quiet_point(x, lo: float, hi: float, fallback: float) -> float:
    """Quietest 30 ms between two times: the place where a cut is heard least."""
    import numpy as np
    a, b, n = int(max(0, lo) * RATE), int(hi * RATE), int(0.03 * RATE)
    part = x[a:b]
    if len(part) < 2 * n:
        return fallback
    energy = np.convolve(part ** 2, np.ones(n) / n, "valid")
    return (a + int(energy.argmin()) + n // 2) / RATE
