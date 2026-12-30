// Local dashboard: http://127.0.0.1:8820
//   /            screen (live + settings)
//   /events      live events (Server-Sent Events)
//   /shot/<id>   screenshot
//   POST /api/stop  stop what is being done now
//   POST /api/restart {force}  Command Center's "Restart": the same path as the main's restart (src/restart.ts press) → {restarting, asked?}
//   POST /api/restart/cancel  abort a restart that is on its way (the red button in the progress box, until saving)
//   POST /api/memory {pack,index,text}  fix one memo line (empty text deletes it)
//   POST /api/hear  {text}  one remark as typed text instead of speech (automatic rehearsal check, later the Command Center input field)
//   POST /api/reset  return conversation state and stage to the beginning; if the rehearsal ledger is on, also revert what was left behind (records, to-dos, sent replies)
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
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
// If running under auto-start (LaunchAgent), it comes right back up even after quitting
export const SUPERVISED = process.env.VS_SUPERVISED === "1";

export function startDashboard(h: Handlers) {
  // The commit at startup (src/running.ts). One launched on another port for testing doesn't overwrite the running Aide's record
  if (DASHBOARD_PORT === 8820 || process.env.AIDE_RUNNING_FILE) recordRunning();
  const html = resolve("dashboard/index.html");
  const answer = (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://localhost");

    if (url.pathname === "/mcp") return void handleMcp(req, res);
    if (url.pathname.startsWith("/mcp/")) return void handleMcp(req, res, decodeURIComponent(url.pathname.slice(5)));

    if (url.pathname === "/") {
      // an installed copy comes without this page (its screen is Command Center)
      if (!existsSync(html)) return res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }).end("Aide is running. There is no page here.");
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      return res.end(readFileSync(html)); // Read it every time, so that edits take effect with just a refresh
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
          h.onSettings?.(s); // Apply to the box right away (always show history)
          // A reduced value is applied right away, deleting old files
          keepNewest(PATHS.keepRecordings, s.keepRecordings, (f) => /^utt-.*\.(caf|wav)$/.test(f));
          keepNewest(PATHS.keepScreenshots, s.keepScreenshots, (f) => f.endsWith(".png"));
          if (live.events.length > s.keepHistory) live.events.splice(0, live.events.length - s.keepHistory);
        } catch {}
        send();
      });
      return;
    }

    // Show in Finder: open only paths that are in the settings (so that not just any path gets opened)
    if (url.pathname === "/api/reveal" && req.method === "POST") {
      const key = url.searchParams.get("key") as keyof typeof PATHS;
      const p = PATHS[key];
      if (!p) return res.writeHead(400).end();
      if (!existsSync(p) && !p.endsWith(".jsonl")) mkdirSync(p, { recursive: true });
      // Open folders; show files as selected in Finder
      const isFile = existsSync(p) && statSync(p).isFile();
      spawn("open", isFile ? ["-R", p] : [existsSync(p) ? p : resolve(p, "..")], { stdio: "ignore" });
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ opened: p }));
    }

    // Project memory: view / delete / change name and aliases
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

    // When the knowledge map plays a step, read those words in Aide's voice (without a model, 2026-12-06). Command Center passes it on via /api/aide/say.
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

    // Fix one memo line from the activity box {pack, index, text}. If text is empty, delete it.
    if (url.pathname === "/api/memory" && req.method === "POST") {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        let ok = false;
        try {
          const b = JSON.parse(body || "{}");
          const text = String(b.text ?? "").trim();
          // One item of the applicant profile: fix by key (path). Pack memo: fix by index.
          ok = b.pack === "profile" && b.key ? editEntry(String(b.key), text) : editMemory(String(b.pack), Number(b.index), text ? text : null);
        } catch {}
        res.writeHead(ok ? 200 : 400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok }));
      });
      return;
    }

    // Speech speed: GET returns the current multiplier, POST {speed} changes it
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

    // Claude Code dictation: the hidden Claude Code's prompt hook sends the transcribed text here (cc/voice.ts)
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

    // the ↗ of Aide's box: Command Center's Aide › Now at this turn, in the tab already open (src/open-cc.ts). ?view=work: the work board ("N to check")
    if (url.pathname === "/api/cc/open" && req.method === "POST") {
      void openCommandCenter(Number(url.searchParams.get("turn")) || 0, url.searchParams.get("view") === "work" ? { view: "work", kept: url.searchParams.get("kept") === "1" } : {}).then((how) => { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify({ how })); });
      return;
    }

    if (url.pathname === "/api/quiet" && req.method === "POST") {
      const quieted = h.onQuiet ? h.onQuiet() : false;
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ quieted }));
    }

    // Buttons in the role box (Log in, Open tab): bring the tab being pre-filled in the dedicated Chrome to the front (2026-11-27)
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

    // the box's "Not this" on a shortcut: undo it and let the main decide the same words (2026-12-04)
    if (url.pathname === "/api/shortcut/undo" && req.method === "POST") {
      void (h.onUndoShortcut ? h.onUndoShortcut() : Promise.resolve(false)).catch(() => false).then((undone) => { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify({ undone })); });
      return;
    }

    // ✕ on "Continuing: …": the next words start fresh, not as an answer to Aide's last question (2026-12-04)
    if (url.pathname === "/api/continue/off" && req.method === "POST") {
      const off = h.onContinueOff ? h.onContinueOff() : false;
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ off }));
    }

    if (url.pathname === "/api/stop" && req.method === "POST") {
      const task = url.searchParams.get("task"); // Stop in the role box: that role only
      const stopped = task ? !!h.onStopTask?.(task) : h.onStop();
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ stopped }));
    }

    res.writeHead(404).end();
  };
  // A request that cannot be answered fails alone: thrown out of here it would take the whole of Aide down (2026-12-29)
  const server = createServer((req, res) => {
    try { answer(req, res); } catch (e) {
      console.error(`  (local server: ${req.method} request failed: ${(e as Error)?.message ?? e})`);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  });
  server.listen(DASHBOARD_PORT, "127.0.0.1");
  return `http://127.0.0.1:${DASHBOARD_PORT}`;
}
