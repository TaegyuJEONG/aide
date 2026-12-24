// Packs as Claude Code plugins (2026-11-25): pack (cartridge) = one plugin, role (hat) = a subagent in it.
// Written fresh from ~/.aide/projects whenever a work session opens, so a role always carries the pack's current memory.
//   <AIDE_HOME>/plugins/<pack>/.claude-plugin/plugin.json
//   <AIDE_HOME>/plugins/<pack>/agents/<role>.md        → Claude Code names it "<pack>:<role>"
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import * as mem from "../aide-memory.js";
import * as P from "../aide-paths.js";
import * as ctx from "../v2/context.js";
import { COACH, QA, WRITER, WORKER, THINK, THINKER, MAIN_TOOLS, ROLE_TOOLS, ROLE_RULES } from "./prompts.js";
import * as PF from "./packfolder.js";
import { ALWAYS, roleTools, writeGuard } from "./safety.js";
import { writeStopGuard } from "./stopguard.js";
import * as instr from "../instr-sources.js";
import { settings } from "../settings.js";
import { isOff } from "../claude-projects.js";
import * as UP from "../user-projects.js";
import { workerCard, workerTools } from "../project-work.js";

export type RoleInfo = { pack: string; role: string; model?: string };
// No "ladder:opus" role any more (2026-12-05, the user asked for this): roles start on Sonnet (below) and the main picks the model per call (Agent's model: "opus" / "haiku").
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "x";
const FREE = ["Bash", "Read", "Write", "Edit", "Glob", "Grep", "WebSearch", "WebFetch"];
const ROLE_MODEL = process.env.VS_ROLE_MODEL ?? "sonnet";
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
/** The model Aide thinks on when the words are hard (prompts.ts THINK). */
export const THINK_MODEL = process.env.VS_THINK_MODEL ?? "opus";

/** tools null: the role inherits every tool the main has (its connectors too), less `off` (disallowedTools) */
function agent(name: string, description: string, tools: string[] | null, body: string, model = ROLE_MODEL, off: string[] = []): string {
  return `---\nname: ${name}\ndescription: ${oneLine(description)}\nmodel: ${model}\n${tools ? `tools: ${tools.join(", ")}\n` : ""}${off.length ? `disallowedTools: ${off.join(", ")}\n` : ""}---\n${body}\n`;
}

/** A role that works as the main does (project.json "role_main", 2026-12-10, D80): the main's tools and memory, so a role the
 *  main hands thinking to (the Aide PM) decides with what the main knows. Its tools are inherited from the main (the user's
 *  claude.ai connectors reach a subagent only that way or by each server's name; mcp__claude_ai_* matched none, measured
 *  2.1.341), less the main's own controls and the JobSearch hands. What it may do with a connector is the core's rule, not
 *  this list: sending, posting, paying refused for everyone, and inside a role only reading and drafts (sidedoor.mjs
 *  roleConnector, a PreToolUse hook in aide-core). */
export const MAIN_ONLY = ["TaskStop", "mcp__aide__new_work", "mcp__aide__question", "mcp__aide__restart", "mcp__aide__permit",
  "mcp__aide__ats_map", "mcp__aide__essay_basis", "mcp__aide__salary", "mcp__aide__read_posting"];
export const isMainLike = (p: any, role: string): boolean => Array.isArray(p?.role_main) && p.role_main.includes(role);
/** What the main gets when its session opens (cc/main.ts hear: [나], [팩 목록], [일지]) and its Claude Code auto memory index,
 *  with how the main reads the past (prompts.ts MAIN '지난 일'). Written when the session opens; later lines come by recall. */
export function mainMemoryBlock(mainMemoryDir = ""): string {
  let auto = "";
  try { const t = mainMemoryDir ? readFileSync(join(mainMemoryDir, "MEMORY.md"), "utf8").trim() : ""; if (t) auto = `[메인의 Claude Code 기억] ${MEMORY_RULE}\n(${mainMemoryDir})\n${t.slice(0, 6000)}`; } catch {}
  return [`[메인과 같은 기억] 너는 메인 에이드가 세션을 열 때 받는 기억을 똑같이 받아: 사용자에 대한 기억 전부, 프로젝트 목록, 최근 일지. 판단할 때 이 기억을 먼저 봐.
- 일지에는 머리줄에 적힌 기간의 줄이 다 있어. 그보다 오래된 일이나 이 세션이 열린 뒤의 줄은 recall로 찾고, 잘린 줄은 read_entry로 읽어.
- 일지 한 줄은 요약이야. 그때의 판단과 주고받은 말은 그 줄의 대화에 있어: read_entry가 준 경로를 read_session으로 읽어 (query에 낱말을 주면 그 대목만).
- 지시 끝에 [최근 대화 원문]과 메인 세션 경로가 붙어 있으면 그게 메인이 사용자와 나눈 말 그대로야. 더 앞이 필요하면 그 경로를 read_session으로 읽어.
- 사용자가 연결해 둔 서비스(메일, 캘린더, 드라이브, 문서, 노션, 깃허브 같은 것)의 도구도 메인처럼 ToolSearch로 찾아 써. 역할인 너는 읽기와 초안만 돼: 보내기·올리기·지우기·바꾸기는 코드가 막으니, 필요하면 무엇을 할지 끝 보고에 한 문장으로 적어 (메인이 사용자에게 물어).`,
    ctx.meCard(), ctx.packCatalog(), ctx.journalDays(Number((settings() as any).journalDays) || 7), auto].filter(Boolean).join("\n\n");
}

/** A repo's Claude Code auto memory (decision: 프로젝트 기억은 원래 도구의 것과 우리 것을 함께 쓴다).
 *  Claude Code loads it only for the folder a session opens in (tested 2026-12-03: --add-dir does not), and Aide's roles all
 *  live in one main session, so each role is given its project's memory index here and may open the files it points to. */
export function ccMemory(repo: string): { dir: string; index: string } | null {
  const dir = join(homedir(), ".claude", "projects", repo.replace(/[^A-Za-z0-9]/g, "-"), "memory");
  try { const index = readFileSync(join(dir, "MEMORY.md"), "utf8").trim(); return index ? { dir, index: index.slice(0, 6000) } : null; } catch { return null; }
}
const MEMORY_RULE = "사용자가 이 저장소에서 Claude Code와 일하며 쌓은 기억이야 (한 줄에 파일 하나). 일에 닿는 줄이 있으면 그 파일을 열어 읽고, 이 폴더에는 쓰지 마.";
export function ccMemoryBlock(repos: string[]): string {
  const parts = repos.map((r) => ({ r, m: ccMemory(r) })).filter((x) => x.m);
  return parts.length ? `[이 프로젝트의 Claude Code 기억] ${MEMORY_RULE}\n` + parts.map(({ r, m }) => `${r} (${m!.dir})\n${m!.index}`).join("\n\n") : "";
}

/** One worker of the user's own project as an agent file: the card and the tools it has in its own process. */
function ownWorker(dir: string, id: string, p: any, r: string, roles: Record<string, RoleInfo>) {
  const cwd = String(p.repos?.[0] ?? ""), w = UP.workersOf(p).find((x) => x.name === r);
  if (!w || !cwd) return;
  writeFileSync(join(dir, "agents", `${slug(r)}.md`), agent(slug(r), `${p.name} project, ${r}. ${w.job} Started with the project_work tool.`, workerTools(w), workerCard({ id: p.id, name: p.name, cwd, workers: [], ours: UP.isOurs(p) }, w)));
  roles[`${id}:${slug(r)}`] = { pack: p.name, role: r };
}
/** A project made from the user's Claude Code folder (src/user-projects.ts). Its folder is not handed to the main (--add-dir):
 *  the work there is done by its workers, each in a process of its own. */
function ownProject(root: string, p: any, roles: Record<string, RoleInfo>) {
  const dir = join(root, p.id);
  mkdirSync(join(dir, ".claude-plugin"), { recursive: true });
  mkdirSync(join(dir, "agents"), { recursive: true });
  writeFileSync(join(dir, ".claude-plugin", "plugin.json"), JSON.stringify({ name: p.id, version: "0.1.0", description: oneLine(`${p.name}: ${p.summary ?? ""}`) }, null, 1));
  for (const r of p.roles as string[]) ownWorker(dir, p.id, p, r, roles);
}

/** Builds the plugin folder. Returns its root, every "<pack>:<role>" → pack and role names, and the packs' repos. */
export function buildPlugins(ab: string, mainMemoryDir = ""): { root: string; roles: Record<string, RoleInfo>; repos: string[] } {
  const root = join(mem.AIDE_HOME(), "plugins");
  rmSync(root, { recursive: true, force: true });
  const roles: Record<string, RoleInfo> = {}, allRepos: string[] = [];
  const folders = PF.on();
  if (folders) PF.install(); // a pack folder with no drawer yet gets one (never touches a drawer that exists)
  P.numberAll(); // every memory line has its number before it goes on a role card (D39)
  const have = [...MAIN_TOOLS, ...ROLE_TOOLS].map((t) => t.name), drawers: Record<string, string> = {};
  // after every role's own file (D47): '나' small, then Aide's common rules from one place (prompts.ts ROLE_RULES)
  const me = ctx.roleMeCard();
  let mainBlock: string | null = null; // made once, only when a role works as the main (role_main)
  const asMain = () => (mainBlock ??= mainMemoryBlock(mainMemoryDir));
  const tail = (body: string, repos: string[]) => [body, me, ROLE_RULES({ repos: repos.length > 0, english: /^You are /.test(body) })].filter(Boolean).join("\n\n");
  for (const p of mem.packs() as any[]) {
    if (!p.roles?.length) continue;
    if (UP.isOurs(p)) { ownProject(root, p, roles); continue; }
    const m = folders ? PF.manifestOf(p) : null; // the pack's folder (packs/<id>/aide-pack.json), when it has one
    const id = m?.id ?? slug(p.name), dir = join(root, id);
    drawers[id] = m ? PF.drawer(m) : join(mem.AIDE_HOME(), "projects", String(p.id ?? id));
    mkdirSync(join(dir, ".claude-plugin"), { recursive: true });
    mkdirSync(join(dir, "agents"), { recursive: true });
    writeFileSync(join(dir, ".claude-plugin", "plugin.json"), JSON.stringify({ name: id, version: "0.1.0", description: oneLine(`Aide pack ${p.name}: ${p.summary ?? ""}`) }, null, 1));
    // the pack's folders on this Mac: its setup answers (packfolder.ts answers), and the drawer's repos as before
    const repos = [...new Set([...(m ? PF.repos(m) : []), ...((p.repos ?? []) as string[])])].filter((d) => { try { return !isOff(d) && statSync(d).isDirectory(); } catch { return false; } });
    const ccm = ccMemoryBlock(repos);
    // the repos' Claude Code instructions (CLAUDE.md, AGENTS.md) as they are, for a role that edits code (15장): Aide's common
    // rules win. Such a role's card leaves out the lines Aide carried over from those same files (the original only).
    const raw = instr.rawBlock(repos), rawFiles = new Set(raw.files);
    const forCode = (tools: string[]) => raw.text && tools.includes("Edit");
    const card = (r: string, tools: string[]) => ctx.packCard(p.name, r, forCode(tools) ? (x: any) => rawFiles.has(x.from?.file) : undefined);
    const extra = (tools: string[]) => (forCode(tools) ? `\n\n${raw.text}` : "") + (ccm ? `\n\n${ccm}` : "");
    allRepos.push(...repos, ...repos.map((r) => ccMemory(r)?.dir).filter((d): d is string => !!d));
    for (const r of p.roles as string[]) {
      // a worker Opus picked for this project (src/project-work.ts): it runs only there, with the tools it was given
      if (p.workers?.[r]) { ownWorker(dir, id, p, r, roles); continue; }
      const mr = m?.roles?.find((x) => x.name === r || x.id === slug(r));
      if (m) { // from the pack folder: its agent file and the tools it declared, kept by the core's rules (safety.ts)
        const rid = mr?.id ?? slug(r), rc = ctx.roleCard(p.name, r) || mr?.does_ko || "", own = mr && PF.agentBody(m, mr.agent);
        const where = `[이 팩의 서랍] ${PF.drawer(m)} (Aide 기억 안에서 이 역할이 쓸 수 있는 곳은 여기뿐)`;
        // every role climbs the ladder (03장 '사다리', 2026-12-09): browse is on each card whatever the pack listed
        const t = [...new Set([...(mr?.tools ? roleTools(mr.tools, (m.tools ?? []).map((x) => x.id), have).tools
          : [...FREE, "mcp__aide__read_session", "mcp__aide__look", "mcp__aide__mac_script"]), ...ALWAYS.map((x) => `mcp__aide__${x}`)])];
        const body = tail(own ? `${own}\n\n${card(r, t)}\n${where}` : WORKER(card(r, t), `${r}: ${rc}`, repos), repos) + extra(t);
        const ml = isMainLike(p, r);
        writeFileSync(join(dir, "agents", `${rid}.md`), agent(rid, `${p.name} 팩의 ${r}. ${rc}`, ml ? null : t, ml ? `${body}\n\n${asMain()}` : body, process.env.VS_ROLE_MODEL ?? mr?.model ?? ROLE_MODEL, ml ? MAIN_ONLY : []));
        roles[`${id}:${rid}`] = { pack: p.name, role: r };
        continue;
      }
      // the old way (VS_PACK_FOLDERS=0, or a drawer with no pack folder)
      const rid = slug(r), rc = ctx.roleCard(p.name, r), jobsearch = /job\s*search/i.test(p.name);
      // QA (D89): runs and looks, changes nothing. No Edit/Write, and no read_session: it does not read the builder's talk.
      if (/^qa$/i.test(r)) {
        const qt = ["Bash", "Read", "Glob", "Grep", "WebSearch", "WebFetch", "mcp__aide__look", "mcp__aide__browse", "mcp__aide__mac_script"];
        const qb = tail(`${QA}\n\n${card(r, qt)}\n[역할 카드] ${r}: ${rc}${repos.length ? `\n[이 프로젝트의 저장소] ${repos.join(", ")}` : ""}`, []) + extra(qt);
        writeFileSync(join(dir, "agents", `${rid}.md`), agent(rid, `${p.name} 팩의 ${r}. ${rc || "만든 대화를 모르는 쪽에서 통과 기준을 직접 돌려 보고 통과·실패만 판정"}`, qt, qb, ROLE_MODEL));
        roles[`${id}:${rid}`] = { pack: p.name, role: r };
        continue;
      }
      // every role sees the screen (2026-12-04): look, and Read to open the picture it gives
      const tools = jobsearch && /coach/i.test(r) ? ["mcp__aide__read_posting", "mcp__aide__company", "mcp__aide__read_session", "mcp__aide__look", "mcp__aide__browse", "Read"]
        // essay_basis: the grounds of each written answer, checked in code (2026-12-07: it was missing here, so no Writer could call it)
        : jobsearch && /writer/i.test(r) ? [...FREE, "mcp__aide__ats_map", "mcp__aide__essay_basis", "mcp__aide__salary", "mcp__aide__company", "mcp__aide__read_session", "mcp__aide__look"]
        : [...FREE, "mcp__aide__read_session", "mcp__aide__look", "mcp__aide__mac_script", "mcp__aide__browse"]; // mac_script: the walkthrough brings up and scrolls the user's tab (prompts.ts REPORT)
      // more tools for this role from the project's card, project.json "role_tools" (decision: the Aide PM searches
      // with memory behind the main and hands hard work on: recall, read_entry, remember, Agent), kept by the core's rules (safety.ts)
      tools.push(...roleTools(((p as any).role_tools?.[r] ?? []) as string[], [], have).tools.filter((t) => !tools.includes(t)));
      const body = tail(jobsearch && /coach/i.test(r) ? `${COACH}\n\n${card(r, tools)}`
        : jobsearch && /writer/i.test(r) ? `${WRITER(ab)}\n\n${card(r, tools)}`
        : WORKER(card(r, tools), `${r}: ${rc}`, repos), repos) + extra(tools);
      const ml = isMainLike(p, r);
      writeFileSync(join(dir, "agents", `${rid}.md`), agent(rid, `${p.name} 팩의 ${r}. ${rc}`, ml ? null : tools, ml ? `${body}\n\n${asMain()}` : body, ROLE_MODEL, ml ? MAIN_ONLY : []));
      roles[`${id}:${rid}`] = { pack: p.name, role: r };
    }
  }
  // Aide itself on Opus: its own plugin ("aide-self", so a pack named Aide does not collide), not in `roles`: its box is
  // Aide's, no hat. It reads and thinks; it changes nothing.
  const [self, think] = THINK.split(":"), sdir = join(root, self);
  mkdirSync(join(sdir, ".claude-plugin"), { recursive: true });
  mkdirSync(join(sdir, "agents"), { recursive: true });
  writeFileSync(join(sdir, ".claude-plugin", "plugin.json"), JSON.stringify({ name: self, version: "0.1.0", description: "Aide itself, thinking on a stronger model" }, null, 1));
  writeFileSync(join(sdir, "agents", `${think}.md`), agent(think, "Aide 자신이 뒤에서 깊게 생각하고 찾는다 (역할 아님, 프로젝트 없는 일). 어느 프로젝트와도 상관없는 고민, 제안, 설계, 깊은 조사, 되물은 질문. 모델은 부를 때 고른다 (기본 Opus).",
    ["Read", "Glob", "Grep", "WebSearch", "WebFetch", "mcp__aide__read_session", "mcp__aide__recall", "mcp__aide__read_entry", "mcp__aide__look", "mcp__aide__browse"], `${THINKER}\n\n${ROLE_RULES({ think: true })}`, THINK_MODEL));
  // the core's write rule: a pack's role writes only in its own drawer inside Aide's memory (safety.ts, guard.mjs)
  if (folders) writeGuard(sdir, mem.AIDE_HOME(), drawers);
  // the core's stop rule: no role turns Aide off, restarts it, or replaces Aide.app (stopguard.ts), whatever the packs are
  writeStopGuard(root);
  return { root, roles, repos: [...new Set(allRepos)] };
}
