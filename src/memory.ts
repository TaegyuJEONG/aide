// Aide의 프로젝트별 기억. ChatGPT의 "프로젝트 + 주제별 대화" 구조를 로컬에 둔다.
//   프로젝트 (예: MyProject) ─ 주제 (분석, 개발, 디자인, 마케팅, 기타) ─ 기억 (사실, 결정, 할 일)
// 저장: data/memory.json (이 Mac에만, git 제외)
import { L } from "./lang.mjs";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { AIDE_ROOT, CC_AIDE_DIR, CC_DIR, FILL_DIR as FILL_DIR_FN } from "./install-root.js";

const FILE = resolve("data/memory.json");
export const TOPICS = ["분석", "개발", "디자인", "마케팅", "기타"] as const;

export type Note = { id: string; at: number; topic: string; text: string };
export type Project = { id: string; name: string; aliases: string[]; created: number; notes: Note[] };
type Store = { projects: Project[] };

function load(): Store {
  try {
    return JSON.parse(readFileSync(FILE, "utf8"));
  } catch {
    return { projects: [] };
  }
}
function save(s: Store) {
  mkdirSync(dirname(FILE), { recursive: true });
  writeFileSync(FILE, JSON.stringify(s, null, 2) + "\n");
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9가-힣]/g, "");
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

export const listProjects = () => load().projects;

function find(s: Store, nameOrId: string): Project | undefined {
  const q = norm(nameOrId);
  return s.projects.find((p) => p.id === nameOrId || norm(p.name) === q || p.aliases.some((a) => norm(a) === q));
}

/** 사용자의 말에 나온 프로젝트들 (이름이나 별칭이 들어 있으면) */
export function projectsIn(text: string): Project[] {
  const t = norm(text);
  return load().projects.filter((p) => [p.name, ...p.aliases].some((n) => norm(n).length >= 2 && t.includes(norm(n))));
}

export function createProject(name: string, aliases: string[] = []): Project {
  const s = load();
  const existing = find(s, name);
  if (existing) return existing;
  const p: Project = { id: newId(), name: name.trim(), aliases: aliases.map((a) => a.trim()).filter(Boolean), created: Date.now(), notes: [] };
  s.projects.push(p);
  save(s);
  return p;
}

export function addNote(project: string, topic: string, text: string): Note {
  const s = load();
  const p = find(s, project);
  if (!p) throw new Error(L(`"${project}" 프로젝트가 없어요. 먼저 만들어야 해요.`, `There is no project "${project}". It has to be made first.`));
  const n: Note = { id: newId(), at: Date.now(), topic: (TOPICS as readonly string[]).includes(topic) ? topic : "기타", text: text.trim() };
  p.notes.push(n);
  save(s);
  return n;
}

export function deleteNote(projectId: string, noteId: string) {
  const s = load();
  const p = s.projects.find((x) => x.id === projectId);
  if (p) p.notes = p.notes.filter((n) => n.id !== noteId);
  save(s);
}

export function deleteProject(projectId: string) {
  const s = load();
  s.projects = s.projects.filter((p) => p.id !== projectId);
  save(s);
}

export function updateProject(projectId: string, patch: { name?: string; aliases?: string[] }) {
  const s = load();
  const p = s.projects.find((x) => x.id === projectId);
  if (!p) return;
  if (patch.name?.trim()) p.name = patch.name.trim();
  if (patch.aliases) p.aliases = patch.aliases.map((a) => a.trim()).filter(Boolean);
  save(s);
}

/** 두뇌에 넘길 기억: 전체 프로젝트 이름 + 이번 말에 나온 프로젝트의 최근 기억 (주제별) */
export function memoryContext(userText: string, hints: string[] = []): string {
  const all = listProjects();
  const lines: string[] = [];
  lines.push(
    `\n[Aide의 프로젝트 기억]\n만든 프로젝트: ${all.length ? all.map((p) => `${p.name}${p.aliases.length ? ` (${p.aliases.join(", ")})` : ""}`).join(" / ") : "아직 없음"}`,
  );
  if (hints.length) lines.push(`Command Center의 프로젝트(참고용, Aide 프로젝트로 만들지는 않음): ${hints.join(", ")}`);
  for (const p of projectsIn(userText)) {
    lines.push(`\n■ ${p.name}의 최근 기억`);
    for (const t of TOPICS) {
      const notes = p.notes.filter((n) => n.topic === t).slice(-8);
      if (notes.length) lines.push(`  [${t}] ` + notes.map((n) => `${new Date(n.at).toISOString().slice(0, 10)} ${n.text}`).join(" / "));
    }
    if (!p.notes.length) lines.push("  (아직 기억 없음)");
  }
  return lines.join("\n");
}

/** Command Center의 프로젝트 이름 (cc/projects.py에서 읽음, 제안용 힌트) */
export function commandCenterProjects(): string[] {
  try {
    const src = readFileSync(resolve(CC_DIR(), "cc", "projects.py"), "utf8");
    return [...src.matchAll(/"name":\s*"([^"]+)"/g)].map((m) => m[1]);
  } catch {
    return [];
  }
}

export const memoryFile = FILE;
export const memoryExists = () => existsSync(FILE);
