// When the Claude login has ended (2026-12-10). Aide's main, roles, and dictation run on the login of the terminal claude. When that login
// ends, everything said fails within 1 second, and that morning Aide only repeated "I couldn't handle that just now" while the reason was only in the log.
// Now the code recognizes it (no model) and asks whether to log in. On "yes" it opens the login screen, and once the login is confirmed it reopens main and dictation.
//   Test: scripts/test-login.mts (in an empty folder)
export const LOGIN_BY = "aide:login";
/** Is main's failure text due to the login */
export const LOGIN_RX = /Failed to authenticate|login reached its time limit|Not logged in|Please run \/login|claude auth login|authentication_error|OAuth token has expired/i;
const REOPEN_GAP_MS = 60_000;

export type LoginDeps = {
  /** `claude auth status`: true logged in, false not, null unknown */
  status: () => Promise<boolean | null>;
  /** Launches `claude auth login` (the login screen opens in the browser). done: that command has finished */
  open: () => { done: Promise<void>; stop: () => void };
  /** Puts the question on the floor and says it (src/floor.ts, kind login) */
  ask: (q: string) => void;
  speak: (t: string) => void;
  /** Ends main's process: the next utterance reopens it with the new login. Also restarts dictation */
  reopen: () => Promise<void>;
  chip?: (t: string) => { done: (t?: string) => void; fail: (t?: string) => void };
  ko?: () => boolean;
  log?: (l: string) => void;
  now?: () => number;
};

export class Login {
  private cmd: { stop: () => void } | null = null;
  private reopenedAt = 0;
  constructor(private d: LoginDeps) {}
  private L(ko: string, en: string) { return this.d.ko?.() === false ? en : ko; }
  get opening() { return !!this.cmd; }

  /** Main's utterance failed. true: it was spoken about here (main does not say "I couldn't handle that") */
  async failed(why: string): Promise<boolean> {
    if (!LOGIN_RX.test(why)) return false;
    const ok = await this.d.status();
    this.d.log?.(`  (login check: ${ok === null ? "unknown" : ok ? "logged in" : "ended"})`);
    if (ok === null) return false;
    if (ok) {
      // The login is alive but main's process is holding an ended login (logged in again elsewhere): reopen only once
      const now = this.d.now?.() ?? Date.now();
      if (now - this.reopenedAt < REOPEN_GAP_MS) return false;
      this.reopenedAt = now;
      await this.d.reopen();
      this.d.speak(this.L("Claude에 다시 연결했어요. 한 번만 다시 말해 주세요.", "Reconnected to Claude. Please say that once more."));
      return true;
    }
    if (this.cmd) { this.d.speak(this.L("아직 로그인 중이에요. 브라우저에서 허용해 주세요.", "Still logging in. Please allow it in the browser.")); return true; }
    this.d.ask(this.L("Claude 로그인이 끝나서 방금 말을 처리하지 못했어요. 지금 다시 로그인할까요?", "Your Claude login has ended, so I couldn't handle that. Log in again now?"));
    return true;
  }

  /** Once at startup: if it has already ended, ask right away */
  async boot() {
    if ((await this.d.status()) !== false) return;
    this.d.log?.("  (the Claude login had already ended at startup)");
    this.d.ask(this.L("Claude 로그인이 끝나 있어요. 지금 다시 로그인할까요?", "Your Claude login has ended. Log in again now?"));
  }

  /** The answer to the question (yes · no). The returned text is for the record */
  answer(yes: boolean): string {
    if (!yes) { this.d.speak(this.L("알겠어요. 로그인하기 전에는 제가 일을 못 해요.", "Okay. I can't work until you log in.")); return this.L("로그인하지 않기로 했어.", "Not logging in."); }
    this.open();
    return this.L("Claude 로그인 화면을 열었어.", "Opened the Claude login page.");
  }

  private open() {
    this.cmd?.stop();
    const chip = this.d.chip?.(this.L("Claude 로그인 기다리는 중", "Waiting for the Claude login"));
    const c = this.d.open();
    this.cmd = c;
    this.d.speak(this.L("브라우저에 로그인 화면을 열었어요. 거기서 허용해 주세요.", "I opened the login page in your browser. Please allow it there."));
    void c.done.then(async () => {
      if (this.cmd !== c) { chip?.fail(); return; }
      this.cmd = null;
      const ok = await this.d.status();
      this.d.log?.(`  (login command finished: ${ok ? "logged in" : "not logged in"})`);
      if (!ok) { chip?.fail(this.L("로그인이 안 됐어요", "Login did not finish")); this.d.ask(this.L("로그인이 안 됐어요. 다시 해 볼까요?", "The login didn't finish. Try again?")); return; }
      this.reopenedAt = this.d.now?.() ?? Date.now();
      await this.d.reopen();
      chip?.done(this.L("로그인됐어요", "Logged in"));
      this.d.speak(this.L("로그인됐어요. 다시 말씀해 주세요.", "Logged in. Please say it again."));
    });
  }

  stop() { this.cmd?.stop(); this.cmd = null; }
}
