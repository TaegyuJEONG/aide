// Aide's ears = Claude Code's own dictation (2026-11-26; the user asked for this).
//   Dictation (/voice) only exists in Claude Code's interactive terminal UI, not in the stream-json session the work runs in.
//   So one more Claude Code is kept open in a terminal nobody sees (a pty made by Aide.app, which owns the microphone
//   permission). It is only a microphone: no tools, and every prompt is blocked by a hook before a model sees it.
//     down   → Space        (tap mode: recording starts when the input box is empty)
//     up     → Space        (recording ends; 3+ words submit themselves, fewer need Enter)
//     the UserPromptSubmit hook posts the text to /api/dictated and blocks the prompt
//     the blocked text comes back into the input box → Esc Esc clears it for the next time
//   State comes from Claude Code's debug log ("[voice] toggle: starting recording" …), never from reading the screen.
//   Nothing here is promised by Claude Code: when any step fails, up() answers null and the caller keeps what it had
//   (Whisper, then macOS). Measured in the session scratchpad before this was written: text 0.25 s after the second tap,
//   first connect 5.5 s (the audio is kept meanwhile), later connects 0.7 s.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { closeSync, constants, createReadStream, createWriteStream, existsSync, mkdirSync, mkdtempSync, openSync, readSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { Writable } from "node:stream";
import { MiniScreen } from "./screen.js";

const AIDE_APP = join(homedir(), "Applications/Aide.app");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const CC_COLS = 80, CC_ROWS = 24; // the size Claude Code draws for in the hidden terminal (see term below)
const LOG_MAX = 40 * 1024 * 1024; // the debug log grows ~7 KB per second of recording: start over when it is this big
// (Claude Code 2.1.337 already starts the file over at 10 MB itself, see readLog; this stays for versions that do not)

type Utter = { id: number; acked: boolean; discard: boolean; stopped: boolean; parts: string[]; resuming?: boolean; hold?: boolean; onReady?: () => void; done?: (t: string | null) => void; timer?: NodeJS.Timeout; enter?: NodeJS.Timeout; noCaptionLogged?: boolean };

export class CcVoice {
  private p: ChildProcess | null = null;
  private input: Writable | null = null;
  private ready = false;      // the prompt is up (Claude Code's log says so)
  private recording = false;  // Claude Code says it is recording
  private streamReady = false; // this recording's stream to the transcription server is connected
  private dirty = false;      // the input box holds text
  private dirtyAt = 0;        // when it last got text (the blocked prompt comes back a moment after the hook's post)
  private lastTap = 0;        // when Space was last sent
  private logAt = 0;          // when Claude Code last wrote to its debug log (it writes nothing while its event loop is stalled)
  private clearing: Promise<void> = Promise.resolve();
  private now: Utter | null = null;
  private seq = 0;
  private screen = "";
  // the hidden terminal as drawn: its input box holds the words being heard. The pty that /usr/bin/script makes has no
  // size (0×0) and Claude Code then draws for 80×24, ignoring COLUMNS/LINES (measured 2026-12-09, 2.1.341). A 110×80
  // screen kept the rows a shrinking frame left behind, and the stale box under the live one was read: no caption.
  private term = new MiniScreen(CC_COLS, CC_ROWS);
  private partial = "";                     // the last words passed to onPartial
  private logPos = 0;
  private logIno = 0;          // which file logPos is in (Claude Code renames a full one to debug.log.1)
  private logRest = "";
  private poll: NodeJS.Timeout | null = null;
  private closed = false;
  private starts: number[] = [];
  private readonly dir: string;
  private readonly debugLog: string;

  constructor(private o: { aideHome: string; port: number; language: string; log?: (l: string) => void; onPartial?: (text: string) => void }) {
    this.dir = join(o.aideHome, "work", "voice");
    this.debugLog = join(this.dir, "debug.log");
  }

  get isReady() { return this.ready; }

  /** Open the hidden Claude Code. Called once; it reopens itself when it ends. */
  start() {
    if (this.p || this.closed) return;
    if (!existsSync(AIDE_APP)) { this.o.log?.("Claude Code dictation: not used because Aide.app is missing."); return; }
    this.starts = this.starts.filter((t) => Date.now() - t < 120_000).concat(Date.now());
    if (this.starts.length > 4) { this.o.log?.("Claude Code dictation: it keeps shutting down, so it will not be launched again (transcribing with Whisper)."); return; }
    mkdirSync(this.dir, { recursive: true });
    // what was said is the work session's business, not this one's: drop what Claude Code kept of the last run
    try { rmSync(join(homedir(), ".claude", "projects", this.dir.replace(/[^A-Za-z0-9]/g, "-")), { recursive: true, force: true }); } catch {}
    try { writeFileSync(this.debugLog, ""); } catch {}
    this.logPos = 0; this.logIno = 0; this.logRest = ""; this.screen = ""; this.term = new MiniScreen(CC_COLS, CC_ROWS); this.partial = ""; this.ready = false; this.recording = false; this.dirty = false;
    const block = JSON.stringify({ decision: "block", reason: "aide", hookSpecificOutput: { hookEventName: "UserPromptSubmit", suppressOriginalPrompt: true } });
    // the block does not depend on Aide answering: curl may fail, the prompt is still stopped
    const hook = `curl -s -m 3 -X POST -H 'Content-Type: application/json' --data-binary @- http://127.0.0.1:${this.o.port}/api/dictated >/dev/null 2>&1; echo '${block}'`;
    const settings = join(this.dir, "settings.json");
    writeFileSync(settings, JSON.stringify({ voice: { enabled: true, mode: "tap" }, language: this.o.language, hooks: { UserPromptSubmit: [{ hooks: [{ type: "command", command: hook }] }] } }));
    const args = ["--model", "haiku", "--settings", settings, "--setting-sources", "", "--strict-mcp-config", "--tools", "", "--debug-file", this.debugLog];
    const fifo = mkdtempSync(join(tmpdir(), "aide-voice-"));
    const inF = join(fifo, "in"), outF = join(fifo, "out"), errF = join(fifo, "err.log");
    spawnSync("mkfifo", [inF, outF]);
    const env: Record<string, string> = { PATH: process.env.PATH ?? "/usr/bin:/bin", LANG: process.env.LANG ?? "en_US.UTF-8", TERM: "xterm-256color", COLUMNS: String(CC_COLS), LINES: String(CC_ROWS) };
    const p = spawn("open", ["-n", "-W", ...Object.entries(env).flatMap(([k, v]) => ["--env", `${k}=${v}`]), AIDE_APP, "--stdin", inF, "--stdout", outF, "--stderr", errF, "--args", "--claude-pty", this.dir, ...args], { stdio: "ignore" });
    const input = createWriteStream(inF), output = createReadStream(outF);
    input.on("error", () => {}); output.on("error", () => {});
    output.on("data", (d) => this.onScreen(String(d)));
    this.p = p; this.input = input;
    p.on("exit", () => {
      for (const f of [inF, outF]) try { closeSync(openSync(f, constants.O_RDWR | constants.O_NONBLOCK)); } catch {}
      setTimeout(() => { input.destroy(); output.destroy(); rmSync(fifo, { recursive: true, force: true }); }, 500);
      if (this.p !== p) return;
      this.p = null; this.input = null; this.ready = false; this.recording = false;
      this.finish(null);
      if (!this.closed) { this.o.log?.("Claude Code dictation shut down, launching it again."); setTimeout(() => this.start(), 1500); }
    });
    if (!this.poll) this.poll = setInterval(() => this.readLog(), 60);
    setTimeout(() => { if (this.p === p && !this.ready) this.o.log?.("Claude Code dictation: still not ready after 20 seconds (transcribing with Whisper)."); }, 20_000).unref?.();
  }

  /** The login changed (src/login.ts): open it again so it listens with the new login. */
  restart() { if (this.closed) return; if (this.p) this.kill(); else { this.starts = []; this.start(); } }

  /** Close it for good (Aide is ending). */
  stop() {
    this.closed = true;
    if (this.poll) clearInterval(this.poll);
    this.kill();
  }

  private write(s: string) { try { this.input?.write(s); } catch {} }
  private soil() { this.dirty = true; this.dirtyAt = Date.now(); }
  private tap() { this.lastTap = Date.now(); this.write(" "); }
  /** End the hidden Claude Code (killing our `open` would leave it running): the Aide instance that holds it passes the signal on. */
  private kill() { spawnSync("pkill", ["-f", `Aide.app/Contents/MacOS/Aide --claude-pty ${this.dir} `]); } // this one only: a test run must not end the live one

  /** What the hidden terminal draws. Read for one thing only: the trust question of a new folder. */
  private onScreen(d: string) {
    this.term.write(d);
    this.showPartial();
    this.screen = (this.screen + d.replace(/\x1b\[\d*[GC]/g, " ").replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, "")).slice(-4000);
    if (/trust this folder/.test(this.screen)) { // the folder is Aide's own and empty; the cursor starts on "No, exit"
      this.screen = "";
      // not at once: keys sent while the question is still being drawn are lost, and Enter alone means "No, exit"
      setTimeout(() => this.write("\x1b[B"), 700); setTimeout(() => this.write("\r"), 1300);
      return;
    }
  }

  /** The words Claude Code has heard so far, as it draws them in its input box while recording (2026-12-05, the user:
   *  Claude Code shows each word as it comes and never takes it back; the box showed macOS's guesses, which rewrite
   *  themselves, then a last-sentence fragment on release). They only grow, about every 0.3–0.8 s. Measured: the box
   *  matches the log's onTranscript within 20 ms, and stays clean over 90 s of speech (383 characters, 15 rows). */
  private showPartial() {
    const u = this.now;
    // Not after the key is released: Claude Code then redraws the box word by word at fixed columns, and that frame
    // reads with stray spaces ("일어 나 서", "getting up" split apart, measured 2026-12-05). The last partial stays until the hook's text replaces it.
    if (!u || u.discard || !u.acked || u.stopped || !this.o.onPartial) return;
    const box = this.term.inputBox();
    if (!box || /^Try "/.test(box)) return; // empty, or the placeholder of an empty box
    if (/⏵⏵|esc again to clear|shift\+tab/.test(box)) return; // the footer, while the screen is between layouts
    if (box === u.parts[u.parts.length - 1]) return; // a resume: the blocked prompt came back into the box for a moment
    const text = [...u.parts, box].map((t) => t.trim()).filter(Boolean).join(" ");
    if (text === this.partial) return;
    this.partial = text;
    try { this.o.onPartial(text); } catch {}
  }

  /** Claude Code's own account of what dictation is doing. */
  private readLog() {
    let size = 0, ino = 0;
    try { const st = statSync(this.debugLog); size = st.size; ino = st.ino; } catch { return; }
    // Claude Code starts its debug file over at 10 MB: debug.log becomes debug.log.1 and a new debug.log begins
    // (once, about 25 minutes of speech). Reading on at the old place saw nothing again: the end of that
    // recording was never read, so Aide thought the microphone was still on, kept tapping Space into the box, and
    // every later utterance had no caption and no text (the macOS fallback took over).
    if (this.logIno && ino !== this.logIno) {
      const old = this.debugLog + ".1";
      try { // what was written to the old file after the last read
        const st = statSync(old);
        if (st.ino === this.logIno && st.size > this.logPos) {
          const tail = Buffer.alloc(Math.min(st.size - this.logPos, 4 * 1024 * 1024));
          const fd = openSync(old, "r"); readSync(fd, tail, 0, tail.length, this.logPos); closeSync(fd);
          this.logRest += tail.toString("utf8");
        }
      } catch {}
      this.logRest += "\n";
      this.logPos = 0;
      this.o.log?.("Claude Code dictation: the log file was started over, so reading it from the beginning.");
    } else if (size < this.logPos) { this.logPos = 0; this.logRest = ""; } // emptied in place
    this.logIno = ino;
    if (size <= this.logPos && !this.logRest.includes("\n")) return this.guard();
    this.logAt = Date.now();
    const buf = Buffer.alloc(Math.min(size - this.logPos, 4 * 1024 * 1024));
    try { const fd = openSync(this.debugLog, "r"); readSync(fd, buf, 0, buf.length, this.logPos); closeSync(fd); } catch { return; }
    this.logPos += buf.length;
    const lines = (this.logRest + buf.toString("utf8")).split("\n");
    this.logRest = lines.pop() ?? "";
    for (const l of lines) {
      // the prompt is up (the footer's "space to speak" can be hidden behind other notices, so the screen is not asked)
      if (!this.ready && l.includes("[REPL:mount] REPL mounted")) { this.ready = true; this.o.log?.("Dictation: Claude Code (hidden terminal, tap mode)"); continue; }
      const i = l.indexOf("[voice] "); if (i < 0) continue;
      const m = l.slice(i + 8);
      // Claude Code has heard words but the box gave the caption nothing: say once what the hidden screen showed
      // (2026-12-05: the user saw only "listening" for a whole utterance; this was not reproduced, so the next time is recorded)
      const tc = /^onTranscript: isFinal=false \((\d+) chars\)/.exec(m);
      if (tc && Number(tc[1]) >= 12) {
        const u = this.now;
        if (u && !u.discard && !u.stopped && !this.partial && !u.noCaptionLogged) {
          u.noCaptionLogged = true;
          setTimeout(() => {
            if (this.now !== u || this.partial || u.stopped) return;
            const rows = this.term.lines().filter((r) => r.trim()).slice(-8).map((r) => r.slice(0, 100));
            this.o.log?.(`  (No transcript: Claude Code heard ${tc[1]} characters but they could not be read from the input box · acked=${u.acked} · box="${this.term.inputBox().slice(0, 60)}" · end of screen:\n    ${rows.join("\n    ")})`);
          }, 1500);
        }
      }
      if (m.startsWith("onReady")) { // connected: what was kept meanwhile has been sent
        this.streamReady = true;
        const u = this.now;
        if (u?.hold) setTimeout(() => { if (this.now === u && u.hold) u.onReady?.(); }, 150);
        continue;
      }
      if (m.startsWith("toggle: starting recording")) {
        this.recording = true;
        this.streamReady = false;
        if (this.now && !this.now.stopped) this.now.acked = true;
        else if (!this.now) { // nobody is waiting for this recording (a start that landed late): never leave the microphone on
          const u: Utter = { id: ++this.seq, acked: true, discard: true, stopped: true, parts: [] };
          this.now = u;
          this.tap();
          u.timer = setTimeout(() => { if (this.now === u) this.finish(null); }, 3000);
        } else this.now.acked = true;
      }
      else if (m.startsWith("Recording stopped") || m.startsWith("finishRecording")) this.recording = false;
      else if (m.startsWith("Injecting transcript")) {
        this.soil();
        const u = this.now;
        // under three words Claude Code leaves the text in the box: send it ourselves. Also when the recording stopped while
        // the key is still held: what it heard so far is kept (dictated) and the recording goes on (resume).
        if (u && !u.discard) {
          u.enter = setTimeout(() => { if (this.now === u) this.write("\r"); }, 250);
        } else if (u?.discard) this.finish(null);
      } else if (/^Final transcript assembled \(0 chars\)/.test(m)) {
        const u = this.now;
        // stopped while the key is still held (2026-12-04: Claude Code stalled 6 s at the start, a second Space queued
        // behind the stall stopped it, and 108 s of speech came back as nothing): start it again, never end the utterance
        if (u && !u.stopped && !u.discard) this.resume(u);
        else this.finish(null); // nothing was said
      }
    }
    this.guard();
    if (size > LOG_MAX && !this.now && !this.recording) { this.o.log?.("Claude Code dictation: the log grew too large, launching it again."); this.kill(); }
  }

  /** The microphone must never stay on when nobody is listening. A Space sent right after the start is ignored by
   *  Claude Code (seen 2026-11-26: start, Space 0.1 s later, no stop), so the stop is sent again until the log says it stopped. */
  private guard() {
    const wanted = (!!this.now && !this.now.stopped) || !!this.now?.hold; // held open on purpose until the stream connects
    if (this.recording && !wanted && Date.now() - this.lastTap > 800) this.tap();
  }

  /** Empty the input box. Only when it holds text: with an empty box Esc Esc opens another screen. */
  private clear(): Promise<void> {
    const run = async () => {
      if (!this.dirty || this.recording) return;
      const wait = this.dirtyAt + 400 - Date.now(); // an Esc while the hook still runs would interrupt instead of clearing
      if (wait > 0) await sleep(wait);
      if (this.recording) return;
      this.write("\x1b"); await sleep(150); this.write("\x1b"); await sleep(250);
      this.dirty = false;
    };
    this.clearing = this.clearing.then(run, run);
    return this.clearing;
  }

  private finish(text: string | null) {
    const u = this.now; if (!u) return;
    this.now = null;
    if (u.timer) clearTimeout(u.timer);
    if (u.enter) clearTimeout(u.enter);
    const all = [...u.parts, text ?? ""].map((t) => t.trim()).filter(Boolean).join(" ");
    u.done?.(u.discard ? null : all || null);
    if (this.dirty) void this.clear();
  }

  /** The talk key went down: start listening. */
  down() {
    if (!this.ready || !this.input) return;
    if (this.now) this.finish(null); // the last one never ended
    const u: Utter = { id: ++this.seq, acked: false, discard: false, stopped: false, parts: [] };
    this.now = u;
    this.partial = "";
    void (async () => {
      await this.clear();
      if (this.now !== u || u.stopped) return;
      if (this.recording) { u.acked = true; return; } // still on from before (should not happen): use it
      if (!(await this.startTap(u))) return;
      // no recording: the box was not empty, so the Space was typed into it. Empty it and try once more.
      this.soil();
      await this.clear();
      if (this.now !== u || u.stopped) return;
      this.tap();
      await sleep(700);
      if (this.now === u && !u.acked) { this.soil(); this.o.log?.("  (Claude Code dictation could not start listening)"); }
    })();
    // a release that never comes must not leave the microphone on
    u.timer = setTimeout(() => { if (this.now === u && !u.stopped) this.cancel(); }, 11 * 60_000);
  }

  /** Space to start, then wait for Claude Code to say it is recording. A second Space is sent only when Claude Code is
   *  awake and still did not start (the first one went into the box). While it is stalled it writes nothing to its log,
   *  and a second Space would queue behind the first and stop the recording the moment it starts (2026-12-04).
   *  Answers whether the caller should go on trying (false: started, or the utterance is over). */
  private async startTap(u: Utter): Promise<boolean> {
    this.tap();
    const t = this.lastTap;
    for (let waited = 0; waited < 10_000; waited += 100) {
      await sleep(100);
      if (this.now !== u || u.acked || u.stopped) return false;
      if (waited >= 700 && this.logAt > t + 100) return true;
    }
    return this.now === u && !u.acked && !u.stopped;
  }

  /** The recording stopped while the key is still held: start it again. What was heard before is in u.parts. */
  private resume(u: Utter) {
    if (u.resuming) return;
    u.resuming = true;
    u.acked = false;
    this.o.log?.("  (Claude Code dictation stopped while listening, turning it on again)");
    void (async () => {
      await sleep(400); // the blocked prompt comes back into the box a moment after the hook: clear it first
      await this.clear();
      u.resuming = false;
      if (this.now !== u || u.stopped) return;
      if (this.recording) { u.acked = true; return; }
      if (await this.startTap(u)) { this.soil(); await this.clear(); if (this.now === u && !u.stopped && !u.acked) this.tap(); }
    })();
  }

  /** The talk key came up: stop listening. The text, or null when Claude Code gave none (the caller then uses its own). */
  up(waitMs = 3000): Promise<string | null> {
    const u = this.now;
    if (!u || u.stopped) return Promise.resolve(null);
    u.stopped = true;
    if (u.timer) clearTimeout(u.timer);
    return new Promise((res) => {
      u.done = res;
      void (async () => {
        for (let i = 0; i < 16 && !u.acked && this.now === u; i++) await sleep(50); // a very quick tap: let the start land first
        if (this.now !== u) return;
        if (!u.acked) return this.finish(null);
        // A recording stopped before its stream connects comes back empty: the speech is thrown away
        // (seen 2026-11-26: stop at 2.9 s, connected at 3.4 s, "Final transcript assembled (0 chars)"). Connecting takes
        // about 0.6 s, and seconds on the first recording after a start, so a short answer or the first thing said was lost.
        // So the stop waits for the connection; Claude Code keeps the audio meanwhile.
        const stopNow = () => {
          u.hold = false;
          if (u.timer) clearTimeout(u.timer);
          if (this.recording) this.tap();
          u.timer = setTimeout(() => { if (this.now === u) this.finish(null); }, waitMs);
        };
        if (this.streamReady || !this.recording) return stopNow();
        u.hold = true; u.onReady = stopNow;
        u.timer = setTimeout(() => { if (this.now === u && u.hold) stopNow(); }, 9000); // never held longer than this
      })();
    });
  }

  /** Stop listening and drop what was said (a too short press, typing instead, a dead microphone). */
  cancel() {
    const u = this.now; if (!u) return;
    if (u.stopped) { u.discard = true; return; }
    u.stopped = true; u.discard = true;
    if (u.timer) clearTimeout(u.timer);
    void (async () => {
      for (let i = 0; i < 16 && !u.acked && this.now === u; i++) await sleep(50);
      if (this.now !== u) return;
      if (u.acked && this.recording) this.tap();
      u.timer = setTimeout(() => { if (this.now === u) this.finish(null); }, 3000);
    })();
  }

  /** The hook's post: the prompt Claude Code was about to send. */
  dictated(prompt: string) {
    this.soil(); // the blocked prompt is put back into the box
    const text = String(prompt ?? "").replace(/\s+/g, " ").trim();
    const u = this.now;
    if (u?.stopped) this.finish(text || null);
    else if (u && !u.discard && !this.recording) { // stopped while the key is held: keep what it heard, listen on
      if (u.enter) clearTimeout(u.enter);
      if (text && u.parts[u.parts.length - 1] !== text) u.parts.push(text); // the Enter we send may submit the same text again
      this.resume(u);
    } else void this.clear(); // a second submit of the same text, or nobody asked
  }
}
