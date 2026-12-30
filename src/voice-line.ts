// The voice goes out on one line only (2026-12-09, reason: when speaking again after a long while, the voices overlap).
// The old src/voice.ts launched an afplay for each sentence, and played the next sentence once that sentence's length (speechMs) had passed since launching the previous afplay
// (afplay stays alive about 1 second after the sound ends, so waiting for it to exit left gaps). If the previous afplay started its sound late, the two sentences
// played at the same time for as long as it was late: the first player after a long rest did that. Now there is one rule, enforced by code:
//   - If the single player (tts/player.swift, queued on one player node) exists, sentences go only into it, in order. When the next sentence
//     starts is reported by the player after it has finished playing the previous one (no estimating of time).
//   - If there is no player (before build, dead), separately launched players (afplay, say) run one at a time: the next is launched only after the previous one ends.
//   - The two never mix: nothing is launched separately while the single player still has sentences left, and nothing goes into the player while a separately launched one is running.
// Test: scripts/test-voice-one.mts (with a fake player, counts that there are no "two sounding at once")
export type Got = { out: string; speechMs: number } | null;
export type LineItem = { id: number; text: string; wav: Promise<Got>; first: boolean; /** ms the box is ahead of a first sentence's sound, when not the usual */ lead?: number };
export interface Player { play(id: number, path: string): void; stop(): void }
export interface Solo { done: Promise<void>; kill(): void }
export interface LineOut {
  /** The single player: returned if it is ready */
  player(): Player | null;
  /** One separately launched player (afplay, or say if there is no sound file). done resolves when it ends */
  solo(item: LineItem, got: Got): Solo;
  /** One sentence's sound starts (the first sentence after LEAD): the captions follow */
  onStart(text: string, speechMs: number, startAt: number): void;
  drop(path: string): void;
  sleep(ms: number): Promise<void>;
  now(): number;
  log?(l: string): void;
}

export class VoiceLine {
  private queue: LineItem[] = [];
  private inPlayer = new Map<number, { item: LineItem; got: Got; announced: boolean }>();
  private pumping = false;
  private gen = 0;
  private solo: Solo | null = null;
  private idle: (() => void) | null = null;
  constructor(private o: LineOut, private lead = 450) {}

  speaking() { return this.pumping || this.queue.length > 0 || this.inPlayer.size > 0 || this.solo !== null; }

  push(item: LineItem) {
    this.queue.push(item);
    void this.pump();
  }

  whenIdle(cb: () => void) {
    if (!this.speaking()) return cb();
    this.idle = cb;
  }

  /** The player reports: this sentence's sound has started */
  started(id: number, at: number) {
    const x = this.inPlayer.get(id);
    if (!x || x.announced) return;
    x.announced = true;
    this.o.onStart(x.item.text, x.got?.speechMs ?? 0, at);
  }

  /** The player reports: finished playing this sentence (or could not play it) */
  ended(id: number) {
    const x = this.inPlayer.get(id);
    if (!x) return;
    this.inPlayer.delete(id);
    if (x.got) this.o.drop(x.got.out);
    this.settle();
  }

  /** The player died: the sound inside it stopped with it. The remaining sentences go to separately launched players */
  lost() {
    for (const id of [...this.inPlayer.keys()]) this.ended(id);
  }

  stop() {
    this.gen++;
    this.pumping = false;
    for (const q of this.queue.splice(0)) void q.wav.then((w) => w && this.o.drop(w.out)).catch(() => {});
    if (this.inPlayer.size) this.o.player()?.stop();
    for (const x of this.inPlayer.values()) if (x.got) this.o.drop(x.got.out);
    this.inPlayer.clear();
    this.solo?.kill();
    this.solo = null;
    this.idle = null;
  }

  private settle() {
    if (this.speaking()) return;
    const cb = this.idle;
    this.idle = null;
    cb?.();
  }

  private async pump() {
    if (this.pumping) return;
    this.pumping = true;
    const my = this.gen;
    try {
      while (this.queue.length) {
        const item = this.queue[0];
        const got = await item.wav;
        if (my !== this.gen) { if (got) this.o.drop(got.out); return; }
        this.queue.shift();
        const p = got ? this.o.player() : null;
        // The first sentence of an utterance: shown in the box first, then the sound is made after waiting LEAD (src/voice.ts LEAD)
        const lead = item.first && !this.inPlayer.size;
        if (lead) {
          const head = item.lead ?? this.lead;
          this.o.onStart(item.text, got?.speechMs ?? 0, this.o.now() + head);
          await this.o.sleep(head);
          if (my !== this.gen) { if (got) this.o.drop(got.out); return; }
        }
        if (p && got) {
          // The single player: append to the end of the queue. When the previous sentence ends, the player reports the start of this one
          this.inPlayer.set(item.id, { item, got, announced: lead });
          p.play(item.id, got.out);
          continue;
        }
        // Separately launched players: after all remaining sound in the single player has gone out, only one at a time
        while (this.inPlayer.size && my === this.gen) await this.o.sleep(50);
        if (my !== this.gen) { if (got) this.o.drop(got.out); return; }
        if (!lead) this.o.onStart(item.text, got?.speechMs ?? 0, this.o.now());
        const s = this.o.solo(item, got);
        this.solo = s;
        await s.done;
        if (this.solo === s) this.solo = null;
        if (got) this.o.drop(got.out);
        if (my !== this.gen) return;
      }
    } finally {
      if (my === this.gen) { this.pumping = false; this.settle(); }
    }
  }
}
