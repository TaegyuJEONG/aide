import subprocess
"""Command Center local server: serves app.html and a JSON API.

Binds to 127.0.0.1 only. Data sources are read live and cached; a background
thread refreshes the snapshot so the page never waits on slow APIs.

Run: python3 -m cc.server [--port 8800]
"""
import argparse
import json
import os
import re
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from datetime import date

from cc import agenttree, aide, brain, collectors, services, sessions
from cc import memmap
from cc import workboard
from cc.later import LaterStore
from cc.backlog import BacklogStore
from cc import instr, memuse, memview, running
from cc import firstrun
from cc import agents
from cc import fundraising
from cc import memsuggest, ownprojects
from cc import demo  # first-run example: the demo form and the example board cards (cc/demo.py)
from cc import packs as aide_packs
from cc.ideas import STAGES as IDEA_STAGES, IdeaStore, task_from
from cc.projects import PROJECTS
from cc.tasks import STATUSES, TaskStore

ROOT = Path(__file__).resolve().parent.parent
# CC_DATA: start with a different data folder (e.g. fake data for a demo). CC_NO_REFRESH=1: don't read the real services (GitHub, Vercel, Search Console…) and use only that folder's snapshot.
DATA = Path(os.environ["CC_DATA"]).expanduser() if os.environ.get("CC_DATA") else ROOT / "data"
NO_REFRESH = os.environ.get("CC_NO_REFRESH") == "1"
APP_HTML = ROOT / "cc" / "app.html"
WELCOME_HTML = ROOT / "cc" / "welcome.html"  # first run only (cc/firstrun.py)
# Docs (2026-12-07): the top bar's "Docs" opens /docs, a text page that reads the aide repo's spec chapters
# (docs/spec/*.md) as they are, so the docs are written once, in the spec, and checked by its scripts/spec.mts.
DOCS_HTML = ROOT / "cc" / "docs.html"
DOCS_DIR = aide.AIDE_DIR / "docs" / "spec"
DOC_NAME = re.compile(r"^(\d\d-[a-z0-9-]+|README)\.md$")
# Figures (2026-12-09): a chapter may show an SVG from docs/spec/figures with a markdown image line. Served as an image under a
# sandbox CSP, so nothing in it runs even when opened on its own ("View larger").
FIG_NAME = re.compile(r"^[a-z0-9-]+\.svg$")
FIG_HEADERS = {"Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox", "X-Content-Type-Options": "nosniff"}


def aide_locale():
    """Aide's one language setting (aide config/settings.json "locale"): the page follows it."""
    return "en-US"  # this version is English only


def page(path):
    """A page with Aide's language in its <head>: every page follows the setting, and in English no Korean is painted."""
    # English: hide the page from the very first byte, so stored Korean is never painted; aide-lang.js shows it when ready
    early = (f"<script>window.AIDE_LOCALE={json.dumps(aide_locale()).replace('<', '')}</script>"
             "<style>html.tr-boot body{visibility:hidden}[data-trwait]{visibility:hidden}</style><script>(()=>{const l=localStorage;"
             "const en=String(window.AIDE_LOCALE||'').startsWith('en');if(l.getItem('cc-lang')==='en'||(en&&l.getItem('cc-lang-setting')!=='en'))"
             "document.documentElement.classList.add('tr-boot')})()</script><script src=\"/aide-lang.js\"></script>")
    return path.read_text(encoding="utf-8").replace("<head>", "<head>" + early, 1).encode()


def translate(texts):
    """Korean UI text → English through Aide's translator and its cache (aide src/lang.mjs). Stored data is not changed."""
    texts = [str(t)[:3000] for t in texts][:120]
    try:
        r = subprocess.run(["node", str(aide.AIDE_DIR / "src" / "lang.mjs")], input=json.dumps(texts), capture_output=True,
                           text=True, timeout=150, env={**os.environ, "VS_LOCALE": "en-US"}, check=True)
        return json.loads(r.stdout)
    except (OSError, ValueError, subprocess.SubprocessError):
        return ["(English text not available)" if re.search("[가-힣]", t) else t for t in texts]


def _korean_strings(v, out):
    if isinstance(v, str):
        if re.search("[가-힣]", v) and len(v) <= 400:
            out.add(v.strip())
    elif isinstance(v, list):
        for x in v:
            _korean_strings(x, out)
    elif isinstance(v, dict):
        for k, x in v.items():
            if k not in ("path", "file", "url", "session", "id"):
                _korean_strings(x, out)


def warm_english(port):
    """Pre-translate what the screens show (2026-12-11): English cards are ready before the page asks, not 2 minutes after.
    Only while Aide's language is English; repeats, since new cards keep coming."""
    time.sleep(5)
    while True:
        if aide_locale().lower().startswith("en"):
            found = set()
            for path in ("/api/work-board", "/api/tasks", "/api/packs", "/api/services", "/api/overview", "/api/ideas",
                         "/api/aide/tasks", "/api/aide/memory", "/api/aide/skills", "/api/aide/memview?kind=use", "/api/aide/memview?kind=project"):
                try:
                    _korean_strings(json.loads(urllib.request.urlopen(f"http://127.0.0.1:{port}{path}", timeout=20).read()), found)
                except Exception:  # noqa: BLE001 — a screen that is not there is skipped
                    pass
            batch, size = [], 0  # small enough to be answered within translate()'s time limit
            for t in sorted(found):
                if batch and (len(batch) >= 100 or size + len(t) > 12000):
                    translate(batch)
                    batch, size = [], 0
                batch.append(t)
                size += len(t)
            if batch:
                translate(batch)
        time.sleep(180)


def docs_list():
    """Every chapter in the spec folder: file, number, title (its first '# ' line) and its 공개 (public) line."""
    out = []
    for p in sorted(DOCS_DIR.glob("*.md")):
        if not DOC_NAME.match(p.name):
            continue
        text = p.read_text(encoding="utf-8")
        title = next((l[2:].strip() for l in text.splitlines() if l.startswith("# ")), p.stem)
        public = next((l.split("·")[0].strip() for l in text.splitlines() if l.startswith("공개:")), "")
        out.append({"file": p.name, "num": p.name[:2] if p.name[:2].isdigit() else "", "title": title, "public": public})
    return {"dir": str(DOCS_DIR).replace(str(Path.home()), "~"), "chapters": out}
SNAPSHOT_PATH = DATA / "snapshot.json"
REFRESH_SECONDS = 15 * 60

store = TaskStore(DATA / "tasks.json", seed=ROOT / "seed_tasks.json")
ideas = IdeaStore(DATA / "ideas.json")
later = LaterStore(DATA / "later.json")
backlog = BacklogStore(DATA / "backlog.json")


def _fill_idea_language(idea_id):
    """Fill whichever language is missing (title, pitch) in the background; the page hears the change live.
    What the user said ("said") stays as it was said."""
    try:
        i = ideas.get(idea_id)
        for src, dst in (("ko", "en"), ("en", "ko")):
            fields = {f"{k}_{src}": i[f"{k}_{src}"] for k in ("title", "pitch") if i.get(f"{k}_{src}") and not i.get(f"{k}_{dst}")}
            if fields:
                out = brain.translate(fields, dst)
                i = ideas.update(idea_id, {k: v for k, v in out.items() if k.endswith(f"_{dst}") and isinstance(v, str)})
    except Exception as e:  # noqa: BLE001 — the idea is saved; only the other language is missing
        print("idea translate failed:", type(e).__name__)


def _idea_saved(idea):
    threading.Thread(target=_fill_idea_language, args=(idea["id"],), daemon=True).start()
    return idea
_snapshot = {"data": None, "running": set()}  # running: source keys being read now, e.g. "github/misc"
_snapshot_lock = threading.Lock()


def _load_snapshot():
    if SNAPSHOT_PATH.exists():
        try:
            _snapshot["data"] = json.loads(SNAPSHOT_PATH.read_text())
        except ValueError:
            pass


def refresh_snapshot(project=None):
    """Read every source again, or only one project's. A source already being read is not started twice."""
    if NO_REFRESH:
        _load_snapshot()
        return
    with _snapshot_lock:
        jobs = [j for j in collectors.plan(project) if collectors.key(*j) not in _snapshot["running"]]
        _snapshot["running"].update(collectors.key(*j) for j in jobs)
    if not jobs:
        return
    try:
        results = collectors.run(jobs)
        with _snapshot_lock:
            data = collectors.merge(_snapshot["data"], results, full=project is None)
            DATA.mkdir(exist_ok=True)
            SNAPSHOT_PATH.write_text(json.dumps(data, ensure_ascii=False))
            _snapshot["data"] = data
    finally:
        with _snapshot_lock:
            _snapshot["running"].difference_update(collectors.key(*j) for j in jobs)


def sources():
    """What each project reads, how, how often, and how the last read went."""
    snap = _snapshot["data"] or {}
    meta = snap.get("sources") or {}
    running = set(_snapshot["running"])
    rows = []
    for p in PROJECTS:
        items = []
        for name, pid in collectors.plan(p["id"]):
            k = collectors.key(name, pid)
            items.append({"id": name, "key": k, **{f: v for f, v in collectors.SOURCE_INFO[name].items() if f != "detail"},
                          "detail": collectors.detail(name, p), "running": k in running, **(meta.get(k) or {})})
        rows.append({"id": p["id"], "name": p["name"], "icon": p.get("icon"), "sources": items,
                     "running": any(i["running"] for i in items)})
    return {
        "every_minutes": REFRESH_SECONDS // 60, "no_refresh": NO_REFRESH,
        "generated_at": snap.get("generated_at"), "running": sorted(running),
        "projects": rows,
        "services": services.sources(),
    }


def _refresh_loop():
    while True:
        refresh_snapshot()
        time.sleep(REFRESH_SECONDS)


def _activity(limit=80):
    """One timeline of commits and conversations, newest first."""
    if NO_REFRESH:  # When started with demo data, the real conversation and commit records are not shown
        return []
    snap = _snapshot["data"] or {}
    items = []
    for pid, repo in (snap.get("repos") or {}).items():
        if isinstance(repo, dict):
            for c in repo.get("commits", []):
                items.append({"at": c["at"], "project": pid, "kind": "commit", "text": c["subject"], "ref": c["sha"]})
    for s in sessions.index(14):
        items.append({
            "at": s["start"], "project": s["project"], "kind": s["tool"],
            "text": s["title"], "ref": f"{s['messages']} messages", "path": s["path"],
        })
    items.sort(key=lambda i: i["at"] or "", reverse=True)
    return items[:limit]


# Command Center path → Aide path. Changes always go through the running Aide,
# never straight to its files, because Aide keeps them in memory and would overwrite.
AIDE_POSTS = {
    "/api/aide/settings": "/api/settings",
    "/api/aide/memory": "/api/memory",
    "/api/aide/stop": "/api/stop",
    "/api/aide/restart": "/api/restart",
    "/api/aide/reveal": "/api/reveal",
    "/api/aide/hear": "/api/hear",  # A popup button = saying those words to Aide
    "/api/aide/say": "/api/say",    # When the knowledge map plays a step, say those words in Aide's voice (without a model)
}


SETTINGS_PANES = {
    "files": "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles",
    "folders": "x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders",
    "accessibility": "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
    "screen": "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
    "microphone": "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
}


# ---------- live: tell open pages what changed, so they reload it without a refresh ----------
BOOT_ID = f"{os.getpid()}-{int(time.time())}"  # a new id means the server restarted, maybe with new code
_live = {"version": 0, "changed": {}}  # changed: kind -> version it last changed at
_live_cond = threading.Condition()


def _watched():
    """kind -> files whose change the page should hear about."""
    files = {"tasks": [DATA / "tasks.json"], "ideas": [DATA / "ideas.json"], "snapshot": [SNAPSHOT_PATH], "app": [APP_HTML]}
    try:
        home = services._home() / "services"
        for d in home.iterdir() if home.is_dir() else []:
            files[f"service:{d.name}"] = [d / "records.jsonl", d / "sync.json"]
    except Exception:  # noqa: BLE001 — no Aide home yet: nothing to watch there
        pass
    return files


def _mtimes(files):
    out = {}
    for kind, paths in files.items():
        out[kind] = tuple(p.stat().st_mtime_ns if p.exists() else 0 for p in paths)
    return out


def _watch_loop():
    seen = _mtimes(_watched())
    while True:
        time.sleep(1)
        now = _mtimes(_watched())
        kinds = [k for k, v in now.items() if seen.get(k) != v]
        seen = now
        if not kinds:
            continue
        if "snapshot" in kinds and not _snapshot["running"]:
            with _snapshot_lock:
                _load_snapshot()  # written by someone else (or by us: then it is the same data)
        with _live_cond:
            _live["version"] += 1
            for k in kinds:
                _live["changed"][k] = _live["version"]
            _live_cond.notify_all()


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def _send(self, status, body, content_type="application/json", headers=None):
        payload = body if isinstance(body, bytes) else json.dumps(body, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", f"{content_type}; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(payload)

    def _body(self):
        length = int(self.headers.get("Content-Length") or 0)
        return json.loads(self.rfile.read(length) or b"{}")

    def do_GET(self):
        url = urlparse(self.path)
        query = parse_qs(url.query)
        if url.path in ("/", "/index.html"):
            # First run (cc/firstrun.py): the welcome comes first, until it is done. "?all" opens Command Center anyway.
            if "all" not in url.query.split("&") and firstrun.active(aide.aide_home()[0]):
                return self._send(302, b"", "text/html", {"Location": "/welcome"})
            return self._send(200, page(APP_HTML), "text/html")
        if url.path in ("/welcome", "/welcome/"):
            return self._send(200, WELCOME_HTML.read_bytes(), "text/html")
        if url.path == "/api/fundraising/state":  # Fundraising: the example project's profile, answers, programs, shortlist, backlog (cc/fundraising.py)
            return self._send(200, fundraising.sample() if "sample=1" in url.query.split("&") else fundraising.state(aide.aide_home()[0], backlog.list()))
        if url.path.startswith("/demo/"):  # the example application form (cc/demo/) for first-run steps 6-12
            name = url.path[len("/demo/"):]
            hit = demo.page(name)
            return self._send(200, hit[0], hit[1]) if hit else self._send(404, {"error": "not found"})
        if url.path == "/api/firstrun/picker":  # the last page's projects (cc/firstrun.py picker)
            return self._send(200, firstrun.listed(aide.aide_home()[0], "github=1" in url.query.split("&")))
        if url.path == "/api/firstrun/meet":  # after the pick: the part of the project Aide is naming (cc/meet.js)
            return self._send(200, firstrun.meet(aide.aide_home()[0]))
        if url.path == "/api/firstrun":
            home = aide.aide_home()[0]
            firstrun.read_ahead(home)
            return self._send(200, firstrun.beat(home) if "beat=1" in url.query.split("&") else firstrun.view(home))
        if url.path in ("/memuse.js", "/memuse.css", "/aide-lang.js", "/fundraising.js", "/project-tab.js", "/first-bar.js", "/first-nav.js", "/clock.js", "/welcome-ring.js", "/agenttree.js", "/agenttree.css", "/agents.js", "/agents.css", "/meet.js"):  # Storage and use under Aide › Memory (cc/memuse.js)
            return self._send(200, (ROOT / "cc" / url.path[1:]).read_bytes(), "text/css" if url.path.endswith(".css") else "text/javascript")
        if url.path in ("/docs", "/docs/"):
            return self._send(200, page(DOCS_HTML), "text/html")
        if url.path == "/api/stale":  # Things running an old version (cc/running.py): the "Restart" banner at the top of the screen
            names = running.stale()
            return self._send(200, {"stale": names, "changes": running.changes(names)})
        if url.path == "/api/docs":
            return self._send(200, docs_list())
        if agents.HAT.match(url.path):  # the agents' hats, the same pictures as on Aide's cards (cc/agents.py)
            hat = agents.HATS / f"{agents.HAT.match(url.path)[1]}-rest.png"
            return self._send(200, hat.read_bytes(), "image/png") if hat.is_file() else self._send(404, {"error": "no such hat"})
        if url.path == "/api/aide/agents":  # each agent's job, folders and tools; read only here (cc/agents.py)
            return self._send(200, agents.view())
        if re.fullmatch(r"/figures/gat-[a-z]+-(rest|think)\.webp", url.path):  # the agents' faces (project-tab.js)
            face = Path(__file__).resolve().parents[2] / "scripts/preview" / url.path[1:]
            if face.is_file():
                return self._send(200, face.read_bytes(), "image/webp")
        if url.path.startswith("/api/docs/figures/"):
            name = url.path[len("/api/docs/figures/"):]
            if not FIG_NAME.match(name) or not (DOCS_DIR / "figures" / name).is_file():
                return self._send(404, {"error": "no such figure"})
            return self._send(200, (DOCS_DIR / "figures" / name).read_bytes(), "image/svg+xml", FIG_HEADERS)
        if url.path.startswith("/api/docs/"):
            name = url.path[len("/api/docs/"):]
            if not DOC_NAME.match(name) or not (DOCS_DIR / name).is_file():
                return self._send(404, {"error": "no such chapter"})
            return self._send(200, (DOCS_DIR / name).read_bytes(), "text/plain")
        if url.path == "/api/overview":
            return self._send(200, {
                "snapshot": _snapshot["data"],
                "refreshing": bool(_snapshot["running"]),
                "tasks": store.all(),
                "statuses": STATUSES,
                "sessions_by_day": sessions.per_day(14),
            })
        if url.path == "/api/work-board":  # Work board (Command Center's first screen, aide D56): what aide src/cc/workboard.mjs made
            return self._send(200, workboard.board())
        if url.path == "/api/work-board/extra":  # The missing-items line (Docs·Commit·Push) and the Later line: the board screen reads them together
            return self._send(200, {"gaps": workboard.gaps(), "later": later.list(), "backlog": backlog.list()})
        if url.path == "/api/work-board/turn":  # The Aide box's 'Needs checking N' (aide 10.51)
            return self._send(200, workboard.turn())
        if url.path == "/api/live":
            return self._live_events()
        if url.path == "/api/ideas":
            return self._send(200, {"ideas": ideas.all(), "stages": IDEA_STAGES})
        if url.path == "/api/costs":  # no cost figures here: an empty list rather than an error on every page
            return self._send(200, {"providers": {}})
        if url.path == "/api/sources":
            return self._send(200, sources())
        if url.path == "/api/activity":
            return self._send(200, _activity())
        if url.path == "/api/search":
            q = (query.get("q") or [""])[0]
            return self._send(200, sessions.search(q) if q.strip() else [])
        if url.path.startswith("/api/aide/"):
            return self._aide_get(url.path[len("/api/aide/"):])
        if url.path == "/api/packs":  # Aide › Packs: pack folders, read only (cc/packs.py)
            return self._send(200, aide_packs.all_packs())
        if url.path == "/api/own-projects":  # the tabs of the user's own projects, read only (cc/ownprojects.py)
            return self._send(200, ownprojects.projects(aide.aide_home()[0]))
        if url.path == "/api/own-projects/suggest":  # what a project's past chats suggest to remember; the first look reads them (cc/memsuggest.py)
            if not self._own_page():
                return self._send(403, {"error": "forbidden"})
            q = parse_qs(url.query)
            try:
                return self._send(200, memsuggest.view(aide.aide_home()[0], q.get("id", [""])[0], q.get("again", [""])[0] == "1"))
            except KeyError as e:
                return self._send(404, {"error": str(e).strip("'")})
        if url.path == "/api/services":
            return self._send(200, services.manifests())
        if url.path.startswith("/api/services/"):
            parts = url.path.split("/")[3:]
            try:
                if len(parts) != 2:
                    raise KeyError(url.path)
                services.sync_if_due(*parts)
                return self._send(200, services.pipeline(*parts))
            except KeyError:
                return self._send(404, {"error": "no such view"})
        return self._send(404, {"error": "not found"})

    def _own_page(self):
        """Asked by this server's own page on this Mac, not by another site open in the browser."""
        host, origin = self.headers.get("Host") or "", self.headers.get("Origin")
        return urlparse("//" + host).hostname in ("127.0.0.1", "localhost") and not (origin and urlparse(origin).netloc != host) \
            and self.headers.get("Sec-Fetch-Site") != "cross-site"

    def _sample_sources(self):
        """Data sources is a made-up list from the first moment of the walk until it ends, never the user's own."""
        return os.environ.get("VS_SAMPLE") == "1" or firstrun.active(aide.aide_home()[0])

    def _aide_get(self, name):
        if name == "status":
            return self._send(200, aide.status())
        if name == "history":
            return self._send(200, aide.history())
        # the walk's example data
        if name in ("tree", "skills") and (os.environ.get("VS_SAMPLE") == "1" or firstrun.example(aide.aide_home()[0])):
            from cc import demosample
            return self._send(200, demosample.tree(aide.aide_home()[0]) if name == "tree" else demosample.skills())
        if name == "connectors" and self._sample_sources():
            from cc import demosample
            return self._send(200, demosample.connectors())
        if name == "settings":
            return self._send(200, aide.settings())
        if name == "connectors":
            return self._send(200, aide.connectors())
        if name == "guard":
            return self._send(200, aide.guard())
        if name == "memory":
            return self._send(200, aide.drawers())
        if name == "skills":
            return self._send(200, aide.skills())
        if name == "tasks":
            return self._send(200, aide.tasks())
        if name.startswith("transcript"):
            q = parse_qs(urlparse(self.path).query)
            try:
                return self._send(200, aide.transcript((q.get("session") or [""])[0], (q.get("agent") or [""])[0]))
            except ValueError as e:
                return self._send(400, {"error": str(e)})
        if name.startswith("shot/"):
            p = aide.shot_path(name[len("shot/"):])
            if not p:
                return self._send(404, {"error": "no such screenshot"})
            self.send_response(200)
            self.send_header("Content-Type", "image/png")
            self.send_header("Cache-Control", "max-age=3600")
            self.end_headers()
            return self.wfile.write(p.read_bytes())
        if name == "events":
            return self._aide_events()
        if name in ("tree", "tree-chat", "tree-pic"):  # Settings › Agent tree (cc/agenttree.py), read only
            if not self._own_page():
                return self._send(403, {"error": "this server only answers its own page on 127.0.0.1"})
            q = parse_qs(urlparse(self.path).query)
            arg = lambda k: (q.get(k) or [""])[0]
            try:
                if name == "tree":
                    return self._send(200, agenttree.view(arg("session"), [d for d in arg("days").split(",") if d], arg("seen")))
                if name == "tree-chat":
                    return self._send(200, agenttree.chat(arg("session"), arg("agent"), arg("at"), int(arg("start")) if arg("start") else None, int(arg("count") or 60)))
                pic = agenttree.picture(arg("session"), arg("agent"))
                return self._send(200, pic.read_bytes(), "image/png") if pic else self._send(404, {"error": "no picture"})
            except KeyError:
                return self._send(404, {"error": "not found"})
            except ValueError as e:
                return self._send(400, {"error": str(e)})
        if name == "memview":
            # The memory map's side panel: reads only set places (cc/memview.py). Answers only this page on this Mac.
            if not self._own_page():
                return self._send(403, {"error": "this server only answers its own page on 127.0.0.1"})
            q = parse_qs(urlparse(self.path).query)
            arg = lambda k: (q.get(k) or [""])[0]
            try:
                return self._send(200, memview.view(arg("kind"), arg("a"), arg("b")))
            except KeyError:
                return self._send(404, {"error": "not found"})
            except OSError:
                return self._send(404, {"error": "could not read"})
        if name in ("memmap", "memmap-access", "memmap-text"):
            # Memory map: how Aide's memory wraps Claude Code's, who reads which part, and the recent reads (cc/memmap.py)
            q = parse_qs(urlparse(self.path).query)
            arg = lambda k: (q.get(k) or [""])[0]
            try:
                if name == "memmap":
                    return self._send(200, memmap.build(arg("project") or None))
                if name == "memmap-access":
                    return self._send(200, memmap.access(refresh=arg("refresh") == "1"))
                return self._send(200, memmap.text_of(arg("reader"), arg("key")))
            except ValueError as e:
                return self._send(400, {"error": str(e)})
        return self._send(404, {"error": "not found"})


    def _idea_post(self, parts, body):
        """/api/ideas/<id>[/note|/archive|/delete|/start]"""
        iid, act = parts[0], (parts[1] if len(parts) > 1 else "")
        if act == "note":
            return self._send(200, ideas.note(iid, body.get("text"), body.get("by") or "Command Center"))
        if act == "archive":
            return self._send(200, ideas.update(iid, {"archived": body.get("archived", True)}))
        if act == "delete":
            return self._send(200, ideas.delete(iid))
        if act == "start":
            # Starting an idea = its first card goes to the board's inbox; the idea remembers which card.
            idea = ideas.get(iid)
            if idea.get("task_id"):
                raise ValueError("this idea has already started")
            task = store.create(task_from(idea, body.get("area") or "Admin"))
            return self._send(200, {"idea": ideas.started(iid, task["id"]), "task": task})
        if not act:
            return self._send(200, _idea_saved(ideas.update(iid, body)))
        return self._send(404, {"error": "not found"})

    def _live_events(self):
        """One event per change: which kinds of data changed. The first event says which server this is."""
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        with _live_cond:
            seen = _live["version"]
        try:
            self.wfile.write(f"event: hello\ndata: {json.dumps({'boot': BOOT_ID})}\n\n".encode())
            self.wfile.flush()
            while True:
                with _live_cond:
                    _live_cond.wait_for(lambda: _live["version"] != seen, timeout=15)
                    kinds = [k for k, v in _live["changed"].items() if v > seen]
                    seen = _live["version"]
                # A comment line every 15 s keeps the connection open and finds a page that went away.
                self.wfile.write(f"event: changed\ndata: {json.dumps(kinds)}\n\n".encode() if kinds else b": ping\n\n")
                self.wfile.flush()
        except (OSError, ValueError):
            pass

    def _aide_events(self):
        """Pass Aide's live event stream through, so the page needs only one origin."""
        upstream = aide.open_events()
        if upstream is None:
            if os.environ.get("AIDE_BETA") == "1":  # no Aide behind the beta: 204 ends the stream, with no error
                self.send_response(204)
                self.end_headers()
                return
            return self._send(503, {"error": "Aide is off"})
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        try:
            while True:
                line = upstream.readline()
                if not line:
                    break
                self.wfile.write(line)
                if line in (b"\n", b"\r\n"):
                    self.wfile.flush()
        except (OSError, ValueError):
            pass
        finally:
            upstream.close()

    def do_POST(self):
        url = urlparse(self.path)
        try:
            body = self._body()
            if url.path == "/api/translate":
                origin = self.headers.get("Origin") or ""
                if origin and urlparse(origin).hostname not in ("localhost", "127.0.0.1"):
                    return self._send(403, {"error": "forbidden"})
                return self._send(200, {"texts": translate(body.get("texts") or [])})
            if url.path == "/api/firstrun":  # the welcome page: a project switch, or the next step (cc/firstrun.py)
                origin = self.headers.get("Origin") or ""
                if origin and urlparse(origin).hostname not in ("localhost", "127.0.0.1"):
                    return self._send(403, {"error": "forbidden"})
                try:
                    home = aide.aide_home()[0]
                    r = firstrun.change(home, body)
                    if demo.left(home) and not firstrun.example(home):  # the walk was left or got past its example: nothing of it stays
                        demo.board(home, {"phase": "clear"})
                    return self._send(200, r)
                except KeyError as e:
                    return self._send(400, {"error": str(e).strip("'")})
            if url.path == "/api/firstrun/ask":  # "Show me the switch": Aide's helper asks macOS (cc/firstrun.py ask_mac)
                origin = self.headers.get("Origin") or ""
                if origin and urlparse(origin).hostname not in ("localhost", "127.0.0.1"):
                    return self._send(403, {"error": "forbidden"})
                try:
                    firstrun.ask_mac(aide.aide_home()[0], str(body.get("ask") or ""), body.get("open") is True)
                    return self._send(200, {"ok": True})
                except KeyError as e:
                    return self._send(400, {"error": str(e).strip("'")})
            m = re.match(r"^/api/packs/([a-z0-9-]+)/setup$", url.path)
            if m:  # the pack card's "My materials": a path the user picked (cc/packs.py set_answer; same-origin only)
                origin = self.headers.get("Origin") or ""
                if origin and urlparse(origin).hostname not in ("localhost", "127.0.0.1"):
                    return self._send(403, {"error": "forbidden"})
                return self._send(200, aide_packs.set_answer(m.group(1), str(body.get("id") or ""), body.get("value")))
            if url.path == "/api/restart-cc":  # Command Center's part of the "Restart" banner: only from this page, and only when it is a launchd job
                origin = self.headers.get("Origin") or ""
                if not self.headers.get("Content-Type", "").startswith("application/json") or \
                        (origin and urlparse(origin).hostname not in ("localhost", "127.0.0.1")):
                    return self._send(403, {"error": "forbidden"})
                managed = os.getppid() == 1
                self._send(200, {"restarting": managed})
                if managed:
                    subprocess.Popen(["launchctl", "kickstart", "-k", f"gui/{os.getuid()}/" + os.environ.get("AIDE_CC_LABEL", "tech.talktoaide.aide.command-center")],
                                     start_new_session=True)
                return None
            if url.path == "/api/refresh":
                project = body.get("project")
                if project is not None and project not in collectors.BY_ID:
                    return self._send(400, {"error": "unknown project"})
                threading.Thread(target=refresh_snapshot, args=(project,), daemon=True).start()
                time.sleep(0.05)  # let it mark what it reads, so the answer already shows it running
                return self._send(202, {"ok": True, **sources()})
            if url.path == "/api/tasks":
                return self._send(201, store.create(body))
            if url.path == "/api/ideas":
                return self._send(201, _idea_saved(ideas.create(body)))
            if url.path.startswith("/api/ideas/"):
                return self._idea_post(url.path.split("/")[3:], body)
            if url.path == "/api/draft":
                return self._send(200, brain.draft(body.get("text", ""), body.get("lang", "ko"), body.get("area"),
                                                   store.all(), date.today().isoformat()))
            if url.path == "/api/translate":
                return self._send(200, brain.translate(body.get("fields", {}), body.get("to", "en")))
            if url.path == "/api/radar":
                return self._send(200, brain.radar(body.get("project"), _snapshot["data"], store.all(),
                                                   date.today().isoformat()))
            if url.path == "/api/tasks/archive-all":
                return self._send(200, store.archive_all())
            if url.path.startswith("/api/tasks/") and url.path.endswith("/archive"):
                return self._send(200, store.archive(url.path.split("/")[3], body.get("archived", True)))
            if url.path.startswith("/api/tasks/") and url.path.endswith("/delete"):
                return self._send(200, store.delete(url.path.split("/")[3]))
            if url.path.startswith("/api/tasks/") and url.path.endswith("/check"):
                task_id = url.path.split("/")[3]
                return self._send(200, store.check(task_id, body.get("done", True)))
            if url.path.startswith("/api/tasks/"):
                return self._send(200, store.update(url.path.split("/")[3], body))
            if url.path == "/api/fundraising/status":  # Fundraising > Programs: the row's status dropdown, one more line
                origin = self.headers.get("Origin") or ""
                if origin and urlparse(origin).hostname not in ("localhost", "127.0.0.1"):
                    return self._send(403, {"error": "forbidden"})
                r = fundraising.set_status(aide.aide_home()[0], body.get("id"), body.get("status"))
                return self._send(200 if r["ok"] else 400, r)
            if url.path == "/api/fundraising/press":  # Program Apply > Programs: "Prepare my answers" and what follows, for Aide to do
                origin = self.headers.get("Origin") or ""
                if not self.headers.get("Content-Type", "").startswith("application/json") or \
                        (origin and urlparse(origin).hostname not in ("localhost", "127.0.0.1")):
                    return self._send(403, {"error": "forbidden"})
                r = fundraising.press(aide.aide_home()[0], body)
                return self._send(202 if r["ok"] else 400, r)
            if url.path == "/api/open-settings":
                # Only fixed Privacy panes; the user still flips the switch themself.
                pane = SETTINGS_PANES.get(body.get("pane", "files"))
                if not pane:
                    return self._send(400, {"error": "unknown pane"})
                # the beta never opens the Mac's own System Settings: the everyday Aide is in those lists and could be
                # switched off. Its page draws the switches instead. The installed app opens the real ones.
                if os.environ.get("AIDE_BETA") != "1":
                    subprocess.Popen(["open", pane])
                return self._send(200, {"ok": True})
            if url.path.startswith("/api/services/") and url.path.endswith("/sync") and len(url.path.split("/")) == 6:
                sid, vid = url.path.split("/")[3:5]
                services.sync_start(sid, vid)  # runs in the background; the page asks again until it is done
                return self._send(202, services.pipeline(sid, vid))
            if url.path.startswith("/api/services/") and url.path.endswith("/action") and len(url.path.split("/")) == 6:
                return self._send(200, services.pipeline_action(*url.path.split("/")[3:5], body))
            if url.path.startswith("/api/services/") and len(url.path.split("/")) == 5:
                return self._send(200, services.pipeline_write(*url.path.split("/")[3:], body))
            if url.path == "/api/own-projects/suggest":  # Keep or No on a suggested memory: only this page may write it (cc/memsuggest.py)
                if not self._own_page() or not self.headers.get("Content-Type", "").startswith("application/json"):
                    return self._send(403, {"error": "forbidden"})
                try:
                    return self._send(200, memsuggest.decide(aide.aide_home()[0], body))
                except KeyError as e:
                    return self._send(404, {"error": str(e).strip("'")})
            if url.path == "/api/aide/memory" and "replacement" in body:
                # a dictation fix added or removed on the memory map (cc/memuse.py): it changes what Aide hears the user
                # say, so only this page may write it
                origin = self.headers.get("Origin") or ""
                if not self.headers.get("Content-Type", "").startswith("application/json") or \
                        (origin and urlparse(origin).hostname not in ("localhost", "127.0.0.1")):
                    return self._send(403, {"error": "forbidden"})
                try:
                    memuse.replacement(body["replacement"] if isinstance(body["replacement"], dict) else {})
                except ValueError as e:
                    return self._send(400, {"error": str(e)})
                return self._send(200, aide.drawers())
            if url.path == "/api/aide/memory" and "taste" in body:
                # a music taste added or removed on the memory map (cc/memuse.py): the address is later opened in the
                # user's Chrome, so only this page may write it
                origin = self.headers.get("Origin") or ""
                if not self.headers.get("Content-Type", "").startswith("application/json") or \
                        (origin and urlparse(origin).hostname not in ("localhost", "127.0.0.1")):
                    return self._send(403, {"error": "forbidden"})
                try:
                    memuse.taste(body["taste"])
                except ValueError as e:
                    return self._send(400, {"error": str(e)})
                return self._send(200, aide.drawers())
            if url.path == "/api/aide/memory" and "instr" in body:
                # a proposal from the user's Claude Code instructions, taken or dropped on the memory map (cc/instr.py):
                # it writes into Aide's memory, so only this page may send it
                origin = self.headers.get("Origin") or ""
                if not self.headers.get("Content-Type", "").startswith("application/json") or \
                        (origin and urlparse(origin).hostname not in ("localhost", "127.0.0.1")):
                    return self._send(403, {"error": "forbidden"})
                try:
                    r = instr.decide(body["instr"] if isinstance(body["instr"], dict) else {})
                except KeyError as e:
                    return self._send(404, {"error": str(e).strip("'")})
                return self._send(200, {**r, "memory": aide.drawers()})
            if url.path == "/api/aide/memory":
                return self._send(200, aide.drawer_edit(body))
            if url.path == "/api/aide/brain-file":
                # CLAUDE.md / AGENTS.md are instructions for an agent with a shell: only this page may write them,
                # never another site open in the browser (a cross-site form post has another Origin or no JSON body).
                origin = self.headers.get("Origin") or ""
                if not self.headers.get("Content-Type", "").startswith("application/json") or \
                        (origin and urlparse(origin).hostname not in ("localhost", "127.0.0.1")):
                    return self._send(403, {"error": "forbidden"})
                return self._send(200, aide.brain_file(body))
            if url.path == "/api/aide/qa":
                return self._send(200, aide.qa_edit(body))
            if url.path == "/api/aide/memmap-link":
                # a line in an Aide shelf that points at a Claude Code memory file: only this page may add it
                origin = self.headers.get("Origin") or ""
                if not self.headers.get("Content-Type", "").startswith("application/json") or \
                        (origin and urlparse(origin).hostname not in ("localhost", "127.0.0.1")):
                    return self._send(403, {"error": "forbidden"})
                try:
                    memmap.link(body)
                except KeyError as e:
                    return self._send(404, {"error": str(e).strip("'")})
                return self._send(200, aide.drawers())
            if url.path == "/api/aide/reveal":
                # the memory map's gray path: Finder shows that file or folder (only what the map lists, cc/memview.py reveal)
                origin = self.headers.get("Origin") or ""
                if not self.headers.get("Content-Type", "").startswith("application/json") or \
                        (origin and urlparse(origin).hostname not in ("localhost", "127.0.0.1")):
                    return self._send(403, {"error": "forbidden"})
                try:
                    return self._send(200, memview.reveal(body))
                except KeyError as e:
                    return self._send(404, {"error": str(e).strip("'")})
            if url.path == "/api/aide/role-card":
                # a role's one line in its project's card (memory map, D54): only this page may change it
                origin = self.headers.get("Origin") or ""
                if not self.headers.get("Content-Type", "").startswith("application/json") or \
                        (origin and urlparse(origin).hostname not in ("localhost", "127.0.0.1")):
                    return self._send(403, {"error": "forbidden"})
                try:
                    return self._send(200, memview.set_role_card(body))
                except KeyError as e:
                    return self._send(404, {"error": str(e).strip("'")})
            if url.path in ("/api/aide/mode", "/api/aide/connectors", "/api/aide/tour-report"):
                # the mode changes how Aide acts on what it hears: only this page may set it, not another open site
                origin = self.headers.get("Origin") or ""
                if not self.headers.get("Content-Type", "").startswith("application/json") or \
                        (origin and urlparse(origin).hostname not in ("localhost", "127.0.0.1")):
                    return self._send(403, {"error": "forbidden"})
                if url.path == "/api/aide/connectors":
                    if self._sample_sources():
                        from cc import demosample
                        return self._send(200, demosample.connectors())
                    return self._send(200, aide.connectors(refresh=True))
                if url.path == "/api/aide/tour-report":  # Report that the screen changed (aide 12.26a)
                    return self._send(200, aide.set_tour_report(body))
                return self._send(200, aide.set_work_mode(body))
            if url.path == "/api/demo/board":  # first-run example: two example cards on the board (cc/demo.py)
                origin = self.headers.get("Origin") or ""
                if not self.headers.get("Content-Type", "").startswith("application/json") or \
                        (origin and urlparse(origin).hostname not in ("localhost", "127.0.0.1")):
                    return self._send(403, {"error": "forbidden"})
                return self._send(200, demo.board(aide.aide_home()[0], body))
            if url.path == "/api/demo/wire":  # the example form in Aide's own browser and the welcome page (cc/demo.py wire)
                origin = self.headers.get("Origin") or ""
                if not self.headers.get("Content-Type", "").startswith("application/json") or \
                        (origin and urlparse(origin).hostname not in ("localhost", "127.0.0.1")):
                    return self._send(403, {"error": "forbidden"})
                s = firstrun.state(aide.aide_home()[0]) if body.get("side") == "form" else {}
                return self._send(200, demo.wire(body, bool(s.get("paused_at") or s.get("left_at"))))
            if url.path == "/api/work-board/later":  # The Later column: add, Now (one), run all, move running work to Later
                origin = self.headers.get("Origin") or ""
                if not self.headers.get("Content-Type", "").startswith("application/json") or \
                        (origin and urlparse(origin).hostname not in ("localhost", "127.0.0.1")):
                    return self._send(403, {"error": "forbidden"})
                op = body.get("op")
                if op == "add":
                    return self._send(200, {"ok": True, "item": later.add(body.get("title"), body.get("role"), body.get("est"), body.get("source"), body.get("project"))})
                if op == "defer":  # Stop work that hasn't started yet and move it to Later: if stopping works, put it in Later
                    r = workboard.act({"task": body.get("task"), "what": "drop"})
                    if not r.get("ok"):
                        return self._send(200, r)
                    return self._send(200, {"ok": True, "item": later.add(body.get("title"), body.get("role"), "", body.get("task"), body.get("project"))})
                if op == "now":
                    return self._send(200, later.now(body, lambda t: (lambda r: None if r is None else r[0] in (200, 202))(aide.call("POST", "/api/hear", {"text": t}, 10.0))))
                if op == "remove":
                    later.remove([body.get("id")])
                    return self._send(200, {"ok": True})
                raise ValueError(L("op가 필요해요 (add|defer|now|remove)", "op is required (add|defer|now|remove)"))
            if url.path == "/api/work-board/backlog":  # The backlog column: add, mark done, delete (Aide is not called)
                origin = self.headers.get("Origin") or ""
                if not self.headers.get("Content-Type", "").startswith("application/json") or \
                        (origin and urlparse(origin).hostname not in ("localhost", "127.0.0.1")):
                    return self._send(403, {"error": "forbidden"})
                op = body.get("op")
                if op == "add":
                    return self._send(200, {"ok": True, "item": backlog.add(body.get("title"), body.get("source"), body.get("project"))})
                if op == "done":
                    return self._send(200, {"ok": True, "item": backlog.toggle(body.get("id"), body.get("done"))})
                if op == "remove":
                    backlog.remove(body.get("id"))
                    return self._send(200, {"ok": True})
                raise ValueError(L("op가 필요해요 (add|done|remove)", "op is required (add|done|remove)"))
            if url.path == "/api/work-board/push":  # Push: only when a person pressed twice on this screen. Aide and the roles are not called
                origin = self.headers.get("Origin") or ""
                host = self.headers.get("Host") or ""
                if not self.headers.get("Content-Type", "").startswith("application/json") or not origin or \
                        urlparse(origin).netloc != host or self.headers.get("X-CC-Press") != "push":
                    return self._send(403, {"error": "forbidden"})
                return self._send(200, workboard.push(body))
            if url.path == "/api/work-board/act":  # The work board's buttons (aide 10.43, 10.47): only from this page
                origin = self.headers.get("Origin") or ""
                if not self.headers.get("Content-Type", "").startswith("application/json") or \
                        (origin and urlparse(origin).hostname not in ("localhost", "127.0.0.1")):
                    return self._send(403, {"error": "forbidden"})
                return self._send(200, workboard.act(body))
            if url.path == "/api/aide/task-open":
                return self._send(200, aide.task_open(body))
            if url.path in AIDE_POSTS:
                upstream = AIDE_POSTS[url.path]
                if url.path == "/api/aide/reveal":
                    key = (parse_qs(url.query).get("key") or [""])[0]
                    if key not in aide.PATHS:
                        return self._send(400, {"error": "unknown key"})
                    upstream += f"?key={key}"
                r = aide.call("POST", upstream, body)
                if r is None:
                    return self._send(503, {"error": L("에이드가 꺼져 있어요", "Aide is off")})
                return self._send(r[0], r[1])
        except KeyError:
            return self._send(404, {"error": "no such task"})
        except ValueError as e:
            return self._send(400, {"error": str(e)})
        except (RuntimeError, subprocess.TimeoutExpired) as e:
            return self._send(502, {"error": f"brain: {e}"})
        return self._send(404, {"error": "not found"})


class Server(ThreadingHTTPServer):
    request_queue_size = 128  # the page opens many connections at once: with the usual 5, some were dropped and a script never came


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=8800)
    args = parser.parse_args()
    _load_snapshot()
    threading.Thread(target=_refresh_loop, daemon=True).start()
    threading.Thread(target=sessions.index, daemon=True).start()
    threading.Thread(target=_watch_loop, daemon=True).start()
    if os.environ.get("VS_SAMPLE") != "1" and firstrun.active(aide.aide_home()[0]):
        aide.connectors()  # asked now, so the real list is ready when the walk ends
    server = Server(("127.0.0.1", args.port), Handler)
    if args.port == 8800 or os.environ.get("AIDE_RUNNING_FILE"):  # A test server does not overwrite the running server's record
        running.record()
        threading.Thread(target=agenttree.warm, daemon=True).start()  # the chats are big: read before the tab is opened
    print(f"Command Center on http://127.0.0.1:{args.port}", flush=True)
    threading.Thread(target=warm_english, args=(args.port,), daemon=True).start()
    server.serve_forever()


if __name__ == "__main__":
    main()
