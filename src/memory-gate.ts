// The memory gate (2026-12-07, reason: whenever a memory is written, always check with the higher model. This too in code).
//   Every path by which Aide writes a new memory passes through here: the remember tool (cc · v2 · brain), the new text of edit_memory, and the path that
//   files application answers into the profile. It is not left to the judgment or prompt of the caller (main or role). Before writing, Opus is called once to decide:
//     is it a memory, or a behavior rule to be built in code (not saved, returned) · which drawer · one line · whether the line already exists · which old line it replaces
//   If Opus cannot be called, it is not put in a drawer but placed in the waiting box (me/memory-held.jsonl), and that is reported. It is processed along with the next one when Opus answers.
//   Every judgment (including the original words and the replaced old line) is kept as one line each in me/memory-gate.jsonl.
//   What the user edits or deletes by hand on screen does not pass through here (the user's text as is).
//   Test: scripts/test-memory-gate.mts (fails if another file calls mem.retain or profile filing directly).
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import * as P from "./aide-paths.js";
import * as mem from "./aide-memory.js";
import * as profile from "./profile.js";
import { act } from "./act.js";
import { emit } from "./events.js";
import { claudeJson } from "./claude.js";
import { L } from "./lang.mjs";

export const GATE_MODEL = "opus"; // Not changed even by environment variables: "Opus, no matter what"
const TIMEOUT_MS = Number(process.env.VS_GATE_TIMEOUT_MS ?? 60_000);
const DRAIN = 3; // Number of waiting lines asked again at once

export type Req = {
  /** The drawer the caller picked: '나' (me), a pack name, 'pack·role'. Only a reference; Opus decides */
  drawer: string;
  text: string;
  /** What the user actually said (if present, Opus reads it too) */
  said?: string;
  source: string;
  /** Changing an existing line to new text (edit_memory) */
  edit?: { pack: string; index: number };
  /** What was answered on an application (profile filing) */
  answers?: Record<string, string>;
};
export type Verdict = { kind: "memory" | "code" | "same" | "skip"; pack: string; role: string; line: string; replaces: string[]; why: string };
export type Result = {
  status: "saved" | "code" | "same" | "skip" | "held" | "failed";
  /** Which drawer */
  where: string;
  line: string;
  /** Time taken for Opus's judgment */
  ms: number;
  /** Text returned to the calling tool (shown as is in the tool line) */
  text: string;
  /** One sentence to be said aloud (v2) */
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
    pack: { type: "string", description: "'나' (the user) or the name of an existing pack" },
    role: { type: "string", description: "The role name within that pack. Empty string if it is shared by the whole pack or the pack is 나" },
    line: { type: "string", description: "The one line to save (if code, the one-line rule to build into code)" },
    replaces: { type: "array", items: { type: "string" }, description: "Numbers of the existing lines that the new line replaces" },
    why: { type: "string", description: L("판단 이유, 쉬운 한국어 한 문장", "The reason, one sentence in plain English") },
  },
  required: ["kind", "pack", "role", "line", "replaces", "why"],
};

const SYSTEM = `You are the one who reviews things before they are written into the memory of Aide (a coworker program on the Mac that you work with by voice). Something is about to be saved to memory. Judge it and answer only in JSON.

kind
- "code": a behavior rule that must not be left as memory (text the model reads and follows) and has to be built into program code. It is program behavior that must happen the same way every time, whether or not the model reads it and whatever it decides: what to do on turning on, turning off, or restarting, things done automatically when something happens, the behavior of buttons, screen, or sound, forcing a certain model or check step to be gone through, things that must absolutely be blocked. If the user said "in code", it is code.
- "memory": something the model can read and follow using judgment for the situation: facts, decisions and their reasons, preferences, corrections, the order or method in which a role works.
- How Aide talks and moves (way of speaking, way of reporting, on-screen behavior such as the pointer or looking around) is "code" in any project: it belongs in the main instructions or common rules, or in the hands and look-around code, not in memory.
- "same": a line with the same meaning already exists, so there is nothing new to write.
- "skip": not something to keep long term (a greeting, a one-time instruction, a question, an answer used only in that one job application).

pack, role (which drawer, when it is memory)
- Anything about the user (who they are, preferences, daily routine, work circumstances) that holds in any project: pack "나", role empty string.
- A fact, preference, or decision that holds for only one project: that pack, role empty string.
- The order or method in which one role works: that pack and role.
- Use only names that are in the drawer list. The drawer the caller picked is only a hint.

line
- One line. The user's meaning as is, short, in the language the user used. Do not add guesses, advice, or new conditions. It must be understandable later by reading this line alone.

replaces
- Numbers of the existing lines (e.g. "myproject#2") that the new line changes, cancels, or includes, so that they must no longer remain. Only lines of the chosen pack. If unsure, leave it empty: these lines get deleted.

why
- One sentence in plain Korean. If same, state which line it matches.`;

type Known = { ref: string; pack: string; text: string };
const isMe = (n: string) => !n || /^(나|me)$/i.test(n.trim());
const isJob = (n: string) => mem.findPack(n)?.id === "jobsearch" || /job\s*search|잡\s*서치|구직/i.test(n);
const split = (drawer: string) => { const [pack = "", role = ""] = String(drawer ?? "").split(/[·\/>›]/).map((x) => x.trim()); return { pack, role }; };

/** What Opus sees: the list of drawers and all the current lines */
function context(profileToo = true): { prompt: string; known: Known[] } {
  const packs = mem.packs().filter((p) => p.id !== "me"), known: Known[] = [], lines: string[] = [];
  const add = (id: string, name: string, ms: mem.Memory[]) => ms.forEach((m, i) => {
    known.push({ ref: `${id}#${i}`, pack: id, text: m.text });
    lines.push(`${id}#${i} [${[name, m.role].filter(Boolean).join(" · ")}] ${m.text}`);
  });
  add("me", "나", mem.pack("me")?.memories ?? []);
  for (const n of ((mem.me() as any).notes ?? []) as string[]) lines.push(`(cannot be edited) [나] ${n}`);
  for (const p of packs) add(p.id, p.name, p.memories);
  const job = profileToo && packs.some((p) => p.id === "jobsearch") ? profile.memory(true) : "";
  return {
    known,
    prompt: [
      `[Drawer list]\n- 나\n${packs.map((p) => `- ${p.name}${p.aliases.length ? ` (aliases: ${p.aliases.join(", ")})` : ""}: ${p.summary ?? ""}${p.roles?.length ? ` · roles: ${p.roles.join(", ")}` : ""}`).join("\n")}`,
      `[Current lines]\n${lines.join("\n") || "(none)"}`,
      job ? `[Applicant profile: facts in the JobSearch drawer. They have no numbers, so do not put them in replaces: changed values are rewritten by profile filing]\n${job.slice(0, 20_000)}` : "",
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

/** Fits Opus's answer to a drawer: only existing packs and roles. A new pack is created only when the caller gives a new pack name (as before) */
function drawerOf(v: Verdict, asked: { pack: string; role: string }) {
  const found = isMe(v.pack) ? null : mem.findPack(v.pack);
  if (isMe(v.pack)) return { pack: "me", name: "나", role: "" };
  const pack = found?.id ?? (isJob(v.pack) ? "jobsearch" : "");
  if (!pack) return isMe(asked.pack) ? { pack: "me", name: "나", role: "" } : { pack: asked.pack, name: asked.pack, role: asked.role };
  const role = (found?.roles ?? []).find((r) => r.toLowerCase() === v.role.trim().toLowerCase()) ?? "";
  return { pack, name: found?.name ?? "JobSearch", role };
}

/** Removing replaced old lines: only lines whose text is exactly as Opus saw it, and only within the chosen pack. The removed text stays in memory-gate.jsonl */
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
  const head = `Opus verdict (${secs(ms)})`, why = v.why.trim();
  let where = [d.name, d.role].filter(Boolean).join(" · ");
  if (v.kind === "code")
    return out("code", L("코드", "code"), line, ms,
      `${head}: not saved, because this is a behavior rule to be built in code, not a memory.\nRule: ${q(line)}\nReason: ${why}\nYou (main): hand it to the Coder in charge of that work, in the user's own words (if it is Aide's behavior, the Coder of the Aide project). Tell the user in one sentence, such as "This belongs in code, not in memory, so I'll hand it to the coder." If you are a role, write it in your final report. Do not call remember again with the same words.`,
      L("이건 기억이 아니라 코드로 넣을 일이라 저장하지 않았어요.", "I didn't save this: it belongs in code, not in memory."));
  if (v.kind === "same")
    return out("same", where, line, ms, `${head}: not saved because the same meaning is already there. ${why}\nTell the user in one sentence that it is already written down.`, L("이미 적혀 있어요.", "That is already saved."));
  if (v.kind === "skip")
    return out("skip", where, line, ms, `${head}: not saved because it is not something to keep long term. ${why}\nTell the user that in one sentence.`, L("이건 따로 남기지 않았어요.", "I didn't keep this one."));

  let filed: profile.Filed | undefined, note = "", replaced: string[] = [];
  if (req.answers) {
    filed = await (deps.fileAnswers ?? profile.fileAnswers)(req.answers);
    where = L("지원자 프로필", "your applicant profile");
    if (filed.error && filed.filed === undefined) throw new Error(`Profile filing failed: ${filed.error}`);
  } else if (req.edit) {
    if (!mem.edit(req.edit.pack, req.edit.index, line)) return out("failed", where, line, ms, "Couldn't find that memory. Check the pack and index with recall.", L("그 기억을 못 찾았어요.", "I couldn't find that memory."));
    where = mem.findPack(req.edit.pack)?.name ?? req.edit.pack;
  } else if (d.pack === "jobsearch") {
    // Things about job seeking go to the applicant profile (judgment and applications read the same thing). applicant.py handles the filing into fields
    filed = await (deps.file ?? profile.remember)(line).catch((e) => ({ error: String(e?.message ?? e) }));
    const failed = !!filed.error && filed.filed === undefined;
    if (failed || (filed.filed !== false && !filed.procedure && filed.durable === false)) {
      // It did not go into the profile: Opus said to keep it, so it is kept as a pack memo (no words are lost)
      mem.retain("JobSearch", line, { role: d.role || undefined, source: failed ? "Profile filing failed: kept as a note" : req.source });
      note = failed ? " (couldn't file it into the profile, so it was kept as a note)" : "";
    } else {
      where = filed.procedure ? `JobSearch · ${filed.procedure.role ?? L("공통", "shared")}` : L("JobSearch (지원자 프로필)", "JobSearch (applicant profile)");
      if (filed.filed === false) note = " (not yet filed into a profile field, but it is read as is)";
    }
    replaced = drop("jobsearch", v.replaces, known, line);
  } else {
    const r = mem.retain(d.pack, line, { role: d.role || undefined, source: req.source });
    if (d.pack !== "me") where = r.drawer;
    replaced = drop(d.pack, v.replaces, known, line);
  }
  const old = replaced.length ? `\nOld lines replaced: ${replaced.map((t) => q(t, 120)).join(", ")}` : "";
  return out("saved", where, line, ms, `${head}: saved to ${where}${note}.\nLine written: ${q(line)}${old}\nTell the user in one sentence where it was written.`,
    L(`${where}에 기억했어요.`, `Saved to ${where === "나" ? "your personal notes" : where}.`), { replaced, filed });
}

async function once(req: Req, deps: Deps): Promise<Result> {
  const t0 = Date.now(), { prompt, known } = context();
  const ask = deps.ask ?? ((s: string, p: string, sc: object) => claudeJson(s, p, sc, GATE_MODEL, TIMEOUT_MS));
  let ms = 0;
  try {
    const v = (await ask(SYSTEM, [
      prompt,
      `[To be saved]\nDrawer chosen by the caller: ${req.drawer || "(none)"}\nText: ${req.text}`,
      req.said && req.said !== req.text ? `What the user just said: ${req.said}` : "",
      req.answers ? "This is the user's answer to a field on a job application. If it has facts or preferences that will also be used for other applications or for judging job postings, it is memory (pack JobSearch); otherwise skip." : "",
      req.edit ? "This is a change of an existing line to this text. Leave replaces empty." : "",
    ].filter(Boolean).join("\n\n"), SCHEMA)) as Partial<Verdict>;
    ms = Date.now() - t0;
    if (!v || !["memory", "code", "same", "skip"].includes(String(v.kind))) throw new Error("Couldn't read Opus's answer");
    const verdict: Verdict = { kind: v.kind!, pack: String(v.pack ?? ""), role: String(v.role ?? ""), line: String(v.line ?? ""), replaces: Array.isArray(v.replaces) ? v.replaces.map(String) : [], why: String(v.why ?? "") };
    const r = await write(req, verdict, known, ms, deps);
    record({ status: r.status, ms, source: req.source, asked: req.drawer, text: req.text, verdict, where: r.where, replaced: r.replaced });
    return r;
  } catch (e: any) {
    ms ||= Date.now() - t0;
    const error = String(e?.message ?? e).replace(/\s+/g, " ").slice(0, 160);
    record({ status: "held", ms, source: req.source, asked: req.drawer, text: req.text, error });
    return out("held", L("대기함", "the waiting list"), req.text, ms,
      `Could not check with Opus (${secs(ms)}, ${error}), so this has not been put into memory yet. It is in the waiting box and will be asked again along with the next thing to remember.\nWhat was said: ${q(req.text)}\nTell the user in one sentence, "I couldn't check it right now, so I put it in the waiting box."`,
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

let line: Promise<unknown> = Promise.resolve(); // One at a time: the next judgment sees the line just written

/** The only gate for leaving a memory. If there are waiting words, they are processed too while Opus is answering, and the result is appended. */
export function keep(req: Req, deps: Deps = {}): Promise<Result> {
  const job = line.then(async () => {
    const waiting = held();
    const r = await shown(req, deps);
    if (r.status === "held") { writeHeld([...waiting, { ...req, edit: undefined, at: new Date().toISOString(), error: r.text.split("\n")[0] }]); return r; }
    const again: string[] = [];
    for (const h of waiting.slice(0, DRAIN)) {
      const x = await shown(h, deps);
      if (x.status === "held") break; // If it fails again, leave it as is
      writeHeld(held().filter((y) => !(y.at === h.at && y.text === h.text)));
      again.push(`- ${x.text.split("\n")[0]} What was said: ${q(h.text, 120)}${x.status === "code" ? " (this one is also a task to hand to Coder)" : ""}`);
    }
    return again.length ? { ...r, text: `${r.text}\nAlso processed what was waiting:\n${again.join("\n")}` } : r;
  });
  line = job.catch(() => {});
  return job;
}

// ── The bring-over branch (2026-12-09, section 15): from the changed paragraphs of Claude Code instructions (CLAUDE.md·AGENTS.md), picks only the lines Aide needs too.
//   Nothing is written into a drawer: they are returned as proposals and the user accepts them in Command Center (instr-sources.ts, command-center cc/instr.py).
//   The "code" judgment of the gate above is not used: instructions are text a person wrote for Claude Code, so they are filtered by this branch's criteria.
export type InstrUnit = { h: string; text: string; head?: string };
export type InstrReq = {
  /** Location of the instruction file */
  file: string;
  /** If 'me', the global CLAUDE.md (to '나', me); otherwise the projects that use that repository */
  dest: "me" | { id: string; name: string }[];
  added: InstrUnit[];
  removed: InstrUnit[];
  /** Aide lines brought over from a paragraph that has disappeared and that still carry their source */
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
          unit: { type: "string", description: "Fingerprint of the new paragraph (add·update). Empty string for delete" },
          target: { type: "string", description: "Number of the Aide line to change or remove (update·delete). Empty string for add" },
          pack: { type: "string", description: "'나' (me) or one of the given project names" },
          line: { type: "string", description: "The one line to go into Aide's memory (empty string for delete)" },
          why: { type: "string", description: L("쉬운 한국어 한 문장", "One sentence in plain English") },
        },
        required: ["kind", "unit", "target", "pack", "line", "why"],
      },
    },
  },
  required: ["items"],
};

const INSTR_SYSTEM = `You organize the memory of Aide (a coworker program on the Mac that you work with by talking). An instruction file the user wrote for Claude Code (CLAUDE.md, AGENTS.md) has changed. From the changed paragraphs, pick only what Aide also needs and propose it as Aide memory lines. Answer in JSON only.

Aide consists of a main agent that answers briefly by voice, and roles that take on project work. The role that edits code separately receives the repository's original instructions as they are.

What to pick (add)
- Facts about the user, their tastes, their work circumstances / facts about a project, decisions and their reasons, preferences that also apply when talking or planning.
What to drop (output nothing for these)
- Rules used only when editing code: build and test commands, code style, file structure, commit and branch practices, how to put on-screen text into code.
- Things that don't fit how Aide speaks: output formats such as long text, Markdown formatting, emoji.
- How Aide talks and behaves (that belongs in Aide's code).
- Anything whose meaning is already in [Current lines].
It's fine to drop most of it. Only what is clearly needed.

pack
- For global instructions, "나" (me) (only things about the user, otherwise drop).
- For repository instructions, one of the given project names.

line
- One line in Korean. Keep names, commands and code words as they are. Only the meaning of the original, don't add anything. It must be understandable later from this line alone.

If there are [Aide lines from removed paragraphs], one item for each line:
- If the same thing appears, changed, in a new paragraph: update (that new paragraph's fingerprint in unit, that line's number in target, the new line in line).
- If it no longer exists: delete (that line's number in target).

why: One sentence in plain Korean.`;

/** Changed instruction paragraphs → lines to propose (Opus). Throws if the model cannot be called: the caller does not change the fingerprint and looks again next time. */
export async function fromInstructions(req: InstrReq, deps: Pick<Deps, "ask"> = {}): Promise<InstrItem[]> {
  const t0 = Date.now(), { prompt } = context(false);
  const ask = deps.ask ?? ((s: string, p: string, sc: object) => claudeJson(s, p, sc, GATE_MODEL, TIMEOUT_MS));
  const dest = req.dest === "me" ? "Global instructions (~/.claude/CLAUDE.md): the only destination is '나' (me)" : `Repository instructions: the destination is the common section of one of ${req.dest.map((d) => `"${d.name}"`).join(", ")}`;
  const unit = (u: InstrUnit) => `- Fingerprint ${u.h}${u.head ? ` (heading: ${u.head})` : ""}\n${u.text.slice(0, 3000)}`;
  try {
    const v = await ask(INSTR_SYSTEM, [
      prompt,
      `[Instruction file] ${req.file}\n${dest}`,
      `[New paragraphs]\n${req.added.map(unit).join("\n") || "(none)"}`,
      req.removed.length ? `[Removed paragraphs]\n${req.removed.map(unit).join("\n")}` : "",
      req.lines.length ? `[Aide lines from removed paragraphs]\n${req.lines.map((l) => `${l.id} (fingerprint ${l.h}) ${l.text}`).join("\n")}` : "",
    ].filter(Boolean).join("\n\n"), INSTR_SCHEMA);
    if (!v || !Array.isArray(v.items)) throw new Error("Couldn't read Opus's answer");
    const items: InstrItem[] = v.items.filter((x: any) => ["add", "update", "delete"].includes(x?.kind)).map((x: any) => ({
      kind: x.kind, unit: String(x.unit ?? ""), target: String(x.target ?? ""), pack: String(x.pack ?? ""), line: String(x.line ?? "").replace(/\s+/g, " ").trim(), why: String(x.why ?? ""),
    }));
    record({ status: "instr", ms: Date.now() - t0, source: "Claude Code instructions", file: req.file, added: req.added.length, removed: req.removed.length, items });
    return items;
  } catch (e: any) {
    record({ status: "instr-held", ms: Date.now() - t0, source: "Claude Code instructions", file: req.file, error: String(e?.message ?? e).slice(0, 160) });
    throw e;
  }
}

/** An answer the user gave for a blank field on an application: the answer to reuse for the same question is saved right away, and goes through Opus before being filed into the profile (= memory). */
export function answered(answers: Record<string, string>, deps: Deps = {}): Promise<profile.Filed> {
  if (!deps.fileAnswers) profile.saveAnswers(answers); // The next fill reads it right away
  const text = Object.entries(answers).map(([k, v]) => `Q: ${k}\nA: ${v}`).join("\n");
  const job = keep({ drawer: "JobSearch", text, answers, source: "Job application answers" }, deps).then((r): profile.Filed =>
    r.filed ?? { saved: Object.keys(answers).length, changed: [], error: r.status === "held" ? L("Opus 확인을 못 해 대기함에 뒀어요", "Opus could not check it, so it is in the waiting list") : null });
  profile.until(job); // Judgment and applications read the profile after this filing is done
  return job;
}
