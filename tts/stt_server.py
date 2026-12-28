"""Whisper transcription server (standard input/output, mlx-whisper, large-v3-turbo).

Loads the model only once and takes requests one per line. If a request has language, it is fixed to that language; otherwise it is auto-detected (mixed Korean/English is fine).
  Request: {"audio": "/path/to.caf", "language": "en"}
  Response: {"ok": true, "text": "...", "lang": "ko", "ms": 812}  or  {"ok": false, "error": "..."}
Proper noun hints are read from config/vocabulary.json (default) and ~/.aide/config/vocabulary.json (the user's own) and passed as initial_prompt.
"""
import json
import os
import sys
import time

import mlx_whisper

MODEL = os.environ.get("VS_STT_MODEL", "mlx-community/whisper-large-v3-turbo")
SHIPPED = os.path.join(os.path.dirname(__file__), "..", "config")  # Default words
MINE = os.path.join(os.path.expanduser(os.environ.get("AIDE_HOME") or "~/.aide"), "config")  # My words


def vocab(name) -> list:
    out = []
    for folder in (SHIPPED, MINE):
        try:
            with open(os.path.join(folder, name), encoding="utf-8") as f:
                out += [w for w in json.load(f) if isinstance(w, str) and w not in out]
        except Exception:
            pass
    return out


def hint(language=None) -> str:
    # Read on every request, so added words take effect without restarting
    # When locked to English, the Korean words (커맨더, "commander") must be left out so short utterances aren't written in Korean
    head = "Aide, Command Center, " if language == "en" else "Aide, 커맨더, "
    # When locked to English, the list of English proper nouns (vocabulary.en.json)
    words = (vocab("vocabulary.en.json") if language == "en" else []) or vocab("vocabulary.json")
    return head + ", ".join(words) + "." if words else head + "Command Center."


# Preload the model (so the first request isn't slow): run it once on a short silence
import numpy as np  # noqa: E402

from mlx_whisper.audio import load_audio as _ffmpeg_load  # noqa: E402
import shutil  # noqa: E402
import subprocess  # noqa: E402
import tempfile  # noqa: E402
import wave  # noqa: E402


def load_audio(path):
    """Reads a recording as 16 kHz mono float. mlx_whisper's load_audio needs ffmpeg, which a new Mac doesn't have:
    in that case, convert to 16-bit WAV with afconvert, which macOS always has, and read that (installed app, docs/spec/16-install.md)."""
    if shutil.which("ffmpeg"):
        return _ffmpeg_load(path)
    with tempfile.TemporaryDirectory() as d:
        out = os.path.join(d, "a.wav")
        subprocess.run(["/usr/bin/afconvert", "-f", "WAVE", "-d", "LEI16@16000", "-c", "1", path, out], check=True, capture_output=True)
        with wave.open(out, "rb") as w:
            pcm = w.readframes(w.getnframes())
    return np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768.0


def louder(path):
    """Reads a recording and raises its volume (so that the loudest sound becomes 0.9).

    Voices picked up by the MacBook microphone are quiet (loudest sound 0.04~0.14). Measured on a recording of just over 1 minute,
    passing it as is split words apart and transcribed them wrong, while passing it amplified gave the same words as macOS dictation.
    Recordings without speech (no 0.1 s segment exceeds 0.01) are not amplified: amplifying noise makes Whisper make up words.
    """
    a = np.array(load_audio(path)).astype(np.float32)
    n = len(a) // 1600 * 1600
    if n == 0:
        return a
    if float(np.sqrt((a[:n].reshape(-1, 1600) ** 2).mean(1)).max()) <= 0.01:
        return a
    peak = float(np.abs(a).max())
    return a * (0.9 / peak) if 0 < peak < 0.9 else a


t0 = time.time()
mlx_whisper.transcribe(np.zeros(16000, dtype=np.float32), path_or_hf_repo=MODEL)
print(json.dumps({"ready": True, "model": MODEL, "load_ms": int((time.time() - t0) * 1000)}), flush=True)

for line in sys.stdin:
    try:
        req = json.loads(line)
        t = time.time()
        lang = req.get("language") or None
        r = mlx_whisper.transcribe(
            louder(req["audio"]),
            path_or_hf_repo=MODEL,
            language=lang,
            initial_prompt=hint(lang),
            condition_on_previous_text=False,
            temperature=0.0,
        )
        text = (r.get("text") or "").strip()
        # Whisper sometimes copies the hint sentence verbatim on silence, so filter that out (only when it is a comma-joined list of words:
        # a short utterance like "Piano." must not be erased just because it matches a hint word)
        if text and "," in text and text.rstrip(".") in hint(lang).rstrip("."):
            text = ""
        print(json.dumps({"ok": True, "text": text, "lang": r.get("language"), "ms": int((time.time() - t) * 1000)}, ensure_ascii=False), flush=True)
    except Exception as e:
        print(json.dumps({"ok": False, "error": str(e)[:300]}), flush=True)
