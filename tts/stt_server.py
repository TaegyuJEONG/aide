"""Whisper 받아쓰기 서버 (표준 입출력, mlx-whisper, large-v3-turbo).

모델을 한 번만 읽어두고, 한 줄에 하나씩 요청을 받는다. 언어는 요청에 language가 있으면 그 언어로 고정, 없으면 자동 감지(한국어/영어 섞여도 됨).
  요청: {"audio": "/path/to.caf", "language": "en"}
  응답: {"ok": true, "text": "...", "lang": "ko", "ms": 812}  또는  {"ok": false, "error": "..."}
고유명사 힌트는 config/vocabulary.json(기본)과 ~/.aide/config/vocabulary.json(내 것)에서 읽어 initial_prompt로 준다.
"""
import json
import os
import sys
import time

import mlx_whisper

MODEL = os.environ.get("VS_STT_MODEL", "mlx-community/whisper-large-v3-turbo")
SHIPPED = os.path.join(os.path.dirname(__file__), "..", "config")  # 기본 낱말
MINE = os.path.join(os.path.expanduser(os.environ.get("AIDE_HOME") or "~/.aide"), "config")  # 내 낱말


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
    # 매 요청마다 읽어서, 단어를 추가하면 다시 시작하지 않아도 반영된다
    # 영어로 고정할 땐 한국어 낱말(커맨더)을 빼야 짧은 말이 한국어로 적히지 않는다
    head = "Aide, Command Center, " if language == "en" else "Aide, 커맨더, "
    # 영어로 고정할 때는 영어 고유명사 목록 (vocabulary.en.json)
    words = (vocab("vocabulary.en.json") if language == "en" else []) or vocab("vocabulary.json")
    return head + ", ".join(words) + "." if words else head + "Command Center."


# 모델 미리 읽기 (첫 요청이 느리지 않게): 짧은 무음으로 한 번 돌린다
import numpy as np  # noqa: E402

from mlx_whisper.audio import load_audio as _ffmpeg_load  # noqa: E402
import shutil  # noqa: E402
import subprocess  # noqa: E402
import tempfile  # noqa: E402
import wave  # noqa: E402


def load_audio(path):
    """녹음을 16 kHz 모노 float로 읽는다. mlx_whisper의 load_audio는 ffmpeg가 있어야 하는데 새 맥에는 없다:
    그때는 macOS에 늘 있는 afconvert로 16비트 WAV로 바꿔 읽는다 (설치본, docs/spec/16-install.md)."""
    if shutil.which("ffmpeg"):
        return _ffmpeg_load(path)
    with tempfile.TemporaryDirectory() as d:
        out = os.path.join(d, "a.wav")
        subprocess.run(["/usr/bin/afconvert", "-f", "WAVE", "-d", "LEI16@16000", "-c", "1", path, out], check=True, capture_output=True)
        with wave.open(out, "rb") as w:
            pcm = w.readframes(w.getnframes())
    return np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768.0


def louder(path):
    """녹음을 읽어 소리를 키운다 (가장 큰 소리가 0.9가 되게).

    맥북 마이크로 받은 목소리는 작다 (가장 큰 소리 0.04~0.14). 1분 남짓한 녹음으로 재 보니
    그대로 주면 낱말이 쪼개지고 틀리게 받아 적었고, 키워서 주면 macOS 받아쓰기와 같은 말이 나왔다.
    말소리가 없는 녹음(0.1초 구간 중 어느 것도 0.01을 넘지 않음)은 키우지 않는다: 잡음을 키우면 Whisper가 말을 지어낸다.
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
        # Whisper는 무음에서 힌트 문장을 그대로 따라 쓰는 경우가 있어 걸러낸다 (쉼표로 이어진 낱말 목록일 때만:
        # "Piano." 같은 짧은 말이 힌트 낱말과 같다고 지우면 안 된다)
        if text and "," in text and text.rstrip(".") in hint(lang).rstrip("."):
            text = ""
        print(json.dumps({"ok": True, "text": text, "lang": r.get("language"), "ms": int((time.time() - t) * 1000)}, ensure_ascii=False), flush=True)
    except Exception as e:
        print(json.dumps({"ok": False, "error": str(e)[:300]}), flush=True)
