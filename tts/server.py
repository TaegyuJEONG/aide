"""Supertonic speech synthesis server (standard input/output).

Loads the model only once, takes requests one per line, and creates WAV files.
  Request: {"text": "...", "lang": "ko" | "en", "out": "/path/to.wav"}
  Response: {"ok": true, "out": "...", "ms": 1234}  or  {"ok": false, "error": "..."}
Voices: F1 for Korean, F4 for English (can be changed with VS_VOICE_KO, VS_VOICE_EN)
"""
import ast
import json
import os
import re
import shutil
import subprocess
import sys
import time

import numpy as np
import soundfile as sf
from supertonic import TTS

# Speaking speed (Supertonic default 1.05). Also shortens the pauses between sentences.
SPEED = float(os.environ.get("VS_VOICE_SPEED", "1.0"))
SILENCE = float(os.environ.get("VS_VOICE_SILENCE", "0.1"))
TAIL = float(os.environ.get("VS_VOICE_TAIL", "0.35"))  # Pause appended at the end (seconds)
# Upper limit on the speed the model generates at. Generating at 1.3x randomly breaks short sentences (2026-12-02, values measured with Whisper:
# generating "지원할까요?" ("shall we apply?") four times at 1.3x gave "지원할" · "치와 나" · "지원하죠" · silence; at 1.05x all four were correct).
# So the model only generates up to this speed, and anything above it is stretched with ffmpeg atempo (pitch preserved). The player plays the file it receives as is.
MODEL_MAX = float(os.environ.get("VS_VOICE_MODEL_MAX", "1.05"))
# Volume differed by up to 6 dB between sentences (sound suddenly getting louder): set every sentence to the same RMS, without letting the peaks go over.
TARGET_RMS = 10 ** (-22 / 20)
# Number of audio refinement steps (Supertonic default 8). 2026-12-02, 40 real Aide sentences × 3 runs: 5 steps was 41% faster (median 1.35 → 0.80 s)
# with the same or lower Whisper error rate (14.1% → 11.9%), 0 silences. From 4 steps down, words come out wrong ("공구", "구원"). The user chose 5.
STEPS = int(os.environ.get("VS_VOICE_STEPS", "5"))
PEAK_MAX = 0.89
# Even out the speaking pace from sentence to sentence (2026-12-08, reason: short sentences are too fast and uneven). Even at the same speed multiplier, the model
# reads short sentences fast: measuring 37 chunks of real answers at 1.6x, syllables per second excluding pauses were 10.8 for sentences of 8–20 syllables and 9.2 for sentences over 40 syllables (a 15% difference).
# So for Korean, measure the syllables per second of the audio the model made, and set atempo per sentence so that each speed multiplier gives the same pace (EVEN_RATE × multiplier).
# So that sentences where syllable counting is rough (numbers, English) don't go far off, the range of change is bounded to EVEN_MIN–EVEN_MAX times. If VS_VOICE_EVEN=0, behave as before.
EVEN = os.environ.get("VS_VOICE_EVEN", "1") != "0"
EVEN_RATE = float(os.environ.get("VS_VOICE_EVEN_RATE", "5.8"))  # Syllables per second at 1x speed (9.3 at 1.6x: the current pace of long sentences)
EVEN_MIN, EVEN_MAX = 0.8, 1.15
# Even out the leading and trailing silence too: the model arbitrarily added 0.2–0.4 s of silence at the start and 0.2–0.5 s at the end of each sentence (at 1.6x). The first sound was late by that much
# and the pauses between sentences were uneven at 0.5–0.9 s. Keep only LEAD_PAD of the leading silence, and set the end to PAUSE_END at a sentence end, or PAUSE_COMMA at a comma (seconds, in playback time).
LEAD_PAD = 0.03
PAUSE_END = float(os.environ.get("VS_VOICE_PAUSE", "0.55"))
PAUSE_COMMA = 0.22
VOICED = 0.006  # It is sound if the RMS of a 10 ms window is greater than this (after setting every sentence to -22 dB)
CONNECTIVE = re.compile(r"(?:[가-힣]고|[가-힣]며|[가-힣]면|는데|은데|던데|지만|니까|어서|아서|해서|도록|려고)$")  # Same as CONNECTIVE in src/speech-plan.ts
VOICES = {"ko": os.environ.get("VS_VOICE_KO", "F1"), "en": os.environ.get("VS_VOICE_EN", "F4")}
# If a symbol the model can't read (e.g. ›) comes in, remove just that character and generate again. Separator symbols are changed to commas.
# 2026-12-07: the problem where "에이드 › 기억" ("Aide › Memory") caused an unsupported character error and the whole sentence fell back to the Mac's say.
UNSUPPORTED_RE = re.compile(r"unsupported character\(s\): (\[.*\])")
SEPARATORS = set("›»•·|→←")
MAX_STRIP_ROUNDS = 3

# a new Mac has no ffmpeg: the installer brings one inside the Python package imageio-ffmpeg
FFMPEG = shutil.which("ffmpeg")
if not FFMPEG:
    try:
        import imageio_ffmpeg
        FFMPEG = imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        FFMPEG = "ffmpeg"

tts = TTS()
styles = {lang: tts.get_voice_style(v) for lang, v in VOICES.items()}
print(json.dumps({"ready": True, "voices": VOICES}), flush=True)


def strip_bad(text, bad):
    out = []
    for ch in text:
        if ch in bad:
            out.append(", " if ch in SEPARATORS else " ")
        else:
            out.append(ch)
    cleaned = re.sub(r"\s+", " ", "".join(out)).strip()
    cleaned = re.sub(r"(\s*,\s*)+", ", ", cleaned).strip(" ,")
    if not re.search(r"[\w가-힣]", cleaned):
        raise ValueError("unsupported: no text left after removing the characters")
    return cleaned


def synth(text, style, lang, speed):
    """Makes audio with the model. Removes unreadable characters and tries again. Returns (wav, tries, text, removed)."""
    removed = []
    for _ in range(MAX_STRIP_ROUNDS + 1):
        try:
            tries = 0
            while True:  # The model sometimes makes a file with no sound: make it once more
                tries += 1
                wav, _ = tts.synthesize(text, voice_style=style, lang=lang, speed=speed, silence_duration=SILENCE, total_steps=STEPS)
                wav = np.asarray(wav, dtype=np.float32).squeeze()
                if np.max(np.abs(wav)) >= 0.02 or tries >= 2:
                    break
            return wav, tries, text, removed
        except Exception as e:
            m = UNSUPPORTED_RE.search(str(e))
            if not m:
                raise
            bad = set(ast.literal_eval(m.group(1)))
            removed += sorted(bad)
            text = strip_bad(text, bad)
    raise ValueError("unsupported: still failing after removing the characters")


def syllables(text):
    """Number of syllables read aloud (rough): 1 per Hangul character, the number of vowel clusters for an English word, 1 per digit."""
    hangul = len(re.findall(r"[가-힣]", text))
    latin = sum(max(1, len(re.findall(r"[aeiouy]+", w, re.I))) for w in re.findall(r"[A-Za-z]+", text))
    return hangul + latin + len(re.findall(r"\d", text))


def frames(wav, sr):
    """Whether there is sound in each 10ms window"""
    win = int(sr * 0.01)
    n = len(wav) // win
    if n == 0:
        return np.zeros(0, dtype=bool), win
    return np.sqrt((wav[: n * win].reshape(n, win) ** 2).mean(1)) > VOICED, win


def voiced_seconds(on):
    """Time with sound (excluding pauses longer than 120ms)"""
    idx = np.where(on)[0]
    if not len(idx):
        return 0.0
    seg = on[idx[0]: idx[-1] + 1]
    pause = run = 0
    for v in seg:
        if not v:
            run += 1
        else:
            if run > 12:
                pause += run
            run = 0
    return (len(seg) - pause) * 0.01


for line in sys.stdin:
    try:
        req = json.loads(line)
        lang = req.get("lang") if req.get("lang") in styles else "en" if str(os.environ.get("VS_LOCALE", "")).lower().startswith("en") else "ko"
        t0 = time.time()
        # Quotation marks are not read aloud, but when they are in a short chunk the model mangles words (measured by transcription on 2026-12-08: 역할 안은 나누지 않는다 ("the role proposal is not split") was wrong 6 of 7 times on both the old and new server; with the quotes removed, all 6 were correct). So they are removed before being given to the model.
        # English contraction apostrophes (I'll, don't) are kept.
        text = re.sub(r"[\"‘“”「」『』]|(?<![A-Za-z])['’]|['’](?![A-Za-z])", "", req["text"])
        text = re.sub(r"\s+", " ", text).strip()
        # Without sentence-ending punctuation the model under-produces the last syllable: append a period.
        # A chunk ending with a comma (the first sentence sent early at its first comma) is left as is: an intonation that carries on rather than falling (2026-12-02, the user listened and chose it)
        # A chunk cut at a connective ending ("않고", "하는데") (a long comma-less sentence cut by src/speech-plan.ts) gets a comma: a continuing intonation
        if text and text[-1] not in ".!?…。？！~,，":
            text += "," if lang == "ko" and CONNECTIVE.search(text) else "."
        speed = float(req.get("speed") or SPEED)
        model_speed = min(speed, MODEL_MAX)
        wav, tries, text, removed = synth(text, styles[lang], lang, model_speed)
        rms = float(np.sqrt(np.mean(wav ** 2)))
        if rms > 1e-4:
            wav = wav * min(TARGET_RMS / rms, PEAK_MAX / float(np.max(np.abs(wav))))
        rate = speed / model_speed
        sr = tts.sample_rate
        on, win = frames(wav, sr)
        idx = np.where(on)[0]
        even = 1.0
        if len(idx):
            # Same pace for every sentence (EVEN above)
            vs = voiced_seconds(on)
            syl = syllables(text)
            if EVEN and lang == "ko" and vs > 0.2 and syl >= 2:
                even = min(EVEN_MAX, max(EVEN_MIN, EVEN_RATE * speed / (syl / vs * rate)))
                rate *= even
            # Keep only a little leading silence, and at the end only the set pause after the last sound (LEAD_PAD, PAUSE_* above)
            first, last = idx[0] * win, (idx[-1] + 1) * win
            pad_front = int(LEAD_PAD * rate * sr)
            pause = PAUSE_COMMA if text.rstrip()[-1:] in ",，" else PAUSE_END
            wav = np.concatenate([np.zeros(pad_front, dtype=wav.dtype), wav[max(0, first - int(0.02 * sr)): last + int(0.06 * sr)],
                                  np.zeros(int(pause * rate * sr), dtype=wav.dtype)])
        speech_ms = int(len(wav) / sr / rate * 1000)  # How long the speech lasts (up to the trailing pause): the next sentence starts then, and the captions follow along in step with this time
        # Append a pause at the end: so the player doesn't cut off the last sound (so everything up to the last word is heard)
        tail = np.zeros(int(sr * TAIL), dtype=wav.dtype)
        wav = np.concatenate([wav, tail])
        if abs(rate - 1) > 0.001:
            raw = req["out"] + ".raw.wav"
            sf.write(raw, wav, tts.sample_rate)
            chain, r = [], rate
            while r > 2.0:  # atempo goes up to 2x per stage
                chain.append("atempo=2.0"); r /= 2.0
            chain.append(f"atempo={r:.4f}")
            subprocess.run([FFMPEG, "-y", "-loglevel", "error", "-i", raw, "-filter:a", ",".join(chain), req["out"]], check=True)
            os.unlink(raw)
        else:
            sf.write(req["out"], wav, tts.sample_rate)
        print(json.dumps({"ok": True, "out": req["out"], "ms": int((time.time() - t0) * 1000), "tries": tries, "speech_ms": speech_ms, "lang": lang, "voice": VOICES[lang], "even": round(even, 3), "removed": removed}, ensure_ascii=False), flush=True)
    except Exception as e:  # The server keeps running even if one request fails
        print(json.dumps({"ok": False, "error": str(e)[:300]}), flush=True)
