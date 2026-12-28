// The commands that use the browser, gathered as functions. The coworker (brain) and the CLI scripts use the same functions.
// One Chrome can have only one Stagehand connection, so they take an already connected browser (b) and use it.
import { mine, shipped } from "./my-config.js";
import { readFile } from "node:fs/promises";
import { step } from "./action-cache.js";
import { L } from "./lang.mjs";

type B = { browser: any; stagehand: any; page: any };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function focusTab(b: B, url: string, match: (u: string) => boolean) {
  const ctx = b.browser.context;
  let tab;
  for (const p of await ctx.pages()) if (match(String(await p.url()))) tab = p;
  if (!tab) tab = await ctx.newPage(url);
  else await tab.goto(url);
  await ctx.setActivePage(tab);
  return tab;
}

// ---------- S2: what to start with today ----------
const CC_URL = process.env.VS_COMMAND_CENTER ?? "http://127.0.0.1:8800";
type Task = { title: string; next?: string; priority: string; area: string; due?: string; score: number };

export async function today(b: B): Promise<string> {
  let res: Response;
  try {
    res = await fetch(`${CC_URL}/api/overview`);
  } catch {
    throw new Error(L("command-center가 꺼져 있어요. 실행: cd <your command-center folder> && python3 -m cc.server --port 8800", "Command Center is off. Run: cd <your command-center folder> && python3 -m cc.server --port 8800"));
  }
  const { tasks } = (await res.json()) as { tasks: Task[] };
  const top = tasks.filter((t) => t.score > 0).sort((a, b) => b.score - a.score).slice(0, 3);
  await focusTab(b, CC_URL, (u) => u.startsWith(CC_URL));
  if (!top.length) return L("지금 급한 할 일은 없어요.", "Nothing is urgent right now.");
  const [first, ...rest] = top;
  let s = `${L(`${first.title}부터 하는 게 좋아요`, `Start with ${first.title}`)} (${first.priority}, ${first.area}${first.due ? `, ${L("마감", "due")} ${first.due}` : ""}).`;
  if (first.next) s += ` ${L("다음 행동", "Next step")}: ${first.next}.`;
  if (rest.length) s += L(` 그다음은 ${rest.map((t) => t.title).join(", ")} 순서예요.`, ` Then: ${rest.map((t) => t.title).join(", ")}.`);
  return s;
}

// ---------- S3: open GA ----------
type Prop = { name: string; account: string; property: string; aliases: string[] };
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9가-힣]/g, "");

export async function findProperty(query: string): Promise<Prop | undefined> {
  if (!query.trim()) return undefined;
  // Each person makes their own ga-properties.json (~/.aide/config): if it is missing, treat it as having no matching property
  const raw = await readFile(mine("ga-properties.json"), "utf8").catch(() => readFile(shipped("ga-properties.json"), "utf8")).catch(() => "");
  const properties: Prop[] = raw ? (JSON.parse(raw).properties ?? []) : [];
  const q = norm(query);
  const names = (p: Prop) => [p.name, ...p.aliases].map(norm);
  return (
    properties.find((p) => names(p).some((n) => n === q)) ??
    properties.find((p) => names(p).some((n) => n.includes(q) || q.includes(n)))
  );
}

export async function ga(b: B, query = ""): Promise<string> {
  if (!query.trim()) throw new Error(L("어느 GA 속성을 열지 이름을 말해 주세요 (~/.aide/config/ga-properties.json).", "Tell me the name of the GA property to open (~/.aide/config/ga-properties.json)."));
  const prop = await findProperty(query);
  if (!prop) throw new Error(L(`"${query}"에 맞는 GA 속성을 찾지 못했어요. ~/.aide/config/ga-properties.json을 확인하세요.`, `No GA property matches "${query}". Check ~/.aide/config/ga-properties.json.`));
  const url = `https://analytics.google.com/analytics/web/#/a${prop.account}p${prop.property}/reports/intelligenthome`;
  const ctx = b.browser.context;
  const tab = await ctx.newPage(url);
  await ctx.setActivePage(tab);
  for (let i = 0; i < 15; i++) {
    await sleep(1000);
    const href = String(await tab.evaluate("location.href"));
    if (href.includes("accounts.google.com")) throw new Error(L("Google 로그인이 풀렸어요. 자동화 Chrome에서 다시 로그인하세요.", "Google is signed out. Sign in again in the automation Chrome."));
    if (href.includes(`p${prop.property}`)) return L(`GA를 열었어요: ${prop.name} (속성 ${prop.property})`, `GA is open: ${prop.name} (property ${prop.property})`);
  }
  throw new Error(`${L("GA 화면 도착을 확인하지 못했어요", "Could not confirm the GA screen opened")}: ${url}`);
}

// ---------- S1: play YouTube ----------
const PLAYLIST_FILTER = "EgIQAw=="; // YouTube search filter: playlists only

export async function youtube(b: B, query = "music playlist"): Promise<string> {
  const url = `https://www.youtube.com/results?search_query=${encodeURIComponent(query || "music playlist")}&sp=${PLAYLIST_FILTER}`;
  const page = await focusTab(b, url, (u) => u.includes("youtube.com"));
  await sleep(2000); // Until the search results are rendered
  const onWatchPage = async () => {
    for (let i = 0; i < 8; i++) {
      if (String(await page.evaluate("location.href")).includes("/watch")) return true;
      await sleep(1000);
    }
    return false;
  };
  const r = await step(b.stagehand, page, "click the title of the first playlist result that is not an ad or sponsored", onWatchPage);
  let playing = false;
  for (let i = 0; i < 15 && !playing; i++) {
    await sleep(1000);
    playing = await page.evaluate("(() => { const v = document.querySelector('video'); return !!v && !v.paused && v.currentTime > 0; })()");
  }
  if (!playing) throw new Error(`${L("재생을 확인하지 못했어요", "Could not confirm playback")}: ${await page.url()}`);
  return `${L("재생 중이에요", "Playing")} [${r.source}, ${L("클릭", "click")} ${r.ms}ms]: ${await page.url()}`;
}
