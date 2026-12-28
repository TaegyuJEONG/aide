// Finding and opening Mac apps. Names are matched case-insensitively and by partial match, and Korean names are accepted too.
import { L } from "./lang.mjs";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { existsSync, readdirSync } from "node:fs";
import { resolve } from "node:path";

const DIRS = ["/Applications", resolve(process.env.HOME ?? "", "Applications"), "/System/Applications", "/System/Applications/Utilities"];

// Spoken name → part of the app name
const ALIASES: Record<string, string> = {
  클로드: "Claude", "클로드 코드": "Claude", "claude code": "Claude", "claude desktop": "Claude", 클라우드: "Claude",
  // The Codex desktop app is installed as ChatGPT.app (bundle id com.openai.codex)
  코덱스: "ChatGPT", codex: "ChatGPT", "codex app": "ChatGPT", 챗지피티: "ChatGPT", 지피티: "ChatGPT",
  크롬: "Google Chrome", chrome: "Google Chrome", 사파리: "Safari", 노션: "Notion", 슬랙: "Slack",
  터미널: "Terminal", 파인더: "Finder", 메모: "Notes", 캘린더: "Calendar", 피그마: "Figma",
};

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

function installedApps(): string[] {
  const out = new Set<string>();
  for (const d of DIRS) {
    if (!existsSync(d)) continue;
    for (const f of readdirSync(d)) if (f.endsWith(".app")) out.add(f.slice(0, -4));
  }
  return [...out];
}

/** An app's bundle id (e.g. ChatGPT.app → com.openai.codex) */
function bundleId(app: string): string {
  for (const d of DIRS) {
    try {
      const plist = readFileSync(resolve(d, `${app}.app/Contents/Info.plist`), "utf8");
      return plist.match(/<key>CFBundleIdentifier<\/key>\s*<string>([^<]+)<\/string>/)?.[1] ?? "";
    } catch {}
  }
  return "";
}

/** "클로드 코드" ("Claude Code") → "Claude", "코덱스" ("Codex") → "ChatGPT". undefined if not found */
export function resolveApp(query: string): string | undefined {
  const q = norm(ALIASES[norm(query)] ?? query);
  const apps = installedApps().filter((a) => !/url handler|helper|uninstall/i.test(a));
  const byName =
    apps.find((a) => norm(a) === q) ??
    apps.find((a) => norm(a).startsWith(q)) ??
    apps.find((a) => norm(a).includes(q)) ??
    apps.find((a) => q.includes(norm(a)) && norm(a).length >= 4);
  if (byName) return byName;
  // Apps with a different name: find by bundle id (e.g. "codex" → com.openai.codex → ChatGPT)
  const key = q.replace(/\s+/g, "");
  return key.length >= 4 ? apps.find((a) => bundleId(a).toLowerCase().split(".").includes(key)) : undefined;
}

const running = (app: string) => {
  try {
    execFileSync("pgrep", ["-x", app]);
    return true;
  } catch {
    try {
      // The process name can differ from the app name, so check once more with System Events
      return execFileSync("osascript", ["-e", `application "${app}" is running`]).toString().trim() === "true";
    } catch {
      return false;
    }
  }
};

/** Opens the app and brings it to the front. If already open, only brings it to the front. Returns the actual app name. */
export async function openApp(query: string): Promise<string> {
  const app = resolveApp(query);
  if (!app) {
    const near = installedApps().filter((a) => norm(a).includes(norm(query).slice(0, 3))).slice(0, 5);
    throw new Error(`${L(`"${query}" 앱을 찾지 못했어요.`, `Could not find the app "${query}".`)}${near.length ? ` Similar apps: ${near.join(", ")}` : ""}`);
  }
  const wasRunning = running(app);
  execFileSync("open", ["-a", app]);
  if (!wasRunning) {
    for (let i = 0; i < 40 && !running(app); i++) await new Promise((r) => setTimeout(r, 250));
    await new Promise((r) => setTimeout(r, 1200)); // Time for the first window to appear
  }
  return app;
}
