// Aide v2 (measured in an internal eval):
//   front  = a stateless fast model per utterance. Reads only: me card, pack catalog with role cards, the journal tail,
//            one screenshot, the words, and whether a worker is busy. Decides: do it itself (say, skill, web search,
//            remember, stop, journal lookup) or hand it to a pack + role.
//   worker = one session per piece of work with its pack's memory. Forms: the model plans, hands.js does the hand work
//            in one pass. Nothing can press a send button.
//   journal = one line per turn, written by code from what actually ran (not by the model).
// VS_ARCH=v2 turns it on. AIDE_DRY=1 (night runs) records skills and app actions instead of doing them.
import * as P from "../aide-paths.js";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { emit, forgetShots } from "../events.js";
import { act } from "../act.js";
import * as mem from "../aide-memory.js";
import * as profile from "../profile.js";
import * as gate from "../memory-gate.js";
import { registerMcp, unregisterMcp, type McpResult } from "../aide-mcp.js";
import { applyFillChrome } from "../apply-fill.js";
import { oneShot, owner, loose, type Shot } from "./run.js";
import * as sessions from "./sessions.js";
import { ClaudeSession, AIDE_MCP_URL } from "../claude.js";
import * as ctx from "./context.js";
import { FRONT, FRONT_TOOLS, WRITER, WRITER_TOOLS, WORKER, COACH_SYSTEM } from "./prompts.js";
// @ts-ignore plain ESM shared with the tool scripts
import * as tab from "./tab.mjs";
import * as hand from "./ab.js";
import * as eyes from "./eyes.js";

const FRONT_MODEL = process.env.VS_FRONT_MODEL ?? "haiku";
const MODEL = { light: process.env.VS_LIGHT_MODEL ?? "haiku", normal: process.env.VS_ROLE_MODEL ?? "sonnet", heavy: process.env.VS_HEAVY_MODEL ?? "opus" } as Record<string, string>;
const WRITER_MODEL = process.env.VS_WRITER_MODEL ?? "haiku"; // measured: Haiku plans the form well (internal eval)
const DRY = !!process.env.AIDE_DRY;
// Workers get Claude Code's tools;
// payments are refused in the browser hands (bin/ab) and forbidden in the prompts; sending/irreversible steps stop and tell.
const FREE_TOOLS = ["Bash", "Read", "Write", "Edit", "Glob", "Grep", "WebSearch", "WebFetch", "NotebookEdit", "TodoWrite"];
const clean = (t: string) => String(t ?? "").replace(/\*\*|__|`/g, "").replace(/^\s*[-*]\s+/gm, "").replace(/\n{2,}/g, "\n").trim();

export type V2Deps = {
  say: (text: string) => void;
  shot: () => Promise<{ png?: string; where?: string } | null>;
  runTool?: (name: string, args: any) => Promise<McpResult>;
  log?: (l: string) => void;
};
type Action = { name: string; input: any };
type Job = { id: string; pack: string; role: string; routine: boolean; note: string; said: string; abort: AbortController; done: Promise<void>; spoke: string[]; work: Work; sessions: string[] };
/** One piece of work = one Claude Code session that stays open.
 *  A different piece of work opens a new session; the old one leaves one journal line: what was done + the session path. */
type Work = { id: string; key: string; s: ClaudeSession; turns: number; notes: string[]; switchTo: string | null; openedAt: number; parts: sessions.Part[] };

let seq = 0;
const nextId = (p: string) => `${p}-${Date.now().toString(36)}-${++seq}`;

export class V2 {
  private job: Job | null = null;
  private stopped: Job | null = null;
  private frontQueue: Promise<void> = Promise.resolve();
  private work: Work | null = null;
  private frontSpeaking = false;
  private cur: { text: string; s: { png?: string } | null } = { text: "", s: null };
  constructor(private d: V2Deps) {
    // what a worker says reaches the session of its work as the start of the next turn (the session hears what Aide said)
    const say = d.say;
    this.d = { ...d, say: (t: string) => { if (!this.frontSpeaking && this.job && String(t ?? "").trim()) this.job.spoke.push(String(t).trim()); say(t); } };
  }

  get busy() { return !!this.job; }

  /** One utterance. Front turns run one at a time; a worker keeps running in the background while the user talks. */
  turn(text: string): Promise<void> {
    const run = () => this.front(text).catch((e) => { this.d.log?.(`  (v2 front error: ${e?.message ?? e})`); this.d.say("I couldn't handle that just now."); });
    const p = this.frontQueue.then(run, run);
    this.frontQueue = p;
    return p;
  }

  /** "stop": the worker's model call and the hands (between ops) both stop. */
  stop(): boolean {
    const j = this.job;
    if (!j) return false;
    j.abort.abort();
    tab.cancel().catch(() => {});
    this.stopped = j;
    return true;
  }

  private say(t: string) { this.frontSpeaking = true; try { this.d.say(t); } finally { this.frontSpeaking = false; } }

  private static STATE = () => join(mem.AIDE_HOME(), "work", "v2-session.json");
  private static CWD = () => join(mem.AIDE_HOME(), "work", "v2");

  static sessionPath = sessions.sessionPath;

  /** The open work session; after a restart the last one is opened again (a session stays open unless the work changes). */
  private session(): Work {
    if (this.work) return this.work;
    let id = "", resume = false, openedAt = Date.now();
    try { const st = JSON.parse(readFileSync(V2.STATE(), "utf8")); if (st.id && V2.sessionPath(st.id)) { id = st.id; resume = true; openedAt = Date.parse(st.opened) || openedAt; } } catch {}
    if (!id) id = randomUUID();
    const key = `work-${id}`;
    const s = new ClaudeSession({ model: FRONT_MODEL, cwd: V2.CWD(), systemPrompt: FRONT, tools: "", bare: true, mcpUrl: `${AIDE_MCP_URL}/${encodeURIComponent(key)}`,
      allowedTools: ["mcp__aide"], ...(resume ? { resume: id } : { sessionId: id }), label: "work" });
    const w: Work = { id, key, s, turns: resume ? 1 : 0, notes: [], switchTo: null, openedAt, parts: [] };
    registerMcp(key, FRONT_TOOLS, (name, a) => this.tool(w, name, a));
    mkdirSync(join(mem.AIDE_HOME(), "work"), { recursive: true });
    writeFileSync(V2.STATE(), JSON.stringify({ id, opened: new Date(openedAt).toISOString() }));
    this.work = w;
    return w;
  }

  /** Close the work session. What stays: one journal line (what was done) + the path of the conversation, kept under
   *  ~/.aide/me/sessions without its photos. What goes: Claude Code's own session files and the screenshots of this work. */
  private closeWork(w: Work, summary: string) {
    const closedAt = Date.now();
    unregisterMcp(w.key); w.s.close();
    if (this.work === w) this.work = null;
    try { writeFileSync(V2.STATE(), "{}"); } catch {}
    const parts = () => [...w.parts, ...loose.filter((m) => m.at >= w.openedAt && m.at < closedAt).map((m) => ({ id: m.id, who: "aide" }))];
    // the copy and the journal line are written now (the next session reads the journal at once) …
    let kept = "";
    try { kept = sessions.keep(w.id, w.openedAt, parts()); } catch (e: any) { this.d.log?.(`  (v2 failed to move the conversation, recording the original path instead: ${e?.message ?? e})`); }
    mem.log({ pack: undefined, role: undefined, text: summary, session: kept || V2.sessionPath(w.id) || undefined, source: "aide:v2", kind: "session" } as any);
    // … and once more when everything of this work has stopped writing; only then the originals and the photos go
    const running = this.job?.work === w ? this.job.done : Promise.resolve();
    this.tidy = running.then(() => new Promise((r) => setTimeout(r, 1500))).then(() => {
      const ps = parts();
      const dir = sessions.keep(w.id, w.openedAt, ps);
      const gone = dir ? sessions.drop([w.id, ...ps.map((x) => x.id)]) : 0;
      const shots = forgetShots(w.openedAt, closedAt);
      for (let i = loose.length - 1; i >= 0; i--) if (loose[i].at < closedAt) loose.splice(i, 1);
      this.d.log?.(`  (v2 work cleanup: ${dir || "no conversation"} · kept ${Math.round(sessions.size(dir) / 1024)}KB · deleted ${gone} original sessions and ${shots} photos)`);
    }).catch((e) => this.d.log?.(`  (v2 work cleanup failed: ${e?.message ?? e})`));
  }
  private tidy: Promise<unknown> = Promise.resolve();

  private async tool(w: Work, name: string, a: any): Promise<McpResult> {
    emit({ type: "tool", tool: name, args: a, text: `Front: ${name}` });
    if (name === "recall") return { text: ctx.recall(a.query, a.day) };
    if (name === "read_entry") return { text: ctx.readEntry(a.id) };
    if (name === "read_session") return { text: ctx.readSession(String(a.path ?? ""), String(a.query ?? "")) };
    if (name === "new_work") {
      if (!w.turns) return { text: "This session is a new one that was just opened with what was just said. Handle it here without new_work." };
      w.switchTo = String(a.summary ?? "").trim() || "(no summary)";
      return { text: "This session is being closed, and a new session will take what was just said. End without saying anything." };
    }
    if (name === "handoff" && !existsSync(join(mem.AIDE_HOME(), "front-only"))) {
      this.start(String(a.pack ?? ""), String(a.role ?? ""), a.routine === true, String(a.note ?? ""), this.cur.text, this.cur.s, a.weight);
      return { text: "The worker has started. What the worker said to the user will be attached to the front of your next turn. If you have nothing more to say, end without saying anything." };
    }
    const did = await this.act({ name, input: a }, this.cur.text, this.cur.s);
    return { text: `${did}\n(The result has already been told to the user. If you have nothing to add, end without saying anything.)` };
  }

  private async front(text: string, again = false): Promise<void> {
    const t0 = Date.now();
    if (!again) { emit({ type: "turn", text }); emit({ type: "heard", text }); }
    const w = this.session(); // before the screenshot: the work's first screenshot belongs to it (and goes with it)
    const s = await this.d.shot().catch(() => null);
    this.cur = { text, s };
    let where = "";
    try { const i = await tab.info(); where = `Chrome tab: ${String(i.title ?? "").slice(0, 80)} · ${String(i.url ?? "").slice(0, 120)}`; } catch {}
    const busy = this.job ? `${this.job.pack}›${this.job.role} (${this.job.said.slice(0, 40)})` : "없음";
    const content: any[] = [];
    if (!w.turns) content.push({ type: "text", text: `[New session] This session was opened by what was just said. The journal is about work from past sessions.\n\n${ctx.meCard()}\n\n${ctx.packCatalog()}\n\n${ctx.journalTail()}` });
    if (w.notes.length) content.push({ type: "text", text: w.notes.splice(0).join("\n") });
    if (s?.png) content.push({ type: "image", source: { type: "base64", media_type: "image/png", data: s.png } });
    content.push({ type: "text", text: `[Now · working worker: ${busy}${where ? " · " + where : ""}${s?.png ? "" : " · no screenshot"}]\n${text}` });

    const calls: string[] = [];
    const r = await w.s.send(content, { onTool: (n) => calls.push(String(n).split("__").pop()!) });
    w.turns++;
    emit({ type: "model", text: `${FRONT_MODEL} (v2 session)`, ms: r.ms, firstMs: r.firstMs, tokens: r.tokens } as any);
    if (r.error) throw new Error(r.error);
    if (w.switchTo) { this.closeWork(w, w.switchTo); return this.front(text, true); }
    const said = clean(r.text);
    const quietAfter = calls.some((n) => ["handoff", "web_search", "control", "remember", "skill"].includes(n));
    if (said && (/\?\s*$/.test(said) || !quietAfter)) this.say(said);
    emit({ type: "done", text: `v2 session turn finished (${Date.now() - t0}ms)` });
  }

  private async act(x: Action, said: string, s: { png?: string } | null): Promise<string> {
    const a = x.input ?? {};
    if (x.name === "control") {
      if (a.action === "resume") {
        const j = this.stopped; this.stopped = null;
        if (!j) { this.say("There's nothing to resume."); return "Resume: nothing"; }
        this.start(j.pack, j.role, false, "The user paused you and has now told you to continue. Read the current state first, then do only what is left.", j.said, s);
        return `Resume: ${j.pack}›${j.role}`;
      }
      const was = this.stop();
      this.say(was ? (a.action === "wait" ? "I'll pause it. Tell me to continue when you want to resume." : "Stopped.") : "I'm not working on anything right now.");
      return `Stop (${a.action}): ${was ? "stopped" : "nothing to do"}`;
    }
    if (x.name === "skill") {
      if (DRY || !this.d.runTool) { emit({ type: "tool", tool: "skill", args: a, text: `(overnight run: not executed) skill ${a.name} ${a.arg ?? ""}` }); return `Skill ${a.name}${a.arg ? " " + a.arg : ""} (logged only)`; }
      const r = await this.d.runTool("command", { name: a.name, arg: a.arg }).catch((e) => ({ text: `오류: ${e.message}` }));
      if (/^오류/.test(r.text)) this.say(`I couldn't do that: ${r.text.replace(/^오류:\s*/, "").slice(0, 80)}`);
      return `Skill ${a.name}: ${r.text.slice(0, 80)}`;
    }
    if (x.name === "web_search") {
      const r = await oneShot({ model: MODEL.light, system: "Search the web and answer in Korean in one or two sentences. The answer is read aloud: no markdown, lists, or URLs. Say the name of the source you found it in.", content: String(a.query ?? said), tools: "WebSearch", allowedTools: ["WebSearch"], maxTurns: 4, timeoutMs: 120_000 });
      const t = clean(r.text) || "I couldn't find it.";
      this.say(t);
      return `Web search "${String(a.query).slice(0, 40)}": ${t.slice(0, 120)}`;
    }
    if (x.name === "remember") return this.remember(String(a.drawer ?? ""), String(a.text ?? ""), said);
    if (x.name === "handoff" && existsSync(join(mem.AIDE_HOME(), "front-only"))) { emit({ type: "role", text: `${a.pack} · ${a.role} (front stage test only: not started)`, pack: a.pack, role: a.role, frontOnly: true } as any); return `Handoff (not started): ${a.pack}›${a.role}`; }
    if (x.name === "handoff") { this.start(String(a.pack ?? ""), String(a.role ?? ""), a.routine === true, String(a.note ?? ""), said, s, a.weight); return `Handoff: ${a.pack}›${a.role}`; }
    return `Unknown action ${x.name}`;
  }

  private async remember(drawer: string, text: string, said?: string): Promise<string> {
    const r = await gate.keep({ drawer, text, said, source: "v2 remember" });
    this.say(r.speak);
    return r.text;
  }

  /** Start a worker in the background. One at a time: a new handoff stops the old one first. */
  private start(pack: string, role: string, routine: boolean, note: string, said: string, s: { png?: string } | null, weight?: string) {
    if (this.job) this.stop();
    const j: Job = { id: nextId("work"), pack, role, routine, note, said, abort: new AbortController(), done: Promise.resolve(), spoke: [], work: this.session(), sessions: [] };
    this.job = j;
    emit({ type: "role", text: `${pack} · ${role}`, pack, role } as any);
    // the model calls this job makes are filed under it (run.ts), so its conversations follow the work when it closes
    const run = owner.run({ ids: j.sessions }, () => /job\s*search/i.test(pack) && /writer/i.test(role) ? (process.env.VS_WRITER === "old" ? this.writer(j, s) : process.env.VS_WRITER === "step" ? this.stepWriter(j) : this.freeWriter(j))
      : /job\s*search/i.test(pack) && /coach/i.test(role) ? this.coach(j)
      : this.worker(j, s, weight));
    j.done = run.catch((e) => { this.d.log?.(`  (v2 worker error: ${e?.message ?? e})`); if (!j.abort.signal.aborted) this.d.say("Something went wrong while I was working."); })
      .finally(() => {
        if (this.job === j) this.job = null;
        j.work.parts.push(...j.sessions.map((id) => ({ id, who: `${pack}-${role}` })));
        if (j.spoke.length) j.work.notes.push(`[What the ${pack}›${role} worker said to the user]\n${j.spoke.join("\n")}`);
        emit({ type: "done", text: `v2 job finished: ${pack}›${role}` });
      });
  }

  /** Wait for the background worker (tests). */
  async idle() { await this.frontQueue; while (this.job) await this.job.done; await this.tidy; }

  private record(j: Job, data: any) {
    const dir = join(mem.AIDE_HOME(), "logs", "v2"); mkdirSync(dir, { recursive: true });
    const f = join(dir, `${j.id}.json`); writeFileSync(f, JSON.stringify(data, null, 1)); return f;
  }

  // ---------------------------------------------------------------- JobSearch › Application Writer
  private async writer(j: Job, s: { png?: string } | null) {
    const info = await tab.lock().catch(() => null);
    const rec: any = { job: j, url: info?.url, plans: [], results: [], asked: [], fill: null };
    const key = nextId("writer");
    const files: Record<string, string> = (() => { try { const f = JSON.parse(readFileSync(P.profile(), "utf8")).files ?? {}; return f; } catch { return {}; } })();
    const home = process.env.HOME ?? "";
    const abs = (p: string) => String(p ?? "").replace(/^~(?=\/)/, home);
    const allowedFiles = new Set(["resume_pdf", "resume_pdf_fr", "resume_json"].map((k) => abs(files[k])).filter(Boolean));
    registerMcp(key, WRITER_TOOLS, async (name, a) => {
      if (j.abort.signal.aborted) return { text: "Stopped (the user said to stop). Don't do anything more." };
      this.d.log?.(`  [writer] ${name} ${JSON.stringify(a).slice(0, 160)}`);
      const chip = act(`Worker: ${name}`, { icon: "sf:hammer" });
      try {
        if (name === "read_form") { const r = await tab.hands("return await scan();", { maxMs: 180_000 }); chip.done(); return { text: r.ok ? JSON.stringify(r.result) : `Error: ${r.why}` }; }
        if (name === "apply_plan") {
          let ops = a.ops; if (typeof ops === "string") { try { ops = JSON.parse(ops); } catch { return { text: "Error: ops must be a list." }; } }
          if (!Array.isArray(ops)) return { text: "Error: ops must be a list." };
          const bad = ops.filter((o: any) => !["set", "add_entry", "upload"].includes(o?.op));
          if (bad.length) return { text: `Error: unknown op ${bad.map((o: any) => o?.op).join(", ")}. Only set, add_entry, and upload exist.` };
          let filePath: string | undefined;
          for (const o of ops) if (o.op === "upload") { const p = abs(o.path); if (!allowedFiles.has(p)) return { text: `Error: only files listed in the profile can be uploaded: ${o.path}` }; filePath = p; }
          rec.plans.push(ops);
          const r = await tab.hands(`const __r = await apply(${JSON.stringify(ops)}); return { results: __r, now: state() };`, { maxMs: 300_000, filePath });
          if (!r.ok) { chip.fail(r.why); return { text: `Error: ${r.why}` }; }
          rec.results.push(...r.result.results); rec.now = r.result.now;
          const bads = r.result.results.filter((x: any) => !/^(ok|saved)/.test(x.result) && !/: ok(,|$)/.test(x.result));
          bads.length ? chip.fail(`${bads.length} lines failed`, bads.map((x: any) => `${x.op}: ${x.result}`)) : chip.done(`Ran ${r.result.results.length} lines`);
          return { text: JSON.stringify(r.result) };
        }
        if (name === "fill_application") {
          const r = await applyFillChrome([info?.url ?? ""], { signal: j.abort.signal, say: () => {} });
          rec.fill = { text: r.text, open: r.open };
          chip.done();
          return { text: `${r.text}\nRequired fields still empty: ${(r.open ?? []).map((o: any) => o.label).join(", ") || "none"}` };
        }
        if (name === "read_file") { const p = abs(a.path); chip.done(); return { text: p === abs(files.resume_json) ? readFileSync(p, "utf8") : "Error: only the resume content file can be read." }; }
        if (name === "ask_user") { rec.asked.push(a.question); chip.done(); return { text: "(Noted as something to ask the user. Do only what you can, and say this question at the end.)" }; }
        return { text: "Error: unknown tool" };
      } catch (e: any) { chip.fail(String(e?.message ?? e).slice(0, 80)); return { text: `Error: ${String(e?.message ?? e).slice(0, 200)}` }; }
    });
    const system = WRITER(ctx.packCard("JobSearch", "Application Writer"), `Application Writer: ${ctx.roleCard("JobSearch", "Application Writer")}`, ctx.applicantFacts(profile.memory()));
    // No journal here: the target is the tab in front of the user, not a posting from earlier lines (with the journal
    // the writer asked about an earlier posting's form while on a different form, 1 in 3).
    const content: any[] = [];
    if (s?.png) content.push({ type: "image", source: { type: "base64", media_type: "image/png", data: s.png } });
    content.push({ type: "text", text: `[Current tab] ${String(info?.title ?? "").slice(0, 100)} · ${String(info?.url ?? "").slice(0, 160)}\n[Task handed over by the front stage] routine: ${j.routine} · note: ${j.note || "(none)"}\n[What the user said] ${j.said}` });
    let r: Shot;
    // the usual job (fill a blank form) is a routine Haiku plans well; a request outside it needs more judgement about what
    // the user meant (Haiku read "the optional fields too" as only loose fields, 2 in 3)
    const model = j.routine ? WRITER_MODEL : (process.env.VS_WRITER_JUDGE_MODEL ?? MODEL.normal);
    try { r = await oneShot({ model, system, content, mcpKey: key, maxTurns: 20, signal: j.abort.signal, timeoutMs: 900_000 }); }
    finally { unregisterMcp(key); tab.unlock(); }
    this.d.log?.(`  [writer] model done: ${r.turns} calls, ${r.ms}ms, ctx ${r.ctxLast}, error ${r.error ?? "-"}, tools ${r.calls.map((c) => c.name).join(",")}`);
    emit({ type: "model", text: `${model} (v2 Application Writer)`, ms: r.ms, tokens: { input: r.ctxLast, output: 0 }, ctx: { first: r.ctxFirst, last: r.ctxLast, total: r.readTotal, turns: r.turns } } as any);
    const now = rec.now ?? (await tab.hands("return state();", { maxMs: 20_000 }).catch(() => null))?.result;
    const did = rec.results.filter((x: any) => /^(ok|saved)/.test(x.result) || /: ok(,|$)/.test(x.result)).map((x: any) => x.op);
    const notDone = rec.results.filter((x: any) => !did.includes(x.op)).map((x: any) => `${x.op}: ${x.result}`);
    const emptyReq = (now?.fields ?? []).filter((f: any) => f.required && !Object.values(f)[0]).map((f: any) => Object.keys(f)[0]);
    const words = j.abort.signal.aborted ? "" : clean(r.text);
    const file = this.record(j, { ...rec, said: words, model: { ms: r.ms, turns: r.turns, ctxLast: r.ctxLast, readTotal: r.readTotal } });
    mem.log({ pack: "JobSearch", role: "Application Writer", url: now?.url ?? info?.url, source: "aide:v2", kind: "work",
      text: `"${j.said.slice(0, 80)}" → ${String(now?.job ?? "Application").replace(/^Back\s+/, "").slice(0, 80)}${rec.fill ? " · ran the usual fill" : ""}${did.length ? ` · Done: ${did.join(", ").slice(0, 200)}` : ""}${notDone.length ? ` · Not done: ${notDone.join("; ").slice(0, 200)}` : ""}${emptyReq.length ? ` · Empty required fields: ${emptyReq.join(", ")}` : ""}${j.abort.signal.aborted ? " · stopped by user" : ""}`,
      did, not_done: notDone, empty_required: emptyReq, asked: rec.asked, record: file } as any);
    if (words) this.d.say(words);
  }

  // ---------------------------------------------------------------- JobSearch › Application Writer (step loop)
  // (internal eval): agent-browser hands pinned to the user's tab, the page read as code
  // (accessibility tree), ONE model call per page step returning every action, code runs them, then the next step.
  // one real ATS form: posting → review in 50 s, where the old writer failed at 145 s.
  private async stepWriter(j: Job) {
    const info = await tab.info().catch(() => null);
    const say = (t: string) => { if (!j.abort.signal.aborted) this.d.say(t); };
    if (!info?.url) return say("I couldn't find the current tab.");
    const b = await hand.bind(info.url);
    if (!b.ok) return say(`I couldn't attach to the current tab: ${b.why}`);
    const files: Record<string, string> = (() => { try { return JSON.parse(readFileSync(P.profile(), "utf8")).files ?? {}; } catch { return {}; } })();
    const home = process.env.HOME ?? "";
    const resume = String(files.resume_pdf ?? "").replace(/^~(?=\/)/, home), resumeFr = String(files.resume_pdf_fr ?? "").replace(/^~(?=\/)/, home);
    const system = `You fill a job application for the applicant below, one page step at a time.
You get the page's interactive elements (accessibility tree, refs like e12). Reply with JSON only:
{"actions":[{"do":"fill|choose|check|click|upload","ref":"e12","value":"..."}],"next":"e40"|null,"state":"continue|final|ask|stop","say":"one short Korean sentence"}
- fill: text fields. choose: ANY dropdown, select, combobox or typeahead (ref = the field; value = the option text): code opens it, finds and picks the option in one go. check: checkboxes. click: radios, option cards, Add/Save/Done buttons.
- Plan the whole step at once: every field you can fill now, then the button for the next part. upload: file inputs (value "fr" for a French-language posting, else "en").
- Answer only from the applicant facts. A salary question: just put a fill/select action on it with your best value; code checks it with the user. Any other fact the facts do not state: do not guess; state "ask" and put the question in say.
- FIELD STATE is what the page really holds: if it already shows the right value, do not do that field again.
- next: the ref that opens the application or goes to the next step (Apply / Continue / Next), else null. Never the button that sends the application.
- After a click opens a list or dialog, you will see the page again: pick the option or confirm the dialog (Done/OK/Save) then.
- state "final" when the only remaining step is sending the application; then say what was filled.
- The user said: ${j.said}
APPLICANT FACTS:
${ctx.applicantFacts(profile.memory())}`;
    const rec: any = { job: j, url: info.url, steps: [] };
    let last: any = null, idle = 0;
    // salary: never guessed. A pending proposal for this posting is used only after the user said yes or gave a number.
    const pendFile = join(mem.AIDE_HOME(), "pending-salary.json");
    const postKey = (u: string) => { try { const x = new URL(u); return x.host + x.pathname.split("/").slice(0, 4).join("/"); } catch { return u; } };
    const pend: any = (() => { try { return JSON.parse(readFileSync(pendFile, "utf8")); } catch { return {}; } })();
    const mine = pend[postKey(info.url)];
    let salaryOk: string | null = null;
    if (mine) {
      const num = j.said.replace(/[,.\s]/g, "").match(/\d{3,}/)?.[0];
      if (num) salaryOk = num; else if (/응|네|예|좋아|그래|넣어|그걸로|맞아|ok|yes|지원하자|계속/i.test(j.said)) salaryOk = String(mine.value);
    }
    const postingText = (await hand.ab(["eval", "document.body.innerText.slice(0, 6000)"])).out;
    let fieldsBefore = await eyes.fields();
    for (let step = 0; step < 40 && !j.abort.signal.aborted; step++) {
      const chip = act(`Reading application step ${step + 1}`, { icon: "sf:doc.text.magnifyingglass" });
      const snap = (await hand.ab(["snapshot", "-i"])).out;
      const head = (await hand.ab(["eval", "document.title + ' | ' + [...document.querySelectorAll('h1,h2,legend,label')].map(e=>e.innerText.trim()).filter(Boolean).slice(0,25).join(' / ')"])).out;
      const url = (await hand.ab(["get", "url"])).out.trim();
      if (/tab_gone/.test(snap)) { chip.fail("The tab was closed"); say("I stopped because the application tab was closed."); break; }
      const prev = rec.steps.length ? rec.steps[rec.steps.length - 1] : null, lastErr = prev?.errs ?? [];
      const lastOk = prev?.done?.length ? `\nLAST STEP DONE: ${prev.done.join(" | ")}` : "";
      const fieldsNow = await eyes.fields(), changed = rec.steps.length ? eyes.diff(fieldsBefore, fieldsNow) : "", signal = await eyes.signals();
      const r = await oneShot({ model: MODEL.normal, system, content: `URL: ${url}\nHEADINGS: ${head.slice(0, 1500)}\nFIELD STATE (what the page holds now; trust this over the element list):\n${fieldsNow}${changed ? `\nCHANGED BY YOUR LAST ACTIONS:\n${changed}` : rec.steps.length ? "\nCHANGED BY YOUR LAST ACTIONS: nothing" : ""}${signal ? `\nSIGNALS:\n${signal}` : ""}${salaryOk ? `\nSALARY APPROVED BY THE USER: ${salaryOk}` : ""}${lastOk}${lastErr.length ? `\nLAST STEP FAILED (do not repeat as is; try another way or skip and say so): ${lastErr.join(" | ")}` : ""}\nELEMENTS:\n${snap.slice(0, 12000)}`, maxTurns: 1, signal: j.abort.signal, timeoutMs: 300_000 });
      const parse = (t: string) => { try { return JSON.parse((t.match(/\{[\s\S]*\}/) ?? [""])[0]); } catch { return null; } };
      let plan: any = parse(r.text), raw = r.text;
      if (!plan) { // one unreadable answer is not the end: ask once more for the JSON alone
        const r2 = await oneShot({ model: MODEL.normal, system, content: `Your last answer was not valid JSON. Reply with the JSON object only.\n\nYOUR LAST ANSWER:\n${r.text.slice(0, 3000)}`, maxTurns: 1, signal: j.abort.signal, timeoutMs: 300_000 });
        plan = parse(r2.text); raw += "\n---retry---\n" + r2.text;
      }
      if (!plan) plan = { state: "stop", say: `I got stuck while reading the application${r.error ? ` (${String(r.error).slice(0, 60)})` : ""}.` };
      const errs: string[] = [], done: string[] = [];
      // salary gate (code, not prompt): a salary answer goes in only with the user's approved number
      const labels = new Map([...snap.matchAll(/- \w+ "([^"]*)"[^\n]*?ref=(e\d+)/g)].map((m) => [m[2], m[1]]));
      let salaryField: { ref: string; label: string } | null = null;
      plan.actions = (plan.actions ?? []).filter((a: any) => {
        const label = labels.get(String(a.ref ?? "").replace(/^@/, "")) ?? "";
        if (!eyes.isSalary(label) || !["fill", "select", "choose"].includes(a.do)) return true;
        if (salaryOk) { a.value = salaryOk; return true; }
        salaryField = { ref: a.ref, label }; return false;
      });
      if (salaryField && !salaryOk) {
        chip.done("Salary field: I'll research it and ask you");
        const sc = act("Salary research", { icon: "sf:magnifyingglass" });
        const sr: any = await eyes.researchSalary({ company: String(info.title ?? ""), title: head.slice(0, 200), location: "", posting: postingText, field: `${(salaryField as any).label} (page: ${url})`, facts: ctx.applicantFacts(profile.memory()), signal: j.abort.signal });
        sc.done(`${sr.value || "?"} · ${sr.basis ?? ""}`);
        pend[postKey(info.url)] = { value: sr.value, unit: sr.unit, basis: sr.basis, sources: sr.sources, at: new Date().toISOString() };
        writeFileSync(pendFile, JSON.stringify(pend, null, 1));
        rec.steps.push({ url, plan, salary: sr, ms: r.ms });
        last = { state: "ask", say: sr.say || `Should I enter ${sr.value} ${sr.unit ?? ""} for the salary?` };
        break;
      }
      for (const a of plan.actions ?? []) {
        if (j.abort.signal.aborted) break;
        const ref = "@" + String(a.ref ?? "").replace(/^@/, "");
        const out = a.do === "fill" ? (await hand.ab(["fill", ref, String(a.value ?? "")])).out
          : a.do === "select" || a.do === "choose" ? (await hand.choose(ref, String(a.value ?? ""))).out
          : a.do === "check" ? (await hand.ab(["check", ref])).out
          : a.do === "upload" ? await (async () => { const f = a.value === "fr" && resumeFr ? resumeFr : resume; const o = (await hand.ab(["upload", ref, f])).out;
              if (!/not_file_input|not an <input/i.test(o)) return o;
              // an upload button: the file input often appears only after it is pressed (a dialog); press, then upload there
              await hand.click(ref); await hand.ab(["wait", "800"]);
              return (await hand.ab(["upload", "input[type=file]", f])).out; })()
          : a.do === "click" ? (await hand.click(ref)).out : "";
        if (/✗|refused|rror/i.test(out)) errs.push(`${a.do} ${a.ref}: ${out.trim().slice(0, 100)}`);
        else done.push(`${a.do} ${a.ref}${a.do === "upload" ? " (file chosen)" : ""}: ok`);
      }
      if (plan.state === "continue" && plan.next && !j.abort.signal.aborted) {
        const c = await hand.click("@" + String(plan.next).replace(/^@/, ""));
        if (c.refused) { plan.state = "final"; } else { await hand.ab(["wait", "1500"]); }
      }
      rec.steps.push({ url, plan, errs, done, ms: r.ms, raw: raw.slice(0, 2000), error: r.error });
      fieldsBefore = fieldsNow;
      errs.length ? chip.fail(`${errs.length} of ${(plan.actions ?? []).length} failed`, errs) : chip.done(`Step ${step + 1}: entered ${(plan.actions ?? []).length}${plan.next && plan.state === "continue" ? " · next" : ""}`);
      last = plan;
      const sig = JSON.stringify([plan.actions, plan.next]);
      idle = ((plan.actions ?? []).length || plan.next) && sig !== rec.lastSig ? 0 : idle + 1; rec.lastSig = sig;
      if (plan.state !== "continue" || idle >= 3) break;
      if (!plan.next) await hand.ab(["wait", "600"]); // a widget opened on the same page: read it again
    }
    if (salaryOk && mine) { delete pend[postKey(info.url)]; writeFileSync(pendFile, JSON.stringify(pend, null, 1)); }
    const file = this.record(j, rec);
    const words = j.abort.signal.aborted ? "" : clean(last?.say ?? "") || (last?.state === "final" ? "Only the send button is left. Please check it yourself and press it." : "I couldn't finish filling out the application.");
    mem.log({ pack: "JobSearch", role: "Application Writer", url: info.url, source: "aide:v2", kind: "work",
      text: `"${j.said.slice(0, 80)}" → ${info.title?.slice(0, 60) ?? "Application"} · ${rec.steps.length} steps · ${last?.state ?? "?"}${j.abort.signal.aborted ? " · stopped by user" : ""} · ${words.slice(0, 120)}`, record: file } as any);
    say(words);
  }

  // ---------------------------------------------------------------- JobSearch › Application Writer (free, with a site map)
  // 2026-11-24: the writer works the way Claude Code does — its own Claude Code session with the pinned hands (./ab:
  // agent-browser + fields + pick) and read-only shell filters — plus a map of the site's ATS when one is known
  // (src/v2/maps). The map removes the exploring; the freedom covers what the map does not know.
  private async freeWriter(j: Job) {
    const info = await tab.info().catch(() => null);
    const say = (t: string) => { if (!j.abort.signal.aborted) this.d.say(t); };
    if (!info?.url) return say("I couldn't find the current tab.");
    const b = await hand.bind(info.url);
    if (!b.ok) return say(`I couldn't attach to the current tab: ${b.why}`);
    const binDir = new URL("./bin/", import.meta.url).pathname, mapsDir = new URL("./maps/", import.meta.url).pathname;
    const host = (() => { try { return new URL(info.url).host; } catch { return ""; } })();
    const maps: { map: string; host: string }[] = (() => { try { return JSON.parse(readFileSync(join(mapsDir, "index.json"), "utf8")); } catch { return []; } })();
    const hit = process.env.AIDE_NO_MAP ? undefined : maps.find((m) => new RegExp(m.host, "i").test(host)); // AIDE_NO_MAP: map-making runs explore without one
    const map = hit ? readFileSync(join(mapsDir, hit.map), "utf8") : "";
    const files: Record<string, string> = (() => { try { return JSON.parse(readFileSync(P.profile(), "utf8")).files ?? {}; } catch { return {}; } })();
    const home = process.env.HOME ?? "", abs = (x: string) => String(x ?? "").replace(/^~(?=\/)/, home);
    // salary approved for this posting earlier (stepWriter's pending file is shared)
    const pendFile = join(mem.AIDE_HOME(), "pending-salary.json");
    const postKey = (u: string) => { try { const x = new URL(u); return x.host + x.pathname.split("/").slice(0, 4).join("/"); } catch { return u; } };
    const pend: any = (() => { try { return JSON.parse(readFileSync(pendFile, "utf8")); } catch { return {}; } })();
    const mine = pend[postKey(info.url)];
    let salaryOk = "";
    if (mine) { const num = j.said.replace(/[,.\s]/g, "").match(/\d{3,}/)?.[0]; salaryOk = num ?? (/응|네|예|좋아|그래|넣어|그걸로|맞아|ok|yes|지원하자|계속/i.test(j.said) ? String(mine.value) : ""); }
    const log = join(mem.AIDE_HOME(), "logs", "v2", `${j.id}-ab.jsonl`); mkdirSync(join(mem.AIDE_HOME(), "logs", "v2"), { recursive: true });
    const system = `You are Aide's Application Writer. You work in the user's Chrome tab (already open) through the shell command ./ab (agent-browser bound to that tab).
The user said: "${j.said}". Do that on this application, then stop before the button that sends it.
- Be fast. Use the site map below instead of exploring. Chain or loop ./ab commands in one Bash call. Check results with ./ab fields; ./ab screenshot /tmp/aide-shot.png then Read it when you need to see the page.
- You have Claude Code's tools (shell, files, web search) — use what helps (e.g. look up the company for a written answer). Never pay for anything.
- Never create an account or type a password. If the site needs a sign-in and the user is not signed in, stop and say so (the user signs in).
- If the site opens the application in a new tab: ./ab tab list, then ./ab tab tN to follow it. - ./ab snapshot -i (elements with refs), ./ab fill @e3 "text", ./ab pick @e5 "Option" (any dropdown), ./ab click @e9, ./ab check @e4, ./ab press Enter, ./ab keyboard type "x", ./ab upload "input[type=file]" <file>, ./ab eval "<js>", ./ab fields.
- Answers only from the applicant facts; leave unknowns empty and list them. "지원하자" (let's apply) alone means required fields plus anything the facts answer directly; "필수 아닌 것도" (the non-required ones too) means every section the facts cover.
- Never press the send button (refused anyway). A salary field is refused without the user's approval: skip it and say "연봉 필요" (salary needed).
- End with a short Korean report for speech (2-3 sentences, no lists): what is filled, what is left, ready to send or not.
RESUME FILE: ${abs(files.resume_pdf)}${files.resume_pdf_fr ? ` (French-language posting: ${abs(files.resume_pdf_fr)})` : ""}
${map ? `SITE MAP (learned on this ATS; trust the page if it differs):\n${map}` : "SITE MAP: none for this site. Explore with ./ab snapshot -i and ./ab fields."}
APPLICANT FACTS:
${ctx.applicantFacts(profile.memory())}`;
    const chip = act(`Application work${hit ? ` · map: ${hit.map.replace(/\.md$/, "")}` : " · no map"}`, { icon: "sf:hand.tap" });
    let n = 0;
    const r = await oneShot({ model: MODEL.normal, system, content: `[Current tab] ${info.title ?? ""} · ${info.url}\n[What the user said] ${j.said}`, tools: "default",
      allowedTools: FREE_TOOLS, maxTurns: 120, cwd: binDir,
      signal: j.abort.signal, timeoutMs: 15 * 60_000, env: { AIDE_AB_LOG: log, ...(salaryOk ? { AIDE_SALARY_OK: salaryOk } : {}) }, onTool: () => { n++; } });
    chip.done(`${n} tool calls · ${Math.round(r.ms / 1000)}s`);
    emit({ type: "model", text: `${MODEL.normal} (v2 Application Writer · free)`, ms: r.ms, ctx: { first: r.ctxFirst, last: r.ctxLast, total: r.readTotal, turns: r.turns } } as any);
    if (salaryOk && mine) { delete pend[postKey(info.url)]; writeFileSync(pendFile, JSON.stringify(pend, null, 1)); }
    let words = j.abort.signal.aborted ? "" : clean(r.text) || "I couldn't finish filling out the application.";
    // salary: research once and ask; the number goes in only after the user's yes (next "yes" / "let's apply" / a number)
    if (!j.abort.signal.aborted && /연봉 필요|salary needed/i.test(r.text) && !salaryOk) {
      const sc = act("Salary research", { icon: "sf:magnifyingglass" });
      const posting = (await hand.ab(["eval", "document.body.innerText.slice(0, 6000)"])).out;
      const sr: any = await eyes.researchSalary({ company: String(info.title ?? ""), title: String(info.title ?? ""), location: "", posting, field: `salary field on ${info.url}`, facts: ctx.applicantFacts(profile.memory()), signal: j.abort.signal });
      sc.done(`${sr.value || "?"} · ${sr.basis ?? ""}`);
      pend[postKey(info.url)] = { value: sr.value, unit: sr.unit, basis: sr.basis, sources: sr.sources, at: new Date().toISOString() };
      writeFileSync(pendFile, JSON.stringify(pend, null, 1));
      words = `${words.replace(/[^.。!?]*연봉 필요[^.。!?]*[.。!?]?/g, "").trim()} ${sr.say ?? ""}`.trim();
    }
    const file = this.record(j, { job: j, url: info.url, map: hit?.map ?? null, ms: r.ms, turns: r.turns, tools: n, ctxLast: r.ctxLast, readTotal: r.readTotal, text: r.text, error: r.error, abLog: log });
    mem.log({ pack: "JobSearch", role: "Application Writer", url: info.url, source: "aide:v2", kind: "work",
      text: `"${j.said.slice(0, 80)}" → ${String(info.title ?? "Application").slice(0, 60)} · map ${hit?.map ?? "none"} · ${Math.round(r.ms / 1000)}s · ${words.slice(0, 140)}`, record: file } as any);
    say(words);
  }

  // ---------------------------------------------------------------- JobSearch › Career Coach
  private async coach(j: Job) {
    const p = await tab.text(12000);
    if (!p.ok) { this.d.log?.(`  [coach] tab text failed: ${p.why}`); this.d.say("I couldn't read the job posting in the current tab."); return; }
    const jp = profile.judgePrompt(`${p.result.url}\n${p.result.title}\n${p.result.text}`, j.said, "Korean");
    if (!jp) { this.d.say("I couldn't read the applicant profile."); return; }
    const r = await oneShot({ model: MODEL.normal, system: COACH_SYSTEM, content: jp.prompt, maxTurns: 1, signal: j.abort.signal, timeoutMs: 240_000 });
    emit({ type: "model", text: `${MODEL.normal} (v2 Career Coach)`, ms: r.ms, tokens: { input: r.ctxLast, output: 0 }, ctx: { first: r.ctxFirst, last: r.ctxLast, total: r.readTotal, turns: r.turns } } as any);
    const said = clean(String(r.text ?? "").split("§")[0]);
    if (said) this.d.say(said);
    mem.log({ pack: "JobSearch", role: "Career Coach", url: p.result.url, source: "aide:judge", kind: "work", text: `Application assessment ${p.result.url} → ${said}` } as any);
  }

  // ---------------------------------------------------------------- any other pack › role: read the sources, answer
  private async worker(j: Job, s: { png?: string } | null, weight?: string) {
    const pk = mem.findPack(j.pack) as any;
    const repos = ((pk?.repos ?? []) as string[]).filter((d) => { try { return statSync(d).isDirectory(); } catch { return false; } });
    const content: any[] = [];
    if (s?.png) content.push({ type: "image", source: { type: "base64", media_type: "image/png", data: s.png } });
    content.push({ type: "text", text: `${ctx.journalTail(4)}\n\n[What the user said] ${j.said}` });
    const model = MODEL[weight ?? "normal"] ?? MODEL.normal;
    const r = await oneShot({ model, system: WORKER(ctx.packCard(pk?.name ?? j.pack, j.role), `${j.role}: ${ctx.roleCard(pk?.name ?? j.pack, j.role)}`, j.note),
      content, cwd: repos[0], addDirs: repos.slice(1), tools: "default",
      allowedTools: FREE_TOOLS, maxTurns: 60, signal: j.abort.signal, timeoutMs: 20 * 60_000 }); // 2026-11-24: free except payment; narrow later
    emit({ type: "model", text: `${model} (v2 ${j.pack}›${j.role})`, ms: r.ms, tokens: { input: r.ctxLast, output: 0 }, ctx: { first: r.ctxFirst, last: r.ctxLast, total: r.readTotal, turns: r.turns } } as any);
    const said = j.abort.signal.aborted ? "" : clean(r.text);
    if (said) this.d.say(said);
    const file = this.record(j, { job: j, said, calls: r.calls, model: { ms: r.ms, turns: r.turns, ctxLast: r.ctxLast, readTotal: r.readTotal } });
    mem.log({ pack: pk?.name ?? j.pack, role: j.role, source: "aide:v2", kind: "work", text: `"${j.said.slice(0, 80)}" → ${said.slice(0, 200) || "(no answer)"}`, record: file } as any);
  }
}
