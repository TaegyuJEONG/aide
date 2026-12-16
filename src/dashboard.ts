// 로컬 대시보드: http://127.0.0.1:8820
//   /            화면 (실시간 + 설정)
//   /events      실시간 이벤트 (Server-Sent Events)
//   /shot/<id>   스크린샷
//   POST /api/stop  지금 하던 일 멈추기
//   POST /api/restart {force}  커맨드 센터의 "다시 켜기": 메인의 restart와 같은 길 (src/restart.ts press) → {restarting, asked?}
//   POST /api/restart/cancel  오는 중인 다시 켜기 중단 (진행 상자의 빨간 버튼, 저장 전까지)
//   POST /api/memory {pack,index,text}  메모 한 줄 고치기 (빈 글이면 지우기)
//   POST /api/hear  {text}  말 대신 글자로 한마디 (리허설 자동 점검, 나중에 커맨드 센터 입력창)
//   POST /api/reset  대화 상태·무대를 처음으로, 리허설 장부가 켜져 있으면 남긴 것(기록, 할 일, 보낸 답장)도 되돌린다
import { createServer } from "node:http";
import { openCommandCenter } from "./open-cc.js";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { bus, live, shotPath, keepNewest } from "./events.js";
import { settings, updateSettings, DEFAULTS, PATHS, type Settings } from "./settings.js";
import { handleMcp } from "./aide-mcp.js";
import { edit as editMemory } from "./aide-memory.js";
import { editEntry } from "./basis.js";
import { getSpeed, setSpeed } from "./voice.js";
import { listProjects, deleteNote, deleteProject, updateProject, memoryFile } from "./memory.js";
import { recordRunning } from "./running.js";

const STARTED = Date.now();
export const DASHBOARD_PORT = Number(process.env.VS_DASHBOARD_PORT ?? 8820);

type Handlers = { onStop: () => boolean; onCancelRestart?: () => boolean; onStopTask?: (id: string) => boolean; onOpenTask?: (id: string) => Promise<boolean>; onUndoShortcut?: () => Promise<boolean>; onContinueOff?: () => boolean; onQuiet?: () => boolean; onRestart: (o: { force: boolean }) => { restarting: boolean; asked?: string }; restarting?: () => boolean; onHear: (text: string) => boolean; onSay?: (text: string) => boolean; onTour?: (id: string, state: string) => void; onDictated?: (prompt: string) => void; onReset: () => Promise<string[]>; onSpeed?: (speed: number) => void; onSettings?: (s: Settings) => void };
// 자동 실행(LaunchAgent)으로 돌고 있으면 종료해도 바로 다시 켜진다
export const SUPERVISED = process.env.VS_SUPERVISED === "1";

export function startDashboard(h: Handlers) {
  // 켤 때의 커밋 (src/running.ts). 시험용으로 다른 포트에 띄운 것은 켜진 에이드의 기록을 덮지 않는다
  if (DASHBOARD_PORT === 8820 || process.env.AIDE_RUNNING_FILE) recordRunning();
  const html = resolve("dashboard/index.html");
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");

    if (url.pathname === "/mcp") return void handleMcp(req, res);
    if (url.pathname.startsWith("/mcp/")) return void handleMcp(req, res, decodeURIComponent(url.pathname.slice(5)));

    if (url.pathname === "/") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      return res.end(readFileSync(html)); // 매번 읽어서 고치면 새로고침만으로 반영
    }

    if (url.pathname === "/events") {
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
      const send = (type: string, data: unknown) => res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
      send("snapshot", live);
      const onEvent = (e: unknown) => send("event", e);
      const onMode = (m: unknown) => send("mode", m);
      bus.on("event", onEvent);
      bus.on("mode", onMode);
      const ping = setInterval(() => res.write(": ping\n\n"), 15000);
      req.on("close", () => {
        bus.off("event", onEvent);
        bus.off("mode", onMode);
        clearInterval(ping);
      });
      return;
    }

    if (url.pathname.startsWith("/shot/")) {
      const p = shotPath(url.pathname.slice(6));
      if (!existsSync(p)) return res.writeHead(404).end();
      res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "max-age=3600" });
      return res.end(readFileSync(p));
    }

    if (url.pathname === "/api/settings") {
      const send = () => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ values: settings(), defaults: DEFAULTS, paths: PATHS }));
      };
      if (req.method !== "POST") return send();
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        try {
          const s = updateSettings(JSON.parse(body || "{}"));
          h.onSettings?.(s); // 상자에 바로 반영 (히스토리 항상 보여주기)
          // 줄인 값은 바로 적용해서 오래된 파일을 지운다
          keepNewest(PATHS.keepRecordings, s.keepRecordings, (f) => /^utt-.*\.(caf|wav)$/.test(f));
          keepNewest(PATHS.keepScreenshots, s.keepScreenshots, (f) => f.endsWith(".png"));
          if (live.events.length > s.keepHistory) live.events.splice(0, live.events.length - s.keepHistory);
        } catch {}
        send();
      });
      return;
    }

    // Finder에서 보기: 설정에 있는 경로만 연다 (아무 경로나 열지 않게)
    if (url.pathname === "/api/reveal" && req.method === "POST") {
      const key = url.searchParams.get("key") as keyof typeof PATHS;
      const p = PATHS[key];
      if (!p) return res.writeHead(400).end();
      if (!existsSync(p) && !p.endsWith(".jsonl")) mkdirSync(p, { recursive: true });
      // 폴더는 열고, 파일은 Finder에서 선택된 상태로 보여준다
      const isFile = existsSync(p) && statSync(p).isFile();
      spawn("open", isFile ? ["-R", p] : [existsSync(p) ? p : resolve(p, "..")], { stdio: "ignore" });
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ opened: p }));
    }

    // 프로젝트 기억: 보기 / 지우기 / 이름·별칭 바꾸기
    if (url.pathname === "/api/memory") {
      const send = () => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ projects: listProjects(), file: memoryFile }));
      };
      if (req.method !== "POST") return send();
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        try {
          const b = JSON.parse(body || "{}");
          if (b.action === "deleteNote") deleteNote(b.projectId, b.noteId);
          if (b.action === "deleteProject") deleteProject(b.projectId);
          if (b.action === "update") updateProject(b.projectId, { name: b.name, aliases: b.aliases });
        } catch {}
        send();
      });
      return;
    }

    if (url.pathname === "/api/info") {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ supervised: SUPERVISED, pid: process.pid, startedAt: STARTED, restarting: !!h.restarting?.() }));
    }

    if (url.pathname === "/api/restart" && req.method === "POST") {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        let force = false;
        try { force = JSON.parse(body || "{}").force === true; } catch {}
        const out = SUPERVISED ? h.onRestart({ force }) : { restarting: false };
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(out));
      });
      return;
    }

    if (url.pathname === "/api/restart/cancel" && req.method === "POST") {
      const cancelled = !!h.onCancelRestart?.();
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ cancelled }));
    }

    if (url.pathname === "/api/hear" && req.method === "POST") {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        let text = "";
        try {
          text = String(JSON.parse(body || "{}").text ?? "");
        } catch {}
        const accepted = !!text.trim() && h.onHear(text.slice(0, 500));
        res.writeHead(accepted ? 202 : 409, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ accepted }));
      });
      return;
    }

    // 지식 지도가 걸음을 틀 때 그 말을 에이드 목소리로 읽는다 (모델 없이, 2026-12-06). 커맨드 센터가 /api/aide/say로 넘겨준다.
    if (url.pathname === "/api/say" && req.method === "POST") {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        let text = "";
        try { text = String(JSON.parse(body || "{}").text ?? ""); } catch {}
        const accepted = !!text.trim() && !!h.onSay?.(text.slice(0, 1000));
        res.writeHead(accepted ? 202 : 409, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ accepted }));
      });
      return;
    }

    // a tour says it is showing and saying (src/tour/tour.mjs): nothing else is asked or read meanwhile (src/show.ts Narration)
    if (url.pathname === "/api/tour" && req.method === "POST") {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        try { const j = JSON.parse(body || "{}"); if (j.id) h.onTour?.(String(j.id), String(j.state)); } catch {}
        res.writeHead(204); res.end();
      });
      return;
    }

    if (url.pathname === "/api/reset" && req.method === "POST") {
      h.onReset().then(
        (undone) => (res.writeHead(200, { "Content-Type": "application/json" }), res.end(JSON.stringify({ reset: true, undone }))),
        (e) => (res.writeHead(500, { "Content-Type": "application/json" }), res.end(JSON.stringify({ reset: false, error: String(e?.message ?? e) }))),
      );
      return;
    }

    // 활동 상자에서 메모 한 줄 고치기 {pack, index, text}. text가 비면 지운다.
    if (url.pathname === "/api/memory" && req.method === "POST") {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        let ok = false;
        try {
          const b = JSON.parse(body || "{}");
          const text = String(b.text ?? "").trim();
          // 지원자 프로필의 한 항목: key(경로)로 고친다. 팩 메모: index로 고친다.
          ok = b.pack === "profile" && b.key ? editEntry(String(b.key), text) : editMemory(String(b.pack), Number(b.index), text ? text : null);
        } catch {}
        res.writeHead(ok ? 200 : 400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok }));
      });
      return;
    }

    // 말 속도: GET은 지금 배속, POST {speed}는 바꾸기
    if (url.pathname === "/api/voice") {
      const send = () => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ speed: getSpeed() }));
      };
      if (req.method !== "POST") return send();
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        try { const b = JSON.parse(body || "{}"); if (Number(b.speed)) setSpeed(Number(b.speed)); } catch {}
        h.onSpeed?.(getSpeed());
        send();
      });
      return;
    }

    // Claude Code 받아쓰기: 숨은 Claude Code의 프롬프트 훅이 받아쓴 글을 여기로 보낸다 (cc/voice.ts)
    if (url.pathname === "/api/dictated" && req.method === "POST") {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        let prompt = "";
        try { prompt = String(JSON.parse(body || "{}").prompt ?? ""); } catch {}
        h.onDictated?.(prompt.slice(0, 20000));
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end("{}");
      });
      return;
    }

    // the ↗ of Aide's box: Command Center's Aide › 지금 at this turn, in the tab already open (src/open-cc.ts). ?view=work: the work board ("확인 필요 N")
    if (url.pathname === "/api/cc/open" && req.method === "POST") {
      void openCommandCenter(Number(url.searchParams.get("turn")) || 0, url.searchParams.get("view") === "work" ? { view: "work", kept: url.searchParams.get("kept") === "1" } : {}).then((how) => { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify({ how })); });
      return;
    }

    if (url.pathname === "/api/quiet" && req.method === "POST") {
      const quieted = h.onQuiet ? h.onQuiet() : false;
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ quieted }));
    }

    // 역할 상자의 버튼 (로그인하기, 탭 열기): 전용 크롬에서 미리 채우는 탭을 앞으로 띄운다 (2026-11-27)
    if (url.pathname === "/api/role/open" && req.method === "POST") {
      const task = String(url.searchParams.get("task") ?? "");
      let ok = false;
      if (!task.startsWith("prefill:") && h.onOpenTask) { // a Writer's background tab in the user's Chrome (cc/main.ts openTask)
        void h.onOpenTask(task).catch(() => false).then((ok) => { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify({ ok })); });
        return;
      }
      try {
        const job = task.replace(/^prefill:/, "");
        const home = process.env.AIDE_HOME ?? resolve(process.env.HOME ?? "", ".aide");
        const j = JSON.parse(readFileSync(resolve(home, "work", "prefill", "jobs", `${job}.json`), "utf8"));
        const port = Number(process.env.VS_CDP_PORT ?? 9444);
        if (j.tab) { ok = true; void fetch(`http://127.0.0.1:${port}/json/activate/${j.tab}`).catch(() => null); }
        // the window comes up with its tab; Aide's Chrome (its own process) comes in front
        const ps = spawn("sh", ["-c", `ps -axo pid=,command= | grep -- "--remote-debugging-port=${port}" | grep -v -- "--type=" | grep -v grep | awk '{print $1}' | head -1`]);
        let pid = ""; ps.stdout.on("data", (d) => (pid += d));
        ps.on("close", () => { if (pid.trim()) spawn("osascript", ["-l", "JavaScript", "-e", `ObjC.import('AppKit'); $.NSRunningApplication.runningApplicationWithProcessIdentifier(${Number(pid.trim())}).activateWithOptions(2)`]); });
      } catch {}
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ ok }));
    }

    // the box's "이건 아니야" on a shortcut: undo it and let the main decide the same words (2026-12-04)
    if (url.pathname === "/api/shortcut/undo" && req.method === "POST") {
      void (h.onUndoShortcut ? h.onUndoShortcut() : Promise.resolve(false)).catch(() => false).then((undone) => { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify({ undone })); });
      return;
    }

    // ✕ on "이어서: …": the next words start fresh, not as an answer to Aide's last question (2026-12-04)
    if (url.pathname === "/api/continue/off" && req.method === "POST") {
      const off = h.onContinueOff ? h.onContinueOff() : false;
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ off }));
    }

    if (url.pathname === "/api/stop" && req.method === "POST") {
      const task = url.searchParams.get("task"); // 역할 상자의 멈추기: 그 역할만
      const stopped = task ? !!h.onStopTask?.(task) : h.onStop();
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ stopped }));
    }

    res.writeHead(404).end();
  });
  server.listen(DASHBOARD_PORT, "127.0.0.1");
  return `http://127.0.0.1:${DASHBOARD_PORT}`;
}
