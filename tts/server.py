"""Supertonic 음성 합성 서버 (표준 입출력).

모델을 한 번만 읽어두고, 한 줄에 하나씩 요청을 받아 WAV 파일을 만든다.
  요청: {"text": "...", "lang": "ko" | "en", "out": "/path/to.wav"}
  응답: {"ok": true, "out": "...", "ms": 1234}  또는  {"ok": false, "error": "..."}
목소리: 한국어 F1, 영어 F4 (VS_VOICE_KO, VS_VOICE_EN으로 바꿀 수 있음)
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

# 말하기 속도 (Supertonic 기본 1.05). 문장 사이 쉼도 줄인다.
SPEED = float(os.environ.get("VS_VOICE_SPEED", "1.4"))
SILENCE = float(os.environ.get("VS_VOICE_SILENCE", "0.1"))
TAIL = float(os.environ.get("VS_VOICE_TAIL", "0.35"))  # 끝에 붙이는 쉼 (초)
# 모델이 만드는 속도의 상한. 1.3배로 만들면 짧은 문장이 무작위로 깨진다 (2026-12-02 Whisper로 잰 값:
# "지원할까요?"를 1.3배로 네 번 만들면 "지원할" · "치와 나" · "지원하죠" · 무음, 1.05배는 네 번 다 맞음).
# 그래서 모델은 이 속도까지만 만들고, 그 위는 ffmpeg atempo(음 높이 유지)로 늘린다. 재생기는 받은 파일을 그대로 튼다.
MODEL_MAX = float(os.environ.get("VS_VOICE_MODEL_MAX", "1.05"))
# 문장마다 음량이 6dB까지 달랐다 (갑자기 커지는 소리): 모든 문장을 같은 RMS로 맞추고 봉우리는 넘지 않게 한다.
TARGET_RMS = 10 ** (-22 / 20)
# 소리를 다듬는 횟수 (Supertonic 기본 8). 2026-12-02 실제 Aide 문장 40개 × 3번: 5단계가 41% 빠르고(중앙값 1.35 → 0.80초)
# Whisper 오류율은 같거나 낮았다(14.1% → 11.9%), 무음 0. 4단계부터는 낱말이 틀린다("공구", "구원"). 사용자가 5로 정했다.
STEPS = int(os.environ.get("VS_VOICE_STEPS", "5"))
PEAK_MAX = 0.89
# 문장마다 말 빠르기를 고르게 (2026-12-08, 이유: 짧은 문장이 너무 빠르고 고르지 않다). 같은 배속이어도 모델은
# 짧은 문장을 빨리 읽는다: 실제 대답 37조각을 1.6배로 재니 쉼을 뺀 음절/초가 8~20음절 문장 10.8, 40음절 넘는 문장 9.2 (15% 차이).
# 그래서 한국어는 모델이 만든 소리의 음절/초를 재서, 배속마다 같은 빠르기(EVEN_RATE × 배속)가 되게 atempo를 문장마다 맞춘다.
# 음절 세기가 거친 문장(숫자, 영어)이 크게 틀어지지 않게 바꾸는 폭은 EVEN_MIN~EVEN_MAX배로 묶는다. VS_VOICE_EVEN=0이면 예전처럼.
EVEN = os.environ.get("VS_VOICE_EVEN", "1") != "0"
EVEN_RATE = float(os.environ.get("VS_VOICE_EVEN_RATE", "5.8"))  # 1배속의 음절/초 (1.6배에서 9.3: 지금 긴 문장의 빠르기)
EVEN_MIN, EVEN_MAX = 0.8, 1.15
# 앞뒤 무음도 고르게: 모델은 문장마다 앞에 0.2~0.4초, 끝에 0.2~0.5초(1.6배 기준)의 무음을 제멋대로 붙였다. 첫 소리가 그만큼 늦고
# 문장 사이 쉼이 0.5~0.9초로 들쭉날쭉했다. 앞 무음은 LEAD_PAD만 남기고, 끝은 문장 끝이면 PAUSE_END, 쉼표면 PAUSE_COMMA로 맞춘다 (재생 시간 기준 초).
LEAD_PAD = 0.03
PAUSE_END = float(os.environ.get("VS_VOICE_PAUSE", "0.55"))
PAUSE_COMMA = 0.22
VOICED = 0.006  # 10ms 창의 RMS가 이보다 크면 소리 (모든 문장을 -22dB로 맞춘 뒤)
CONNECTIVE = re.compile(r"(?:[가-힣]고|[가-힣]며|[가-힣]면|는데|은데|던데|지만|니까|어서|아서|해서|도록|려고)$")  # src/speech-plan.ts CONNECTIVE와 같게
VOICES = {"ko": os.environ.get("VS_VOICE_KO", "F1"), "en": os.environ.get("VS_VOICE_EN", "F4")}
# 모델이 못 읽는 기호(예: ›)가 들어오면 그 글자만 빼고 다시 만든다. 구분 기호는 쉼표로 바꾼다.
# 2026-12-07: "에이드 › 기억"이 unsupported character 오류로 문장 전체가 맥 say로 넘어가던 문제.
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
        raise ValueError("unsupported 글자를 빼고 나니 남은 글이 없다")
    return cleaned


def synth(text, style, lang, speed):
    """모델로 소리를 만든다. 못 읽는 글자는 빼고 다시 만든다. (wav, tries, text, removed) 돌려준다."""
    removed = []
    for _ in range(MAX_STRIP_ROUNDS + 1):
        try:
            tries = 0
            while True:  # 모델이 가끔 소리 없는 파일을 만든다: 한 번 더 만든다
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
    raise ValueError("unsupported 글자를 빼도 계속 실패")


def syllables(text):
    """읽히는 음절 수 (거칠게): 한글 한 글자 1, 영어 낱말은 모음 덩어리 수, 숫자 한 자리 1."""
    hangul = len(re.findall(r"[가-힣]", text))
    latin = sum(max(1, len(re.findall(r"[aeiouy]+", w, re.I))) for w in re.findall(r"[A-Za-z]+", text))
    return hangul + latin + len(re.findall(r"\d", text))


def frames(wav, sr):
    """10ms 창마다 소리가 있는지"""
    win = int(sr * 0.01)
    n = len(wav) // win
    if n == 0:
        return np.zeros(0, dtype=bool), win
    return np.sqrt((wav[: n * win].reshape(n, win) ** 2).mean(1)) > VOICED, win


def voiced_seconds(on):
    """소리가 난 시간 (120ms 넘는 쉼은 빼고)"""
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
        lang = req.get("lang") if req.get("lang") in styles else "ko"
        t0 = time.time()
        # 따옴표는 소리로 읽히지 않는데, 짧은 조각에 있으면 모델이 낱말을 뭉갠다 (2026-12-08 받아쓰기로 잼: 역할 안은 나누지 않는다가 옛·새 서버 모두 7번 중 6번 틀림, 따옴표를 빼면 6번 다 맞음). 그래서 모델에 주기 전에 뺀다.
        # 영어의 줄임 따옴표(I'll, don't)는 남긴다.
        text = re.sub(r"[\"‘“”「」『』]|(?<![A-Za-z])['’]|['’](?![A-Za-z])", "", req["text"])
        text = re.sub(r"\s+", " ", text).strip()
        # 문장 끝 부호가 없으면 모델이 마지막 음절을 덜 만든다: 마침표를 붙인다.
        # 쉼표로 끝나는 조각(첫 문장을 첫 쉼표에서 먼저 보낸 것)은 그대로 둔다: 내려 읽지 않고 이어지는 억양 (2026-12-02 사용자가 들어 보고 고름)
        # 이어 주는 말끝("않고", "하는데")에서 끊긴 조각(src/speech-plan.ts가 쉼표 없는 긴 문장을 끊은 것)은 쉼표를 붙인다: 이어지는 억양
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
            # 문장마다 같은 빠르기로 (위 EVEN)
            vs = voiced_seconds(on)
            syl = syllables(text)
            if EVEN and lang == "ko" and vs > 0.2 and syl >= 2:
                even = min(EVEN_MAX, max(EVEN_MIN, EVEN_RATE * speed / (syl / vs * rate)))
                rate *= even
            # 앞 무음은 조금만 남기고, 끝은 마지막 소리 뒤에 정한 쉼만 (위 LEAD_PAD, PAUSE_*)
            first, last = idx[0] * win, (idx[-1] + 1) * win
            pad_front = int(LEAD_PAD * rate * sr)
            pause = PAUSE_COMMA if text.rstrip()[-1:] in ",，" else PAUSE_END
            wav = np.concatenate([np.zeros(pad_front, dtype=wav.dtype), wav[max(0, first - int(0.02 * sr)): last + int(0.06 * sr)],
                                  np.zeros(int(pause * rate * sr), dtype=wav.dtype)])
        speech_ms = int(len(wav) / sr / rate * 1000)  # 말소리가 이어지는 시간 (끝의 쉼까지): 다음 문장은 이때 시작하고 자막이 이 시간에 맞춰 따라간다
        # 끝에 쉼을 붙인다: 재생기가 마지막 소리를 자르지 않게 (마지막 단어까지 다 들리게)
        tail = np.zeros(int(sr * TAIL), dtype=wav.dtype)
        wav = np.concatenate([wav, tail])
        if abs(rate - 1) > 0.001:
            raw = req["out"] + ".raw.wav"
            sf.write(raw, wav, tts.sample_rate)
            chain, r = [], rate
            while r > 2.0:  # atempo는 한 단에 2배까지
                chain.append("atempo=2.0"); r /= 2.0
            chain.append(f"atempo={r:.4f}")
            subprocess.run([FFMPEG, "-y", "-loglevel", "error", "-i", raw, "-filter:a", ",".join(chain), req["out"]], check=True)
            os.unlink(raw)
        else:
            sf.write(req["out"], wav, tts.sample_rate)
        print(json.dumps({"ok": True, "out": req["out"], "ms": int((time.time() - t0) * 1000), "tries": tries, "speech_ms": speech_ms, "even": round(even, 3), "removed": removed}, ensure_ascii=False), flush=True)
    except Exception as e:  # 한 요청이 실패해도 서버는 계속 돈다
        print(json.dumps({"ok": False, "error": str(e)[:300]}), flush=True)
