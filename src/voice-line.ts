// 목소리는 한 줄로만 나간다 (2026-12-09, 이유: 한참 뒤 다시 말할 때 목소리가 겹친다).
// 예전 src/voice.ts는 문장마다 afplay를 띄우고, 다음 문장은 앞 afplay를 띄운 때부터 그 문장 길이(speechMs)가 지나면 틀었다
// (afplay는 소리가 끝난 뒤 1초쯤 더 살아 있어서 그 끝을 기다리면 사이가 벌어졌다). 앞 afplay가 소리를 늦게 시작하면 그 늦은 만큼
// 두 문장이 동시에 났다: 오래 쉰 뒤의 첫 재생기가 그랬다. 이제 규칙은 코드로 하나다:
//   - 하나뿐인 재생기(tts/player.swift, 플레이어 노드 하나에 줄 세움)가 있으면 문장은 거기에만 순서대로 넣는다. 다음 문장이
//     언제 시작할지는 재생기가 앞 문장을 다 튼 뒤에 알려 준다 (시간을 어림하지 않는다).
//   - 재생기가 없으면(빌드 전, 죽음) 따로 띄우는 재생기(afplay, say)는 한 번에 하나: 앞 것이 끝나야 다음 것을 띄운다.
//   - 둘이 섞이지 않는다: 하나뿐인 재생기에 남은 문장이 있는 동안 따로 띄우지 않고, 따로 띄운 것이 도는 동안 재생기에 넣지 않는다.
// 시험: scripts/test-voice-one.mts (가짜 재생기로 "동시에 소리 나는 둘"이 없음을 센다)
export type Got = { out: string; speechMs: number } | null;
export type LineItem = { id: number; text: string; wav: Promise<Got>; first: boolean };
export interface Player { play(id: number, path: string): void; stop(): void }
export interface Solo { done: Promise<void>; kill(): void }
export interface LineOut {
  /** 하나뿐인 재생기: 준비됐으면 돌려준다 */
  player(): Player | null;
  /** 따로 띄우는 재생기 하나 (afplay, 소리 파일이 없으면 say). 끝나면 done이 풀린다 */
  solo(item: LineItem, got: Got): Solo;
  /** 문장 하나의 소리가 시작한다 (첫 문장은 LEAD 먼저): 자막이 따라간다 */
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

  /** 재생기가 알린다: 이 문장의 소리가 시작했다 */
  started(id: number, at: number) {
    const x = this.inPlayer.get(id);
    if (!x || x.announced) return;
    x.announced = true;
    this.o.onStart(x.item.text, x.got?.speechMs ?? 0, at);
  }

  /** 재생기가 알린다: 이 문장을 다 틀었다 (또는 틀지 못했다) */
  ended(id: number) {
    const x = this.inPlayer.get(id);
    if (!x) return;
    this.inPlayer.delete(id);
    if (x.got) this.o.drop(x.got.out);
    this.settle();
  }

  /** 재생기가 죽었다: 그 안의 소리도 함께 멎었다. 남은 문장은 따로 띄우는 재생기로 */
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
        // 말의 첫 문장: 상자에 먼저 보이고 LEAD만큼 기다린 뒤 소리를 낸다 (src/voice.ts LEAD)
        const lead = item.first && !this.inPlayer.size;
        if (lead) {
          this.o.onStart(item.text, got?.speechMs ?? 0, this.o.now() + this.lead);
          await this.o.sleep(this.lead);
          if (my !== this.gen) { if (got) this.o.drop(got.out); return; }
        }
        if (p && got) {
          // 하나뿐인 재생기: 줄 끝에 붙인다. 앞 문장이 끝나면 재생기가 이 문장의 시작을 알린다
          this.inPlayer.set(item.id, { item, got, announced: lead });
          p.play(item.id, got.out);
          continue;
        }
        // 따로 띄우는 재생기: 하나뿐인 재생기에 남은 소리가 다 나간 뒤에, 한 번에 하나만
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
