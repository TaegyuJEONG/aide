// Splitting a reply into sound chunks (used by say in src/coworker.ts; voice.ts synthesizes each chunk and plays them in order).
//
// 2026-12-08 (there was a long pause after the first words, then the following sentences came out rushed and fast):
// The first chunk is cut at the first comma and spoken first ("네," (yes,) becomes sound in 0.5 seconds). But the second chunk was the whole rest of the sentence (60–70 characters),
// which took over 2 seconds to synthesize, so after the short first chunk ended there was that much silent waiting (measured on 16 replies: 0.25–0.66 seconds in 3 of them; when the
// computer is busy with other work (synthesis 1.5x), 1.7 seconds). There is only one synthesizer, so chunks are made in turn: making two at once slowed both down (measured, no gain).
// So for each chunk, estimate "will synthesis finish before the previous chunk ends", and if it won't, cut that chunk shorter at a comma (or at an attached sentence end):
// first chunk → short second chunk → the rest. The estimate comes from measurements: when idle, synthesis ≈ 260ms + 30ms per character, multiplied by the factor it has actually taken recently (voice.ts synthLoad).

/** Cuts after a sentence end (. ! ? 。 …, Korean "요." and so on). A chunk that is too short is attached to the preceding sentence. */
export function splitSentences(text: string): string[] {
  const parts = text.split(/(?<=[.!?。？！…])\s+/).map((x) => x.trim()).filter(Boolean);
  const out: string[] = [];
  for (const p of parts) (out.length && (p.length < 14 || out[out.length - 1].length < 14) ? (out[out.length - 1] += " " + p) : out.push(p));
  return out.length ? out : [text];
}

/** The first sentence of an utterance is cut at the first comma and spoken first (2026-12-02): "추천해요," (I recommend it,) becomes sound in 0.6–0.9 seconds, but
 *  the whole first sentence joined by commas took 3.3–4.5 seconds. The user listened to the intonation with the comma kept and chose it. A comma inside a number (12,000) has no space after it, so it is not cut there. */
export function cutFirst(parts: string[]): string[] {
  if (!parts.length) return parts;
  const i = parts[0].search(/[,，]\s/);
  if (i < 1 || i > 60) return parts;
  const head = parts[0].slice(0, i + 1), rest = parts[0].slice(i + 1).trim();
  return rest ? [head, rest, ...parts.slice(1)] : parts;
}

const LEAD = 450; // voice.ts: the first chunk appears in the box first, and the sound comes this much later
const RAMP = 2; // Cut short only up to the second and third chunks
const MIN_PIECE = 6; // Don't cut shorter than this (the model mushes chunks that are too short, 2026-11-20)
/** Estimate of the time to make one chunk when idle (ms). The actual time is voice.ts synthLoad() times this (larger the busier it is) */
export const baseSynthMs = (s: string) => 260 + 30 * s.length;
/** Estimate of how long one chunk plays (ms): 5.8 syllables per second at 1x speed (tts/server.py EVEN_RATE), one syllable ≈ 1.4 characters, a 0.22 to 0.55 second pause at the end */
export const playMs = (s: string, speed: number) => (s.length / 1.4 / (5.8 * speed)) * 1000 + (/[,，]$/.test(s) ? 220 : 550);

/** places inside a chunk where it can be cut (number of characters up to that point): after a comma, after a sentence end that was joined on */
function cuts(s: string): number[] {
  const at: number[] = [];
  for (const m of s.matchAll(/[,，.!?。？！…](?=\s)/g)) {
    const n = m.index! + 1;
    if (n >= MIN_PIECE && s.length - n >= MIN_PIECE) at.push(n);
  }
  return at;
}
// A long sentence with no comma is cut at a connective ending (the space after "않고" (without doing), "하는데" (doing, but), "지만" (although)). tts/server.py makes that chunk
// with a comma added in place of a period, so the voice does not drop at the end and the intonation carries on (the same endings as CONNECTIVE). So that it is not cut
// at a noun ending in "고" (such as "광고", advertisement), this is used only when both sides are longer than 10 characters, and only when there is no comma to cut at.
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
 * One reply into sound chunks. first: this is the first reply of this utterance, so nothing is being spoken right now (only then is it cut early at the first comma,
 * and the front chunks are made short so there are no gaps between chunks). speed: the current playback speed. load: how many times longer synthesis has been taking lately compared with when idle (voice.ts synthLoad).
 */
export function planSpeech(text: string, first: boolean, speed: number, load = 1.5): string[] {
  const synthMs = (s: string) => baseSynthMs(s) * load;
  const parts = splitSentences(text);
  if (!first) return parts;
  const todo = cutFirst(parts);
  const out: string[] = [];
  let made = 0, end = 0; // when synthesis so far finishes, and when the previous chunk's sound ends (ms from when the reply arrived)
  while (todo.length) {
    let p = todo.shift()!;
    // Cutting goes only up to the second and third chunks: each chunk costs a fixed share in synthesis (0.26 seconds when idle, several times that when busy), so when the computer
    // was very busy, cutting the later part finely as well actually left more gaps between sentences (measured 2026-12-08: one reply became 11 chunks and silences over 1 second went from 6 → 16).
    // The later chunks build up time to be made in advance while the earlier chunks are being spoken.
    if (out.length >= 1 && out.length <= RAMP) {
      // Does synthesis of this chunk finish before the previous chunk ends? If not, take the longest front part, among the places it can be cut, that finishes in time; if there is none, the shortest front part
      const late = (s: string) => made + synthMs(s) > end;
      if (late(p)) {
        // the longest front part that finishes in time: comma places first, otherwise connective ending places. If no place finishes in time, the shortest front part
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
