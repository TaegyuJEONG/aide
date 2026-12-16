// 누른 뒤 뗌 신호가 안 오는 것과 헬퍼의 마이크가 멈춘 것을 지켜본다 (2026-12-07).
//
// 한 번은 누른 말하기 키에서 헬퍼의 마이크 켜기가 macOS 안에서 끝나지 않았다. 헬퍼는 "up"을 못 보냈고, 에이드는 사용자가
// 아직 말하는 중으로 알고 대답도 끝난 일 보고도 10분 넘게 미뤘다. 받아쓴 글이 안 올 때 푸는 시간 제한(180초)은 "up"을 받은
// 뒤에야 시작돼서 한 번도 걸리지 않았다.
//
// - down 뒤 lostMs 동안 up도 cancel도 없으면 onLost: 듣기를 끝낸다. 헬퍼는 누른 지 600초에 스스로 떼고(autoStop), 마이크 일은
//   15초에 놓는다(MicLine). 그 둘을 더한 615초가 지나도 조용하면 헬퍼가 대답을 못 하는 것이다.
// - 헬퍼가 mic_stuck을 보내면(걸린 줄을 버렸다) 조용해질 때 onRestart: 헬퍼를 새로 띄운다. 걸린 스레드는 헬퍼 안에서 못 끝낸다.
//   그 말은 이미 Claude Code가 들은 것으로 보내졌으니, 대답이 끝난 뒤에 띄운다. mic_back이 먼저 오면(뒤늦게 끝났다) 그만둔다.

export const PRESS_LOST_MS = 615_000;

export class PressWatch {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stuck: string | null = null; // 멈춘 마이크 일의 이름 (헬퍼를 새로 띄울 일이 있다)
  constructor(private d: {
    lostMs?: number;
    /** 뗌 신호가 끝내 안 왔다: 듣기 상태를 풀고 헬퍼를 새로 띄운다 */
    onLost: () => void;
    /** 마이크가 멈춘 헬퍼를 새로 띄운다 (조용할 때 불린다) */
    onRestart: (what: string) => void;
    log?: (line: string) => void;
  }) {}

  /** 헬퍼가 떴다 (ready). 지난 헬퍼의 일은 잊는다 */
  ready() { this.clear(); this.stuck = null; }
  down() {
    this.clear();
    const ms = this.d.lostMs ?? PRESS_LOST_MS;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.stuck = null;
      this.d.log?.(`  (뗌 신호가 ${Math.round(ms / 1000)}초 동안 안 와서 듣기를 끝내고 상자를 새로 띄워요)`);
      this.d.onLost();
    }, ms);
    (this.timer as any).unref?.();
  }
  /** up, cancel, 헬퍼 종료 */
  done() { this.clear(); }
  micStuck(what?: string) {
    this.stuck = String(what ?? "") || "?";
    this.d.log?.(`  (헬퍼의 마이크가 멈췄어요: ${this.stuck}. 말은 Claude Code가 들은 것으로 보내고, 조용해지면 상자를 새로 띄워요)`);
  }
  micBack() {
    if (this.stuck === null) return;
    this.stuck = null;
    this.d.log?.("  (헬퍼의 마이크가 뒤늦게 돌아왔어요. 상자는 그대로 둬요)");
  }
  /** 자주 부른다. quiet: 사용자가 말하지 않고, 대답하는 중도 말하는 중도 아니다 */
  tick(quiet: boolean) {
    if (!quiet || this.stuck === null) return;
    const what = this.stuck;
    this.stuck = null;
    this.d.onRestart(what);
  }
  private clear() { if (this.timer) { clearTimeout(this.timer); this.timer = null; } }
}
