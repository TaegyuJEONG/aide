// 기억의 문 (2026-12-07, 이유: 기억을 적을 때는 늘 높은 모델에게 확인한다. 이것도 코드로).
//   에이드가 기억을 새로 적는 길은 모두 여기를 지난다: remember 도구(cc · v2 · brain), edit_memory의 새 글, 지원서 답을 프로필에
//   정리하는 길. 부르는 쪽(메인·역할)의 판단이나 프롬프트에 맡기지 않는다. 적기 전에 Opus를 한 번 불러 정한다:
//     기억인가, 코드로 만들 동작 규칙인가(저장하지 않고 돌려준다) · 어느 서랍 · 한 줄 · 이미 있는 줄 · 대신하는 옛 줄
//   Opus를 못 부르면 서랍에 넣지 않고 대기함(me/memory-held.jsonl)에 두고 그렇게 알린다. 다음에 Opus가 답할 때 함께 처리한다.
//   모든 판단(원래 말, 바꾼 옛 줄 포함)은 me/memory-gate.jsonl에 한 줄씩 남는다.
//   사용자가 화면에서 손으로 고치거나 지우는 것은 여기를 지나지 않는다 (사용자 글 그대로).
//   시험: scripts/test-memory-gate.mts (다른 파일이 mem.retain이나 프로필 정리를 직접 부르면 실패한다).
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import * as P from "./aide-paths.js";
import * as mem from "./aide-memory.js";
import * as profile from "./profile.js";
import { act } from "./act.js";
import { emit } from "./events.js";
import { claudeJson } from "./claude.js";
import { L } from "./lang.mjs";

export const GATE_MODEL = "opus"; // 환경 변수로도 바꾸지 않는다: "무조건 오퍼스"
const TIMEOUT_MS = Number(process.env.VS_GATE_TIMEOUT_MS ?? 60_000);
const DRAIN = 3; // 한 번에 다시 묻는 대기 줄 수

export type Req = {
  /** 부른 쪽이 고른 서랍: '나', 팩 이름, '팩·역할'. 참고일 뿐이고 Opus가 정한다 */
  drawer: string;
  text: string;
  /** 사용자가 실제로 한 말 (있으면 Opus가 함께 읽는다) */
  said?: string;
  source: string;
  /** 있던 줄을 새 글로 고치기 (edit_memory) */
  edit?: { pack: string; index: number };
  /** 지원서에 답한 것 (프로필 정리) */
  answers?: Record<string, string>;
};
export type Verdict = { kind: "memory" | "code" | "same" | "skip"; pack: string; role: string; line: string; replaces: string[]; why: string };
export type Result = {
  status: "saved" | "code" | "same" | "skip" | "held" | "failed";
  /** 어느 서랍 */
  where: string;
  line: string;
  /** Opus 판단에 걸린 시간 */
  ms: number;
  /** 부른 도구에게 돌려주는 글 (도구 줄에 그대로 보인다) */
  text: string;
  /** 소리로 할 한 문장 (v2) */
  speak: string;
  replaced: string[];
  filed?: profile.Filed;
};
export type Deps = {
  ask?: (system: string, prompt: string, schema: object) => Promise<any>;
  file?: (text: string) => Promise<profile.Filed>;
  fileAnswers?: (a: Record<string, string>) => Promise<profile.Filed>;
};

const SCHEMA = {
  type: "object",
  properties: {
    kind: { type: "string", enum: ["memory", "code", "same", "skip"] },
    pack: { type: "string", description: "'나' 또는 있는 팩 이름" },
    role: { type: "string", description: "그 팩의 역할 이름. 팩 공통이거나 나면 빈 글" },
    line: { type: "string", description: "저장할 한 줄 (code면 코드로 만들 규칙 한 줄)" },
    replaces: { type: "array", items: { type: "string" }, description: "새 줄이 대신하는 기존 줄의 번호" },
    why: { type: "string", description: L("판단 이유, 쉬운 한국어 한 문장", "The reason, one sentence in plain English") },
  },
  required: ["kind", "pack", "role", "line", "replaces", "why"],
};

const SYSTEM = `너는 Aide(맥에서 말로 같이 일하는 동료 프로그램)의 기억을 적기 전에 검토하는 사람이야. 무언가를 기억에 남기려 한다. 판단해서 JSON으로만 답해.

kind
- "code": 기억(모델이 읽고 따르는 글)으로 두면 안 되고 프로그램 코드로 만들어야 하는 동작 규칙. 모델이 읽든 안 읽든, 어떤 판단을 하든 매번 똑같이 일어나야 하는 프로그램의 동작이야: 켜기·끄기·다시 켜기 때 할 일, 무슨 일이 생기면 자동으로 하는 일, 버튼·화면·소리의 동작, 어떤 모델이나 확인 단계를 반드시 거치게 하는 것, 절대 못 하게 막아야 하는 것. 사용자가 "코드로"라고 했으면 code.
- "memory": 모델이 읽고 상황에 맞게 판단해 따르면 되는 것: 사실, 결정과 이유, 취향, 정정, 역할이 일하는 순서나 방법.
- 에이드가 어떻게 말하고 움직이는지(말하는 법, 보고하는 법, 포인터·둘러보기 같은 화면 동작)는 어느 프로젝트에서든 "code"야: 메인 지시문이나 공통 규칙, 손·둘러보기 코드에 넣을 일이지 기억이 아니야.
- "same": 같은 뜻의 줄이 이미 있어 새로 적을 것이 없다.
- "skip": 오래 남길 것이 아니다 (인사, 한 번뿐인 지시, 질문, 그 지원서 한 곳에서만 쓰는 답).

pack, role (memory일 때 어느 서랍)
- 사용자에 대한 것(누구인지, 취향, 하루 루틴, 일하는 사정)으로 어느 프로젝트에서든 맞는 것: pack "나", role 빈 글.
- 한 프로젝트에만 맞는 사실·선호·결정: 그 팩, role 빈 글.
- 한 역할이 일하는 순서나 방법: 그 팩과 역할.
- 서랍 목록에 있는 이름만 써. 부른 쪽이 고른 서랍은 참고일 뿐이야.

line
- 한 줄. 사용자의 뜻 그대로, 짧게, 사용자가 쓴 언어로. 추측, 충고, 새 조건을 덧붙이지 마. 나중에 이 줄만 읽어도 알 수 있게.

replaces
- 새 줄이 바꾸거나 취소하거나 포함해서 더는 남아 있으면 안 되는 기존 줄의 번호(예: "myproject#2"). 고른 pack의 줄만. 확실하지 않으면 비워: 지워지는 줄이야.

why
- 쉬운 한국어 한 문장. same이면 어느 줄과 같은지 적어.`;

type Known = { ref: string; pack: string; text: string };
const isMe = (n: string) => !n || /^(나|me)$/i.test(n.trim());
const isJob = (n: string) => mem.findPack(n)?.id === "jobsearch" || /job\s*search|잡\s*서치|구직/i.test(n);
const split = (drawer: string) => { const [pack = "", role = ""] = String(drawer ?? "").split(/[·\/>›]/).map((x) => x.trim()); return { pack, role }; };

/** Opus에게 보이는 것: 서랍 목록과 지금 있는 줄 전부 */
function context(profileToo = true): { prompt: string; known: Known[] } {
  const packs = mem.packs().filter((p) => p.id !== "me"), known: Known[] = [], lines: string[] = [];
  const add = (id: string, name: string, ms: mem.Memory[]) => ms.forEach((m, i) => {
    known.push({ ref: `${id}#${i}`, pack: id, text: m.text });
    lines.push(`${id}#${i} [${[name, m.role].filter(Boolean).join(" · ")}] ${m.text}`);
  });
  add("me", "나", mem.pack("me")?.memories ?? []);
  for (const n of ((mem.me() as any).notes ?? []) as string[]) lines.push(`(고칠 수 없음) [나] ${n}`);
  for (const p of packs) add(p.id, p.name, p.memories);
  const job = profileToo && packs.some((p) => p.id === "jobsearch") ? profile.memory(true) : "";
  return {
    known,
    prompt: [
      `[서랍 목록]\n- 나\n${packs.map((p) => `- ${p.name}${p.aliases.length ? ` (별칭: ${p.aliases.join(", ")})` : ""}: ${p.summary ?? ""}${p.roles?.length ? ` · 역할: ${p.roles.join(", ")}` : ""}`).join("\n")}`,
      `[지금 있는 줄]\n${lines.join("\n") || "(없음)"}`,
      job ? `[지원자 프로필: JobSearch 서랍의 사실. 번호가 없어 replaces에 넣지 마: 바뀐 값은 프로필 정리가 바꿔 쓴다]\n${job.slice(0, 20_000)}` : "",
    ].filter(Boolean).join("\n\n"),
  };
}

const record = (row: Record<string, unknown>) => {
  try { const f = P.gateLog(); mkdirSync(dirname(f), { recursive: true }); appendFileSync(f, JSON.stringify({ at: new Date().toISOString(), ...row }) + "\n"); } catch {}
};

type Held = Req & { at: string; error: string };
export function held(): Held[] {
  const f = P.gateHeld();
  if (!existsSync(f)) return [];
  return readFileSync(f, "utf8").split("\n").flatMap((l) => { try { return l.trim() ? [JSON.parse(l) as Held] : []; } catch { return []; } });
}
function writeHeld(rows: Held[]) {
  const f = P.gateHeld();
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(f, rows.map((r) => JSON.stringify(r) + "\n").join(""));
}

const secs = (ms: number) => `${(ms / 1000).toFixed(1)}${L("초", "s")}`;
const q = (s: string, n = 200) => `"${s.length > n ? s.slice(0, n) + "…" : s}"`;

/** Opus의 답을 서랍에 맞춘다: 있는 팩·역할만. 부른 쪽이 새 팩 이름을 댄 때만 새 팩이 생긴다 (전과 같이) */
function drawerOf(v: Verdict, asked: { pack: string; role: string }) {
  const found = isMe(v.pack) ? null : mem.findPack(v.pack);
  if (isMe(v.pack)) return { pack: "me", name: "나", role: "" };
  const pack = found?.id ?? (isJob(v.pack) ? "jobsearch" : "");
  if (!pack) return isMe(asked.pack) ? { pack: "me", name: "나", role: "" } : { pack: asked.pack, name: asked.pack, role: asked.role };
  const role = (found?.roles ?? []).find((r) => r.toLowerCase() === v.role.trim().toLowerCase()) ?? "";
  return { pack, name: found?.name ?? "JobSearch", role };
}

/** 대신하는 옛 줄 빼기: Opus가 본 글 그대로인 줄만, 고른 팩 안에서만. 뺀 글은 memory-gate.jsonl에 남는다 */
function drop(pack: string, refs: string[], known: Known[], keep: string): string[] {
  const id = mem.findPack(pack)?.id ?? pack.toLowerCase();
  const gone = known.filter((k) => k.pack === id && refs.includes(k.ref) && k.text !== keep).map((k) => k.text);
  const p = gone.length ? mem.findPack(pack) : null;
  if (!p) return [];
  p.memories = p.memories.filter((m) => !gone.includes(m.text));
  mem.writePack(p);
  return gone;
}

const out = (status: Result["status"], where: string, line: string, ms: number, text: string, speak: string, more: Partial<Result> = {}): Result =>
  ({ status, where, line, ms, text, speak, replaced: [], ...more });

async function write(req: Req, v: Verdict, known: Known[], ms: number, deps: Deps): Promise<Result> {
  const asked = split(req.drawer), d = drawerOf(v, asked), line = v.line.replace(/\s+/g, " ").trim() || req.text;
  const head = `Opus 판단 (${secs(ms)})`, why = v.why.trim();
  let where = [d.name, d.role].filter(Boolean).join(" · ");
  if (v.kind === "code")
    return out("code", L("코드", "code"), line, ms,
      `${head}: 기억이 아니라 코드로 만들 동작 규칙이라 저장하지 않았어요.\n규칙: ${q(line)}\n이유: ${why}\n너(메인)는 그 일을 맡는 Coder에게 사용자 말 그대로 맡겨(에이드의 동작이면 Aide 프로젝트의 Coder). 사용자에게는 "기억이 아니라 코드로 넣을 일이라 코더에게 맡길게요"처럼 한 문장으로 말해. 역할이면 끝 보고에 적어. 같은 말을 remember로 다시 부르지 마.`,
      L("이건 기억이 아니라 코드로 넣을 일이라 저장하지 않았어요.", "I didn't save this: it belongs in code, not in memory."));
  if (v.kind === "same")
    return out("same", where, line, ms, `${head}: 같은 뜻이 이미 있어 저장하지 않았어요. ${why}\n사용자에게 한 문장으로 이미 적혀 있다고 말해.`, L("이미 적혀 있어요.", "That is already saved."));
  if (v.kind === "skip")
    return out("skip", where, line, ms, `${head}: 오래 남길 것이 아니라 저장하지 않았어요. ${why}\n사용자에게 한 문장으로 그렇게 말해.`, L("이건 따로 남기지 않았어요.", "I didn't keep this one."));

  let filed: profile.Filed | undefined, note = "", replaced: string[] = [];
  if (req.answers) {
    filed = await (deps.fileAnswers ?? profile.fileAnswers)(req.answers);
    where = L("지원자 프로필", "your applicant profile");
    if (filed.error && filed.filed === undefined) throw new Error(`프로필 정리 실패: ${filed.error}`);
  } else if (req.edit) {
    if (!mem.edit(req.edit.pack, req.edit.index, line)) return out("failed", where, line, ms, "그 기억을 못 찾았어요. recall로 pack과 index를 확인하세요.", L("그 기억을 못 찾았어요.", "I couldn't find that memory."));
    where = mem.findPack(req.edit.pack)?.name ?? req.edit.pack;
  } else if (d.pack === "jobsearch") {
    // 구직에 관한 것은 지원자 프로필로 (판단과 지원서가 같은 것을 읽는다). 칸 정리는 applicant.py가 한다
    filed = await (deps.file ?? profile.remember)(line).catch((e) => ({ error: String(e?.message ?? e) }));
    const failed = !!filed.error && filed.filed === undefined;
    if (failed || (filed.filed !== false && !filed.procedure && filed.durable === false)) {
      // 프로필에 들어가지 않았다: Opus는 남기라고 했으니 팩 메모로 남긴다 (말을 잃지 않는다)
      mem.retain("JobSearch", line, { role: d.role || undefined, source: failed ? "프로필 정리 실패: 메모로 남김" : req.source });
      note = failed ? " (프로필에 정리하지 못해 메모로 남겼어요)" : "";
    } else {
      where = filed.procedure ? `JobSearch · ${filed.procedure.role ?? L("공통", "shared")}` : L("JobSearch (지원자 프로필)", "JobSearch (applicant profile)");
      if (filed.filed === false) note = " (프로필 칸에 아직 정리 전, 그대로 읽혀요)";
    }
    replaced = drop("jobsearch", v.replaces, known, line);
  } else {
    const r = mem.retain(d.pack, line, { role: d.role || undefined, source: req.source });
    if (d.pack !== "me") where = r.drawer;
    replaced = drop(d.pack, v.replaces, known, line);
  }
  const old = replaced.length ? `\n바꾼 옛 줄: ${replaced.map((t) => q(t, 120)).join(", ")}` : "";
  return out("saved", where, line, ms, `${head}: ${where}에 기억했어요${note}.\n적은 줄: ${q(line)}${old}\n사용자에게 어디에 적었는지 한 문장으로 말해.`,
    L(`${where}에 기억했어요.`, `Saved to ${where === "나" ? "your personal notes" : where}.`), { replaced, filed });
}

async function once(req: Req, deps: Deps): Promise<Result> {
  const t0 = Date.now(), { prompt, known } = context();
  const ask = deps.ask ?? ((s: string, p: string, sc: object) => claudeJson(s, p, sc, GATE_MODEL, TIMEOUT_MS));
  let ms = 0;
  try {
    const v = (await ask(SYSTEM, [
      prompt,
      `[남기려는 것]\n부른 쪽이 고른 서랍: ${req.drawer || "(없음)"}\n글: ${req.text}`,
      req.said && req.said !== req.text ? `사용자가 방금 한 말: ${req.said}` : "",
      req.answers ? "이것은 지원서 칸에 사용자가 답한 것이야. 다른 지원서나 공고 판단에도 쓸 사실·선호가 있으면 memory(pack JobSearch), 없으면 skip." : "",
      req.edit ? "이것은 있던 줄을 이 글로 고치는 것이야. replaces는 비워." : "",
    ].filter(Boolean).join("\n\n"), SCHEMA)) as Partial<Verdict>;
    ms = Date.now() - t0;
    if (!v || !["memory", "code", "same", "skip"].includes(String(v.kind))) throw new Error("Opus의 답을 읽지 못했어요");
    const verdict: Verdict = { kind: v.kind!, pack: String(v.pack ?? ""), role: String(v.role ?? ""), line: String(v.line ?? ""), replaces: Array.isArray(v.replaces) ? v.replaces.map(String) : [], why: String(v.why ?? "") };
    const r = await write(req, verdict, known, ms, deps);
    record({ status: r.status, ms, source: req.source, asked: req.drawer, text: req.text, verdict, where: r.where, replaced: r.replaced });
    return r;
  } catch (e: any) {
    ms ||= Date.now() - t0;
    const error = String(e?.message ?? e).replace(/\s+/g, " ").slice(0, 160);
    record({ status: "held", ms, source: req.source, asked: req.drawer, text: req.text, error });
    return out("held", L("대기함", "the waiting list"), req.text, ms,
      `Opus 확인을 못 해서(${secs(ms)}, ${error}) 아직 기억에 넣지 않았어요. 대기함에 뒀고, 다음에 기억할 때 함께 다시 물어요.\n말: ${q(req.text)}\n사용자에게 "지금은 확인을 못 해서 대기함에 뒀어요"라고 한 문장으로 말해.`,
      L("지금은 확인을 못 해서 대기함에 뒀어요.", "I couldn't check it just now, so it is waiting in the queue."));
  }
}

const TITLE: Record<Result["status"], (r: Result) => string> = {
  saved: (r) => L(`기억함 · ${r.where}`, `Saved · ${r.where}`), code: () => L("저장 안 함 · 코드로 넣을 일", "Not saved · belongs in code"), same: () => L("저장 안 함 · 이미 있음", "Not saved · already there"),
  skip: () => L("저장 안 함 · 남길 것 아님", "Not saved · nothing to keep"), held: () => L("대기함 · Opus 확인 못 함", "Waiting · Opus could not check"), failed: () => L("기억하지 못함", "Not saved"),
};

async function shown(req: Req, deps: Deps): Promise<Result> {
  const cut = req.text.replace(/\s+/g, " ").slice(0, 40);
  const chip = act(`${L("Opus에게 확인 중", "Checking with Opus")}: ${cut}`, { icon: "sf:brain", details: [req.text.slice(0, 200)] });
  const r = await once(req, deps);
  const title = `${TITLE[r.status](r)} (Opus ${secs(r.ms)})`;
  (r.status === "held" || r.status === "failed" ? chip.fail : chip.done)(title, [r.line.slice(0, 200), ...r.replaced.map((t) => `${L("바꾼 옛 줄", "Replaced line")}: ${t.slice(0, 120)}`)]);
  if (r.status === "saved") emit({ type: "memory", title: L(`기억함 · ${r.where}`, `Saved · ${r.where}`), text: `${r.where}: ${r.line}`, count: 1, notes: [{ pack: r.where, index: -1, text: r.line, role: null }] } as any);
  return r;
}

let line: Promise<unknown> = Promise.resolve(); // 한 번에 하나: 다음 판단이 방금 적은 줄을 본다

/** 기억 남기기의 유일한 문. 대기하던 말이 있으면 Opus가 답한 김에 함께 처리하고 결과를 덧붙인다. */
export function keep(req: Req, deps: Deps = {}): Promise<Result> {
  const job = line.then(async () => {
    const waiting = held();
    const r = await shown(req, deps);
    if (r.status === "held") { writeHeld([...waiting, { ...req, edit: undefined, at: new Date().toISOString(), error: r.text.split("\n")[0] }]); return r; }
    const again: string[] = [];
    for (const h of waiting.slice(0, DRAIN)) {
      const x = await shown(h, deps);
      if (x.status === "held") break; // 다시 안 되면 그대로 둔다
      writeHeld(held().filter((y) => !(y.at === h.at && y.text === h.text)));
      again.push(`- ${x.text.split("\n")[0]} 말: ${q(h.text, 120)}${x.status === "code" ? " (이것도 Coder에게 맡길 일)" : ""}`);
    }
    return again.length ? { ...r, text: `${r.text}\n대기하던 말도 처리했어요:\n${again.join("\n")}` } : r;
  });
  line = job.catch(() => {});
  return job;
}

// ── 옮겨 오기 갈래 (2026-12-09, 15장): Claude Code 지침(CLAUDE.md·AGENTS.md)의 바뀐 문단에서 에이드에도 필요한 줄만 고른다.
//   서랍에 적지 않는다: 제안으로 돌려주고 사용자가 커맨드 센터에서 받는다 (instr-sources.ts, command-center cc/instr.py).
//   위 문의 "code" 판단은 쓰지 않는다: 지침은 사람이 Claude Code에게 적은 글이라 이 갈래의 기준으로 거른다.
export type InstrUnit = { h: string; text: string; head?: string };
export type InstrReq = {
  /** 지침 파일 자리 */
  file: string;
  /** 'me'면 전역 CLAUDE.md ('나'로), 아니면 그 저장소를 쓰는 프로젝트들 */
  dest: "me" | { id: string; name: string }[];
  added: InstrUnit[];
  removed: InstrUnit[];
  /** 사라진 문단에서 옮겨 와 아직 출처가 달린 에이드 줄 */
  lines: { id: string; pack: string; text: string; h: string }[];
};
export type InstrItem = { kind: "add" | "update" | "delete"; unit: string; target: string; pack: string; line: string; why: string };

const INSTR_SCHEMA = {
  type: "object",
  properties: {
    items: {
      type: "array",
      items: {
        type: "object",
        properties: {
          kind: { type: "string", enum: ["add", "update", "delete"] },
          unit: { type: "string", description: "새 문단의 지문 (add·update). delete면 빈 글" },
          target: { type: "string", description: "고치거나 지울 에이드 줄의 번호 (update·delete). add면 빈 글" },
          pack: { type: "string", description: "'나' 또는 주어진 프로젝트 이름" },
          line: { type: "string", description: "에이드 기억에 들어갈 한 줄 (delete면 빈 글)" },
          why: { type: "string", description: L("쉬운 한국어 한 문장", "One sentence in plain English") },
        },
        required: ["kind", "unit", "target", "pack", "line", "why"],
      },
    },
  },
  required: ["items"],
};

const INSTR_SYSTEM = `너는 Aide(맥에서 말로 같이 일하는 동료 프로그램)의 기억을 정리하는 사람이야. 사용자가 Claude Code에게 적어 둔 지침 파일(CLAUDE.md, AGENTS.md)이 바뀌었어. 바뀐 문단에서 에이드에도 필요한 것만 골라 에이드 기억 줄로 제안해. JSON으로만 답해.

에이드는 짧게 말로 답하는 메인과, 프로젝트 일을 맡는 역할들로 돼. 코드를 고치는 역할은 저장소 지침 원본을 따로 그대로 받아.

고를 것 (add)
- 사용자에 대한 사실, 취향, 일하는 사정 / 프로젝트의 사실, 결정과 이유, 말할 때나 계획할 때도 맞는 선호.
버릴 것 (아무것도 내지 마)
- 코드를 고칠 때만 쓰는 규칙: 빌드·시험 명령, 코드 꼴, 파일 구조, 커밋·브랜치 방식, 화면 문구를 코드에 넣는 법.
- 에이드의 말하기와 안 맞는 것: 긴 글, 마크다운 꼴, 이모지 같은 출력 형식.
- 에이드가 어떻게 말하고 움직이는지(그건 에이드 코드에 둘 일).
- [지금 있는 줄]에 이미 같은 뜻이 있는 것.
대부분 버려도 돼. 확실히 필요한 것만.

pack
- 전역 지침이면 "나"(사용자에 대한 것만, 아니면 버려).
- 저장소 지침이면 주어진 프로젝트 이름 가운데 하나.

line
- 한국어 한 줄. 이름, 명령, 코드 낱말은 그대로. 원문의 뜻만, 덧붙이지 마. 나중에 이 줄만 읽어도 알 수 있게.

[사라진 문단에서 온 에이드 줄]이 있으면 줄마다 하나:
- 새 문단에 같은 것이 바뀌어 있으면 update (unit에 그 새 문단의 지문, target에 그 줄 번호, line에 새 줄).
- 더는 없으면 delete (target에 그 줄 번호).

why: 쉬운 한국어 한 문장.`;

/** 바뀐 지침 문단 → 제안할 줄들 (Opus). 모델을 못 부르면 throw: 부른 쪽은 지문을 바꾸지 않고 다음에 다시 본다. */
export async function fromInstructions(req: InstrReq, deps: Pick<Deps, "ask"> = {}): Promise<InstrItem[]> {
  const t0 = Date.now(), { prompt } = context(false);
  const ask = deps.ask ?? ((s: string, p: string, sc: object) => claudeJson(s, p, sc, GATE_MODEL, TIMEOUT_MS));
  const dest = req.dest === "me" ? "전역 지침 (~/.claude/CLAUDE.md): 갈 곳은 '나'뿐" : `저장소 지침: 갈 곳은 ${req.dest.map((d) => `"${d.name}"`).join(", ")} 가운데 하나의 공통`;
  const unit = (u: InstrUnit) => `- 지문 ${u.h}${u.head ? ` (제목: ${u.head})` : ""}\n${u.text.slice(0, 3000)}`;
  try {
    const v = await ask(INSTR_SYSTEM, [
      prompt,
      `[지침 파일] ${req.file}\n${dest}`,
      `[새 문단]\n${req.added.map(unit).join("\n") || "(없음)"}`,
      req.removed.length ? `[사라진 문단]\n${req.removed.map(unit).join("\n")}` : "",
      req.lines.length ? `[사라진 문단에서 온 에이드 줄]\n${req.lines.map((l) => `${l.id} (지문 ${l.h}) ${l.text}`).join("\n")}` : "",
    ].filter(Boolean).join("\n\n"), INSTR_SCHEMA);
    if (!v || !Array.isArray(v.items)) throw new Error("Opus의 답을 읽지 못했어요");
    const items: InstrItem[] = v.items.filter((x: any) => ["add", "update", "delete"].includes(x?.kind)).map((x: any) => ({
      kind: x.kind, unit: String(x.unit ?? ""), target: String(x.target ?? ""), pack: String(x.pack ?? ""), line: String(x.line ?? "").replace(/\s+/g, " ").trim(), why: String(x.why ?? ""),
    }));
    record({ status: "instr", ms: Date.now() - t0, source: "Claude Code 지침", file: req.file, added: req.added.length, removed: req.removed.length, items });
    return items;
  } catch (e: any) {
    record({ status: "instr-held", ms: Date.now() - t0, source: "Claude Code 지침", file: req.file, error: String(e?.message ?? e).slice(0, 160) });
    throw e;
  }
}

/** 지원서의 빈 칸에 사용자가 준 답: 같은 질문에 다시 쓸 답은 바로 저장하고, 프로필에 정리(=기억)하기 전에 Opus를 거친다. */
export function answered(answers: Record<string, string>, deps: Deps = {}): Promise<profile.Filed> {
  if (!deps.fileAnswers) profile.saveAnswers(answers); // 다음 채우기가 곧 읽는다
  const text = Object.entries(answers).map(([k, v]) => `Q: ${k}\nA: ${v}`).join("\n");
  const job = keep({ drawer: "JobSearch", text, answers, source: "지원서 답" }, deps).then((r): profile.Filed =>
    r.filed ?? { saved: Object.keys(answers).length, changed: [], error: r.status === "held" ? L("Opus 확인을 못 해 대기함에 뒀어요", "Opus could not check it, so it is in the waiting list") : null });
  profile.until(job); // 판단·지원서는 이 정리가 끝난 뒤에 프로필을 읽는다
  return job;
}
