// 사이트별로 배운 지원서 여는 법 (~/.aide/apply-sites.json).
// 낮은 층(코드)이 못 찾아서 Opus + 컴퓨터 유즈로 올라가 해결하면, 그 방법을 여기 적는다. 다음엔 코드가 이걸 먼저 써서 사다리를 오르지 않는다.
// 적힌 방법을 썼는데 실패하면 fails가 늘고, 두 번 실패한 방법은 쓰지 않는다 (다시 올라가서 고친 방법으로 바뀐다).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { AIDE_HOME } from "./aide-memory.js";
import { dirname, join } from "node:path";

export type SiteWay = {
  /** iframe: 이 호스트의 iframe 안에 폼이 있다 · click: 이 글자의 버튼을 누르면 폼이 열린다 · url: 이 주소에 폼이 있다 */
  kind: "iframe" | "click" | "url";
  value: string;
  how: string; // 사람이 읽는 한 문장 (왜·어떻게)
  by: string; // 배운 모델
  at: string;
  hits: number;
  fails: number;
  from?: string; // kind=url: 이 공고 주소에서만 맞는다
};

const FILE = () => join(AIDE_HOME(), "apply-sites.json");
export const sitesFile = FILE;

function load(): Record<string, SiteWay> {
  try {
    return JSON.parse(readFileSync(FILE(), "utf8"));
  } catch {
    return {};
  }
}
function save(all: Record<string, SiteWay>) {
  mkdirSync(dirname(FILE()), { recursive: true });
  writeFileSync(FILE(), JSON.stringify(all, null, 2) + "\n");
}
export const hostOf = (u: string) => {
  try {
    return new URL(u).host.replace(/^www\./, "");
  } catch {
    return "";
  }
};

/** 이 공고 사이트에 쓸 수 있는 방법 (두 번 넘게 실패한 방법은 없는 셈) */
export function wayFor(url: string): SiteWay | null {
  const w = load()[hostOf(url)];
  if (!w || w.fails >= 2) return null;
  if (w.kind === "url" && w.from && w.from.split(/[?#]/)[0] !== url.split(/[?#]/)[0]) return null;
  return w;
}

export function learn(url: string, w: Omit<SiteWay, "at" | "hits" | "fails">) {
  const all = load();
  all[hostOf(url)] = { ...w, at: new Date().toISOString(), hits: 0, fails: 0 };
  save(all);
}

export function used(url: string, ok: boolean) {
  const all = load();
  const w = all[hostOf(url)];
  if (!w) return;
  if (ok) (w.hits += 1), (w.fails = 0);
  else w.fails += 1;
  save(all);
}

export const exists = () => existsSync(FILE());
