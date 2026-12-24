// '지원할까?' fast path (design decision): the words are clear enough that code hands them straight to the
// JobSearch Career Coach's judging skill. No main-session decision (new_work ~3-4 s), no new process for it (~5 s),
// no hand-off to a subagent (~4 s), no Gmail search. Code first settles what needs no model (command-center
// aide/applicant.py judge_fast: applied before, per Command Center; a language the user does not work in, language filter),
// then one model call on the judging slice, spoken sentence by sentence as it streams.
// Measured input: aide/judgeeval/RESULTS.md variant S (70/78 right, first word 6.3 s median).
import { isEn } from "../lang.mjs";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { emit } from "../events.js";
import { act } from "../act.js";
import * as floor from "../floor.js";
import * as mem from "../aide-memory.js";
import * as profile from "../profile.js";
import { CLAUDE_BIN } from "../claude.js";
import * as loaded from "./loaded.js";
import * as coach from "./coach-boxes.js";
// @ts-ignore plain ESM shared with the tool scripts
import * as tab from "../v2/tab.mjs";
import { L } from "../lang.mjs";

const MODEL = process.env.VS_ROLE_MODEL ?? "sonnet";
let triggers: RegExp[] | null = null;

/** Is this utterance the judging skill's own words ("지원할까?")? Pure code, well under a millisecond. */
export function isJudgeAsk(text: string): boolean {
  if (process.env.VS_JUDGE_FAST === "0") return false;
  triggers ??= profile.skillTriggers("judge");
  const t = text.trim();
  return triggers.some((r) => r.test(t));
}

/** The posting the judging skill last asked "지원할까요?" about: a bare "응" right after it means "지원하자" for that posting. */
/** the posting whose "지원할까요?" the user heard: a bare yes to it is "지원하자" for it (cc/main.ts hear, cc/apply.ts) */
export type Judged = { url: string; title: string; ask: string; said: string };

let running: ChildProcess | null = null;
let stopped = false;
/** "멈춰": the judging call stops, and nothing more of it is said. */
export function stopJudge(): boolean {
  if (!running) return false;
  stopped = true;
  try { running.kill(); } catch {}
  running = null;
  return true;
}

const L2 = (s: string) => s;
/** told to the judging call when the picture comes with the text */
export const LOOK_RULE = `사용자가 말을 시작한 순간의 화면 사진이 함께 와. 판단 전에 사진과 받은 공고 글을 견줘 봐. 사진에는 공고 본문이 보이는데 받은 글에 그 내용이 없거나, 페이지가 아직 로딩 중이거나(빈 화면, 로딩 표시), 로그인·캡차가 본문을 가리고 있으면 판단하지 말고 정확히 "LOOK: <무엇이 다른지 한 줄>"로만 답해. 글이 짧아도 사진과 같으면 그대로 판단해.`;
const SENTENCE_END = /([.?!。？！])\s+/; // only with a space after: "2.5배" is not two sentences
// the first sentence also goes at its first comma ("추천해요,"): its sound is ready in under a second (2026-12-02)
const FIRST_CUT = /([,，])\s+/;

/** -> what the main session should know afterwards (for "응, 지원하자"), or null when this is not a posting (the main takes it). */
/** What the user saw when they spoke (the main's press-time picture and page), shared so the screen is read once. */
export type Seen = Promise<[{ png?: string } | null, { url?: string; title?: string; text?: string; rung?: string } | null]>;
/** The judge did not judge: the picture and the text it got do not match (a frame not read, still loading, a login wall).
 *  The main takes the words with this note and climbs (the Coach with look, then the ladder). */
export type Back = { back: string };

export async function judge(text: string, say: (t: string, by?: string) => void, log?: (l: string) => void, seen?: Seen): Promise<string | Back | null> {
  const t0 = Date.now();
  const task = `judge-${t0}`;
  emit({ type: "turn", text }); emit({ type: "heard", text }); // the clock starts when the words arrive (the main does not emit them again)
  const [shot, pg] = seen ? await seen.catch(() => [null, null] as [null, null]) : [null, null];
  let p: any;
  if (pg?.url && pg.text) p = { ok: true, result: { url: pg.url, title: pg.title ?? "", text: pg.text } }; // the press-time read (look.ts)
  else p = await tab.text(30000);
  const readMs = Date.now() - t0;
  if (!p.ok) return null;
  const page = `${p.result.url}\n${p.result.title}\n${p.result.text}`;
  const r = profile.judgeFast(page, text, isEn() ? "English" : "한국어");
  const checkMs = Date.now() - t0 - readMs;
  if (!r || r.not_posting) { log?.(`  (판단 빠른 길: ${r?.why ?? "프로필을 못 읽음"}, 메인으로 넘김)`); return null; }
  const title = String(p.result.title ?? "").slice(0, 60);
  coach.note(task, p.result.url); // "지원하자" for this posting closes this box (cc/main.ts closeCoach)
  const chip = act(`Career Coach · ${title}`, { icon: "sf:person.fill", key: `role-${task}` });
  emit({ type: "role", text: "JobSearch · Career Coach", pack: "JobSearch", role: "Career Coach", model: MODEL, task, title: L(`${title} 지원 판단`, `Should you apply: ${title}`), gather: false } as any);
  emit({ type: "tool", tool: "read_posting", args: { ask: text }, text: L("Career Coach: 공고 읽기", "Career Coach: read posting"), role: "Career Coach", task, label: L("공고 읽기", "Read posting"), icon: "sf:doc.text", ms: readMs } as any);
  const checks: string[] = [];
  if (r.checks?.applied?.length) checks.push(L("지원 이력", "past applications"));
  if (r.checks?.language) checks.push(L("언어", "language"));
  if (checks.length || r.say) emit({ type: "tool", tool: "judge_checks", args: r.checks ?? {}, text: `Career Coach: ${L("코드로 확인", "checked by code")} (${checks.join(", ") || L("걸린 것 없음", "nothing found")})`, role: "Career Coach", task, label: `${L("코드 확인", "Code check")}: ${checks.join(", ") || L("통과", "passed")}`, icon: "sf:checklist" } as any);

  if (!r.say) loaded.show(loaded.profileParts(`${r.system ?? ""}\n${r.prompt ?? ""}`), { role: "Career Coach", task }); // what the one model call is given (D44)

  let said = "", firstSaid: number | null = null;
  stopped = false;
  const speak = (s: string) => { s = s.trim(); if (!s || stopped) return; firstSaid ??= Date.now() - t0; said = said ? `${said} ${s}` : s; say(s, task); emit({ type: "role_words", task, text: said } as any); };
  let firstMs: number | null = null, tokens: any = null, ok = true;
  if (r.say) {
    speak(r.say);
    firstMs = Date.now() - t0;
  } else {
    if (r.lead) speak(r.lead);
    const cwd = join(mem.AIDE_HOME(), "work", "llm-neutral");
    mkdirSync(cwd, { recursive: true });
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE_|CLAUDECODE)/.test(k))) as Record<string, string>;
    // the picture goes with the text: the model checks one against the other (2026-12-04, the law: what a person sees, Aide reads)
    const system = String(r.system ?? "") + (shot?.png ? `\n\n${LOOK_RULE}` : "");
    const args = ["-p", "--model", MODEL, "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--system-prompt", system,
      ...(shot?.png ? ["--input-format", "stream-json"] : []),
      "--tools", "", "--setting-sources", "", "--strict-mcp-config", "--no-session-persistence", "--max-turns", "1",
      // low effort: same right answers on the 26 postings (44 vs 45 of 52), first word 4.2 s vs 5.6 s, p90 5.4 vs 8.9 (judgeeval, 2026-11-27)
      "--effort", process.env.VS_JUDGE_EFFORT ?? "low"];
    const child = spawn(CLAUDE_BIN, args, { cwd, env: { ...env, CLAUDE_CODE_ENTRYPOINT: "aide" }, stdio: ["pipe", "pipe", "pipe"] });
    running = child;
    child.stdin!.on("error", () => {});
    if (shot?.png) child.stdin!.end(JSON.stringify({ type: "user", message: { role: "user", content: [
      { type: "image", source: { type: "base64", media_type: "image/png", data: shot.png } },
      { type: "text", text: `[위 사진: 사용자가 말을 시작한 순간의 화면]\n${String(r.prompt ?? "")}` }] } }) + "\n");
    else child.stdin!.end(String(r.prompt ?? ""));
    let buf = "", whole = "";
    const done = new Promise<void>((resolve) => {
      let rest = "";
      child.stdout!.on("data", (d) => {
        rest += d;
        let i: number;
        while ((i = rest.indexOf("\n")) >= 0) {
          const line = rest.slice(0, i); rest = rest.slice(i + 1);
          let e: any; try { e = JSON.parse(line); } catch { continue; }
          if (e.type === "stream_event" && e.event?.type === "content_block_delta" && e.event.delta?.type === "text_delta") {
            firstMs ??= Date.now() - t0;
            buf += e.event.delta.text; whole += e.event.delta.text;
            const w0 = whole.trimStart();
            if (w0.startsWith("LOOK") || "LOOK:".startsWith(w0)) continue; // not judging: nothing is said
            let m: RegExpExecArray | null;
            if (!said) { // nothing spoken yet: the first comma is enough
              const c = FIRST_CUT.exec(buf), e2 = SENTENCE_END.exec(buf);
              if (c && c.index >= 1 && c.index <= 60 && (!e2 || c.index < e2.index)) { speak(buf.slice(0, c.index + 1)); buf = buf.slice(c.index + c[0].length); }
            }
            while ((m = SENTENCE_END.exec(buf))) { speak(buf.slice(0, m.index + 1)); buf = buf.slice(m.index + m[0].length); }
          } else if (e.type === "result") { tokens = e.usage ?? null; if (e.is_error) ok = false; if (!whole && e.result) buf = String(e.result); }
        }
      });
      child.on("close", (code) => { if (code && !whole) ok = false; resolve(); });
      child.on("error", () => { ok = false; resolve(); });
    });
    await done;
    if (running === child) running = null;
    const lookWhy = /^\s*LOOK:?\s*(.*)/s.exec(whole)?.[1]?.trim();
    if (lookWhy !== undefined) {
      chip.fail(L2("Career Coach · 화면과 받은 글이 달라 다시 봐요"));
      emit({ type: "role_end", task, status: "failed" } as any);
      emit({ type: "done", text: L(`판단 빠른 길: 화면과 달라 넘김 (${lookWhy.slice(0, 80)})`, `Posting check: the screen differs, handed on (${lookWhy.slice(0, 80)})`) });
      log?.(`  (판단 빠른 길: 화면과 받은 글이 달라 판단하지 않음: ${lookWhy})`);
      return { back: `[판단 빠른 길이 판단하지 않았어] 사용자: "${text}" · 탭: ${p.result.title} · ${p.result.url}\n화면 사진과 받은 글이 달랐어: ${lookWhy}\nCareer Coach에게 맡겨서 look으로 화면을 다시 보고 판단하게 해. 그래도 안 보이면 사다리를 타. 로그인·캡차·권한처럼 사용자만 할 수 있는 것이면 그것만 한 문장으로 부탁해.` };
    }
    if (buf.trim()) speak(buf);
  }
  const sec = Math.round((Date.now() - t0) / 1000);
  if (stopped) ok = false;
  if (ok && said) chip.done(`Career Coach · ${sec}${L("초", "s")}`); else chip.fail(`Career Coach · ${ok ? L("멈춤", "stopped") : L("실패", "failed")}`);
  emit({ type: "role_end", task, status: ok && said ? "completed" : "failed" } as any);
  emit({ type: "model", text: `${MODEL} (${L("판단 빠른 길", "fast check")})`, ms: Date.now() - t0, firstMs, tokens: tokens ? { input: (tokens.input_tokens ?? 0) + (tokens.cache_read_input_tokens ?? 0) + (tokens.cache_creation_input_tokens ?? 0), output: tokens.output_tokens } : undefined } as any);
  emit({ type: "done", text: L(`판단 빠른 길 끝 (탭 ${readMs}ms · 코드 확인 ${checkMs}ms · 첫 글자 ${firstMs ?? -1}ms · 첫 문장 ${firstSaid ?? -1}ms · ${Date.now() - t0}ms)`, `Posting check ended (tab ${readMs}ms · code check ${checkMs}ms · first letter ${firstMs ?? -1}ms · first sentence ${firstSaid ?? -1}ms · ${Date.now() - t0}ms)`) });
  if (!said) return `[Aide가 세션 밖에서 바로 처리한 일] 사용자: "${text}" · 탭: ${p.result.title} · ${p.result.url}\nCareer Coach 판단이 끝나지 못했어요.`;
  // the Coach asks the user (it ends on its question): that is the question the user hears now (src/floor.ts)
  if (r.verdict !== "applied" && /[?？]\s*$/.test(said)) {
    const data: Judged = { url: p.result.url, title: String(p.result.title ?? ""), ask: text, said };
    floor.asked({ id: task, kind: "judge", text: said.split(/(?<=[.!?？])\s+/).pop() ?? said, who: "Career Coach", by: task, data });
  }
  // Command Center's Job Apply reads this line as a judgement (services/jobapply/provider.py, source aide:judge)
  mem.log({ pack: "JobSearch", role: "Career Coach", url: p.result.url, title: p.result.title, source: "aide:judge", kind: "judge", text: `"${text}" → ${said}` } as any);
  return `[Aide가 세션 밖에서 바로 처리한 일: '지원할까?'는 코드가 Career Coach의 판단 스킬로 바로 넘겼어] 사용자: "${text}" · 탭: ${p.result.title} · ${p.result.url}\nCareer Coach가 사용자에게 한 말: ${said}`;
}
