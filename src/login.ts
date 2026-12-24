// Claude 로그인이 끝났을 때 (2026-12-10). 에이드의 메인 · 역할 · 받아쓰기는 터미널 claude의 로그인으로 돈다. 그 로그인이
// 끝나면 모든 말이 1초 안에 실패하는데, 그날 아침 에이드는 "지금 처리하지 못했어요"만 되풀이했고 이유는 로그에만 있었다.
// 이제 코드가 알아보고 (모델 없음) 로그인할지 묻는다. "네"면 로그인 화면을 열고, 로그인이 확인되면 메인과 받아쓰기를 다시 연다.
//   시험: scripts/test-login.mts (빈 폴더에서)
export const LOGIN_BY = "aide:login";
/** 메인의 실패 글이 로그인 때문인가 */
export const LOGIN_RX = /Failed to authenticate|login reached its time limit|Not logged in|Please run \/login|claude auth login|authentication_error|OAuth token has expired/i;
const REOPEN_GAP_MS = 60_000;

export type LoginDeps = {
  /** `claude auth status`: true 로그인됨, false 아님, null 알 수 없음 */
  status: () => Promise<boolean | null>;
  /** `claude auth login`을 띄운다 (브라우저에 로그인 화면이 열린다). done: 그 명령이 끝남 */
  open: () => { done: Promise<void>; stop: () => void };
  /** 물음을 자리에 올리고 말한다 (src/floor.ts, 종류 login) */
  ask: (q: string) => void;
  speak: (t: string) => void;
  /** 메인의 프로세스를 끝낸다: 다음 말이 새 로그인으로 다시 연다. 받아쓰기도 다시 띄운다 */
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

  /** 메인의 말이 실패했다. true: 여기서 말했다 (메인은 "처리하지 못했어요"를 하지 않는다) */
  async failed(why: string): Promise<boolean> {
    if (!LOGIN_RX.test(why)) return false;
    const ok = await this.d.status();
    this.d.log?.(`  (로그인 확인: ${ok === null ? "알 수 없음" : ok ? "로그인됨" : "끝남"})`);
    if (ok === null) return false;
    if (ok) {
      // 로그인은 살아 있는데 메인의 프로세스가 끝난 로그인을 쥐고 있다 (다른 데서 다시 로그인함): 한 번만 다시 연다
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

  /** 켜질 때 한 번: 이미 끝나 있으면 바로 묻는다 */
  async boot() {
    if ((await this.d.status()) !== false) return;
    this.d.log?.("  (켜질 때 Claude 로그인이 끝나 있음)");
    this.d.ask(this.L("Claude 로그인이 끝나 있어요. 지금 다시 로그인할까요?", "Your Claude login has ended. Log in again now?"));
  }

  /** 물음의 답 (네 · 아니요). 돌려주는 글은 기록용 */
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
      this.d.log?.(`  (로그인 명령이 끝남: ${ok ? "로그인됨" : "안 됨"})`);
      if (!ok) { chip?.fail(this.L("로그인이 안 됐어요", "Login did not finish")); this.d.ask(this.L("로그인이 안 됐어요. 다시 해 볼까요?", "The login didn't finish. Try again?")); return; }
      this.reopenedAt = this.d.now?.() ?? Date.now();
      await this.d.reopen();
      chip?.done(this.L("로그인됐어요", "Logged in"));
      this.d.speak(this.L("로그인됐어요. 다시 말씀해 주세요.", "Logged in. Please say it again."));
    });
  }

  stop() { this.cmd?.stop(); this.cmd = null; }
}
