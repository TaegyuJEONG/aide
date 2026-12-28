// Watches for a release signal not arriving after a press, and for the helper's microphone being stuck (2026-12-07).
//
// Once, turning on the helper's microphone for a pressed talk key never finished inside macOS. The helper could not send "up", and Aide, thinking the user
// was still speaking, put off both answers and finished-task reports for more than 10 minutes. The time limit that releases when the dictated text does not arrive (180 seconds) only starts
// after "up" is received, so it never once triggered.
//
// - If there is neither up nor cancel for lostMs after down, onLost: ends listening. The helper releases by itself 600 seconds after the press (autoStop), and lets go of the microphone work
//   after 15 seconds (MicLine). If it is still silent after those two added together, 615 seconds, the helper is unable to answer.
// - If the helper sends mic_stuck (it discarded the stuck line), onRestart when things are quiet: starts a new helper. A stuck thread cannot be ended inside the helper.
//   By then the words have already been sent as heard by Claude Code, so it is started after the answer ends. If mic_back comes first (it finished late), this is called off.

export const PRESS_LOST_MS = 615_000;

export class PressWatch {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stuck: string | null = null; // Name of the stuck microphone work (there is a reason to start a new helper)
  constructor(private d: {
    lostMs?: number;
    /** The release signal never came: clears the listening state and starts a new helper */
    onLost: () => void;
    /** Starts a new helper in place of one whose microphone is stuck (called when things are quiet) */
    onRestart: (what: string) => void;
    log?: (line: string) => void;
  }) {}

  /** The helper is up (ready). Forgets the previous helper's business */
  ready() { this.clear(); this.stuck = null; }
  down() {
    this.clear();
    const ms = this.d.lostMs ?? PRESS_LOST_MS;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.stuck = null;
      this.d.log?.(`  (no release signal for ${Math.round(ms / 1000)} seconds, so ending listening and opening a new box)`);
      this.d.onLost();
    }, ms);
    (this.timer as any).unref?.();
  }
  /** up, cancel, helper exit */
  done() { this.clear(); }
  micStuck(what?: string) {
    this.stuck = String(what ?? "") || "?";
    this.d.log?.(`  (the helper's mic stopped: ${this.stuck}. Speech is sent as heard by Claude Code, and a new box opens once it goes quiet)`);
  }
  micBack() {
    if (this.stuck === null) return;
    this.stuck = null;
    this.d.log?.("  (the helper's mic came back late. Leaving the box as it is)");
  }
  /** Called often. quiet: the user is not speaking, and nothing is being answered or spoken */
  tick(quiet: boolean) {
    if (!quiet || this.stuck === null) return;
    const what = this.stuck;
    this.stuck = null;
    this.d.onRestart(what);
  }
  private clear() { if (this.timer) { clearTimeout(this.timer); this.timer = null; } }
}
