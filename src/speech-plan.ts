// 대답을 소리 조각으로 나누기 (src/coworker.ts의 say가 쓴다; 조각마다 voice.ts가 합성해서 차례로 튼다).
//
// 2026-12-08 (첫마디 뒤에 한참 쉬고 뒤 문장은 몰아서 빠르게 나왔다):
// 첫 조각은 첫 쉼표에서 끊어 먼저 말한다("네,"는 0.5초 만에 소리가 된다). 그런데 두 번째 조각이 문장 나머지 전체(60~70자)라
// 합성에 2초 넘게 걸려, 짧은 첫 조각이 끝난 뒤 그만큼 소리 없이 기다렸다 (대답 16개 실측: 3개에서 0.25~0.66초, 다른 일로
// 컴퓨터가 바쁘면(합성 1.5배) 1.7초). 합성기는 하나라 조각을 차례로 만든다: 둘을 동시에 만들면 둘 다 늦어졌다 (실측, 이득 없음).
// 그래서 조각마다 "앞 조각이 끝나기 전에 합성이 끝나는가"를 어림해 보고, 못 끝나면 그 조각을 쉼표(또는 붙어 있던 문장 끝)에서
// 더 짧게 끊는다: 첫 조각 → 짧은 둘째 조각 → 나머지. 어림은 실측에서: 한가할 때 합성 ≈ 260ms + 글자당 30ms, 거기에 최근 실제로 걸린 배수(voice.ts synthLoad)를 곱한다.

/** 문장 끝(. ! ? 。 …, 한국어 "요." 등) 뒤에서 자른다. 너무 짧은 조각은 앞 문장에 붙인다. */
export function splitSentences(text: string): string[] {
  const parts = text.split(/(?<=[.!?。？！…])\s+/).map((x) => x.trim()).filter(Boolean);
  const out: string[] = [];
  for (const p of parts) (out.length && (p.length < 14 || out[out.length - 1].length < 14) ? (out[out.length - 1] += " " + p) : out.push(p));
  return out.length ? out : [text];
}

/** 말의 첫 문장은 첫 쉼표에서 끊어 먼저 말한다 (2026-12-02): "추천해요,"는 0.6~0.9초 만에 소리가 되지만,
 *  쉼표로 이어진 첫 문장 전체는 3.3~4.5초 걸렸다. 사용자가 쉼표를 남긴 억양을 들어 보고 골랐다. 숫자 속 쉼표(12,000)는 뒤에 띄어쓰기가 없어 끊지 않는다. */
export function cutFirst(parts: string[]): string[] {
  if (!parts.length) return parts;
  const i = parts[0].search(/[,，]\s/);
  if (i < 1 || i > 60) return parts;
  const head = parts[0].slice(0, i + 1), rest = parts[0].slice(i + 1).trim();
  return rest ? [head, rest, ...parts.slice(1)] : parts;
}

const LEAD = 450; // voice.ts: 첫 조각은 상자에 먼저 보이고 이만큼 뒤에 소리가 난다
const RAMP = 2; // 둘째·셋째 조각까지만 짧게 끊는다
const MIN_PIECE = 6; // 이보다 짧게는 끊지 않는다 (너무 짧은 조각은 모델이 뭉갠다, 2026-11-20)
/** 한가할 때 조각 하나를 만드는 데 걸리는 시간 어림 (ms). 실제로는 voice.ts synthLoad()배 (바쁠수록 크다) */
export const baseSynthMs = (s: string) => 260 + 30 * s.length;
/** 조각 하나가 재생되는 시간 어림 (ms): 1배속에 초당 5.8음절(tts/server.py EVEN_RATE), 한 음절 ≈ 1.4글자, 끝의 쉼 0.22~0.55초 */
export const playMs = (s: string, speed: number) => (s.length / 1.4 / (5.8 * speed)) * 1000 + (/[,，]$/.test(s) ? 220 : 550);

/** 조각 안에서 끊을 수 있는 자리 (그 앞까지의 글자 수): 쉼표 뒤, 붙어 있던 문장 끝 뒤 */
function cuts(s: string): number[] {
  const at: number[] = [];
  for (const m of s.matchAll(/[,，.!?。？！…](?=\s)/g)) {
    const n = m.index! + 1;
    if (n >= MIN_PIECE && s.length - n >= MIN_PIECE) at.push(n);
  }
  return at;
}
// 쉼표가 없는 긴 문장은 이어 주는 말끝("않고", "하는데", "지만" 뒤 띄어쓰기)에서 끊는다. 그 조각은 tts/server.py가 마침표 대신
// 쉼표를 붙여 만들어 내려 읽지 않고 이어지는 억양이 된다 (CONNECTIVE와 같은 말끝). 이름씨가 "고"로 끝나는 말("광고")에서
// 끊기지 않게 양쪽이 10글자 넘을 때만, 쉼표 자리가 없을 때만 쓴다.
export const CONNECTIVE = /(?:[가-힣]고|[가-힣]며|[가-힣]면|는데|은데|던데|지만|니까|어서|아서|해서|도록|려고)$/;
function softCuts(s: string): number[] {
  const at: number[] = [];
  for (const m of s.matchAll(/\s/g)) {
    const n = m.index!;
    if (n >= 10 && s.length - n >= 10 && CONNECTIVE.test(s.slice(0, n))) at.push(n);
  }
  return at;
}

/**
 * 대답 한 번을 소리 조각으로. first: 이번 말의 첫 대답이라 지금 아무것도 말하고 있지 않다 (그때만 첫 쉼표에서 먼저 끊고,
 * 조각 사이가 비지 않게 앞쪽 조각을 짧게 만든다). speed: 지금 배속. load: 합성이 요즘 한가할 때의 몇 배 걸리는지 (voice.ts synthLoad).
 */
export function planSpeech(text: string, first: boolean, speed: number, load = 1.5): string[] {
  const synthMs = (s: string) => baseSynthMs(s) * load;
  const parts = splitSentences(text);
  if (!first) return parts;
  const todo = cutFirst(parts);
  const out: string[] = [];
  let made = 0, end = 0; // 지금까지 합성이 끝나는 때, 앞 조각의 소리가 끝나는 때 (대답이 온 때부터 ms)
  while (todo.length) {
    let p = todo.shift()!;
    // 끊는 것은 둘째·셋째 조각까지만: 조각마다 합성에 정해진 몫(한가할 때 0.26초, 바쁠 때 그 몇 배)이 들어, 컴퓨터가 많이 바쁠 때
    // 뒤쪽까지 잘게 끊었더니 오히려 문장 사이가 더 비었다 (2026-12-08 실측: 한 대답이 11조각이 되고 1초 넘는 무음이 6 → 16곳).
    // 뒤쪽 조각은 앞 조각들이 말하는 동안 미리 만들어 둘 시간이 쌓인다.
    if (out.length >= 1 && out.length <= RAMP) {
      // 이 조각의 합성이 앞 조각이 끝나기 전에 끝나는가. 아니면 끊을 수 있는 자리 중 제때 끝나는 가장 긴 앞부분, 없으면 가장 짧은 앞부분
      const late = (s: string) => made + synthMs(s) > end;
      if (late(p)) {
        // 제때 끝나는 가장 긴 앞부분: 쉼표 자리 먼저, 없으면 말끝 자리. 제때 끝나는 자리가 없으면 가장 짧은 앞부분
        const hard = cuts(p), soft = softCuts(p), fits = (at: number[]) => at.filter((n) => !late(p.slice(0, n))).pop();
        const n = fits(hard) ?? fits(soft) ?? Math.min(hard[0] ?? Infinity, soft[0] ?? Infinity);
        if (Number.isFinite(n)) { todo.unshift(p.slice(n).trim()); p = p.slice(0, n); }
      }
    }
    made += synthMs(p);
    const start = out.length ? Math.max(made, end) : made + LEAD;
    end = start + playMs(p, speed);
    out.push(p);
  }
  return out;
}
