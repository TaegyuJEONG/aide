// Page template: for each site and page type, remembers "the button or input with this name is this selector" (design section 5).
//   Key: host + path shape. Numbers and long ids are replaced with :id, so that different job postings are seen as the same template.
//     https://www.linkedin.com/jobs/view/1234567890/ → www.linkedin.com/jobs/view/:id
//   File: ~/.aide/pages/<key turned into a file name>.json
//   If a selector breaks during replay and the element is found again by name, it is fixed with the new selector and fixed is raised by 1.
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

/** Writes the found element into the template. If how is "name" (the selector broke and it was found by name), counts the number of fixes. */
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
