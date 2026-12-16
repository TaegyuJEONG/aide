// 페이지 틀: 사이트·페이지 종류마다 "이 이름의 버튼·입력칸은 이 셀렉터"를 기억한다 (설계 5장).
//   열쇠: 호스트 + 경로 모양. 숫자·긴 id는 :id로 바꿔서, 공고가 달라도 같은 틀로 본다.
//     https://www.linkedin.com/jobs/view/1234567890/ → www.linkedin.com/jobs/view/:id
//   파일: ~/.aide/pages/<열쇠를 파일 이름으로>.json
//   재생할 때 셀렉터가 깨져 이름으로 다시 찾으면, 새 셀렉터로 고치고 fixed를 1 올린다.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AIDE_HOME } from "./aide-memory.js";

export type Part = { selector?: string; role?: string; seen: number; fixed: number; at: string };
export type PageTemplate = { id: string; parts: Record<string, Part> };

export function pageKey(url: string): string {
  try {
    const u = new URL(url);
    const path = u.pathname
      .split("/")
      .map((seg) => (/^\d{3,}$/.test(seg) || /^[0-9a-f-]{16,}$/i.test(seg) || /\d{5,}/.test(seg) ? ":id" : seg))
      .join("/")
      .replace(/\/+$/, "");
    return `${u.host}${path || "/"}`;
  } catch {
    return url;
  }
}

const file = (key: string) => join(AIDE_HOME(), "pages", `${key.replace(/[^a-zA-Z0-9.:_-]+/g, "_")}.json`);

export function load(url: string): PageTemplate {
  const key = pageKey(url);
  const f = file(key);
  if (!existsSync(f)) return { id: key, parts: {} };
  try {
    return JSON.parse(readFileSync(f, "utf8"));
  } catch {
    return { id: key, parts: {} };
  }
}

/** 찾은 요소를 틀에 적는다. how가 "name"이면(셀렉터가 깨져 이름으로 찾음) 고친 횟수를 센다. */
export function learn(url: string, name: string, found: { selector?: string; role?: string; how: string }) {
  if (!name) return;
  const t = load(url);
  const old = t.parts[name];
  t.parts[name] = {
    selector: found.selector || old?.selector,
    role: found.role || old?.role,
    seen: (old?.seen ?? 0) + 1,
    fixed: (old?.fixed ?? 0) + (old && found.how === "name" && found.selector !== old.selector ? 1 : 0),
    at: new Date().toISOString().slice(0, 10),
  };
  mkdirSync(join(AIDE_HOME(), "pages"), { recursive: true });
  writeFileSync(file(t.id), JSON.stringify(t, null, 2) + "\n");
}
