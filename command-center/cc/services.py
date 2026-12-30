"""Services shown in Command Center.

A service is a folder holding a `service.json` manifest: its name and the views it adds.
Command Center draws every service from its manifest, so adding one needs no change to
this app. Two places are read:

  <repo>/services/<id>/            built in; may also hold provider code (see below)
  <aide home>/services/<id>/       installed by a pack; manifest and records only, no code is run

View kinds
  builtin   a screen that already lives in app.html ("section", and "pane" inside Aide)
  render    a named renderer in app.html fed by an existing API ("render")
  pipeline  items that move through stages. Drawn by one generic renderer.
  frame     a page this server itself serves, shown inside the view ("src"), e.g. "/viewer/".
            Built-in services only, like render.

Pipeline data never leaves this Mac. Each service keeps an append-only event file,
<aide home>/services/<id>/records.jsonl, one JSON object per line:

  {"key": "...", "at": "2026-11-25T10:00:00Z", "by": "aide" | "user" | "<other>",
   "stage": "sent", "title": "...", "org": "...", "url": "...", "note": "...", "tags": ["..."]}

Anything may append to it (Aide, a pack's tool, this app when the user moves a card).
An event may also carry "ref" (where it came from, e.g. "gmail:<thread id>"; the same ref and
stage is recorded once) and "link" (an https address that opens that source).
An item's stage is the furthest stage any event reached, unless the user set it by hand.
An event may carry "unconfirmed": true (Aide saw Send pressed but no success screen). The item is then marked
unconfirmed while it sits at that stage and no other event confirmed it (one without the flag, or the user's own).
The same "ref" and stage counts once whether it came from a provider or the records file.
An event with "ref": "todo:<id>" and "todo": {mail, ko, en, link?, due?, quote?} | null says what a mail asks the
user to do (null: it asks nothing); {"todo_done": "<id>"} from the user clears it. An item lists open ones as
"todos", and gets the tag "action" when the view's manifest names that tag.
Two items that turn out to be one are joined by {"key": "<from>", "same_as": "<into>", "at": ..., "by": ...}:
every event of <from> then counts for <into>, which keeps its own title, company and address. The latest
such line for a key wins, and "same_as": "" takes the item apart again.

A built-in service may add code to a pipeline view. Installed services may not.
  "actions": "actions.py"     act(home, item, action) -> {ok, ko, en}: buttons on cards, named per stage in the
                              manifest (stages[].actions = [{id, ko, en}]). The message is shown to the user.
  "provider": "provider.py"   events(home) -> [event], derived on every read from files the pack
                              already writes. Nothing is stored.
  "sync": {"module": "mail.py", "every_minutes": 180, "label_ko": "...", "label_en": "..."}
                              sync(home, items, since) -> [event], for sources that are slow or
                              cost something to read (mail). It runs in the background when the
                              user asks, or when the view is opened and the last run is older than
                              every_minutes. New events are appended to records.jsonl; the last
                              run is kept in <aide home>/services/<id>/sync.json.
                              The module may also have tidy(home, items, touched) -> [event]: after a
                              run it may join items the new events showed to be one (same_as lines).
                              "window_days" (optional): how far back the module reads. The view says it, and
                              until one good run has covered the whole window, the next run is a full one
                              (since=None), so widening the window reads the older part once.
"""
import importlib.util
import json
import os
import re
import threading
import time
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

from . import aide

ROOT = Path(__file__).resolve().parent.parent
BUILTIN = ROOT / "services"
_ID = re.compile(r"^[a-z0-9][a-z0-9-]{0,39}$")
_FIELDS = ("title", "org", "url", "note")
_OWN = ("title", "org", "url")  # what an item is; a joined item's own values win over those it took in
_cache = {}  # (service id, view id) -> (made at, events)
_CACHE_SECONDS = 20
_syncing = set()  # (service id, view id) with a sync running now
_lock = threading.Lock()


def _home():
    return aide.aide_home()[0]


def _manifest(folder, builtin):
    try:
        m = json.loads((folder / "service.json").read_text())
    except (OSError, ValueError):
        return None
    if not isinstance(m, dict) or not _ID.match(str(m.get("id", ""))) or m["id"] != folder.name:
        return None
    views = [v for v in m.get("views", []) if isinstance(v, dict) and _ID.match(str(v.get("id", "")))]
    if not builtin:  # an installed service brings data, not screens of its own or code
        views = [v for v in views if v.get("kind") == "pipeline"]
        for v in views:
            v.pop("provider", None)
            v.pop("sync", None)
    if not views:
        return None
    return {**m, "views": views, "builtin": builtin, "_dir": folder}


def _all():
    found = {}
    for base, builtin in ((_home() / "services", False), (BUILTIN, True)):  # built-in wins on a name clash
        if base.is_dir():
            for folder in sorted(base.iterdir()):
                m = _manifest(folder, builtin) if folder.is_dir() else None
                if m:
                    found[m["id"]] = m
    return sorted(found.values(), key=lambda m: (m.get("order", 100), m["id"]))


def manifests():
    """Every service, without server-only keys, in display order. Program Apply is listed only where its project is there."""
    out = []
    for m in _all():
        if m["id"] == "fundraising" and not (_home() / "projects" / "fundraising" / "project.json").is_file():
            continue
        views = [{k: v for k, v in view.items() if k not in ("provider", "sync", "actions", "reads")} for view in m["views"]]
        out.append({**{k: v for k, v in m.items() if not k.startswith("_")}, "views": views})
    return out


def sources():
    """What each service's views read ("reads" in the manifest), with the state of a view's mail-like sync."""
    out = []
    for m in _all():
        views = []
        for view in m["views"]:
            reads = view.get("reads") if isinstance(view.get("reads"), list) else []
            sync = _sync_info(m, view)
            if not reads and not sync:
                continue
            conf = _sync_conf(m, view) or {}
            if sync:
                st = _sync_state(m["id"], view["id"])
                sync = {**sync, "every_minutes": conf.get("every_minutes"), "seconds": st.get("seconds")}
            views.append({"id": view["id"], "title_ko": view.get("title_ko"), "title_en": view.get("title_en"),
                          "reads": [r for r in reads if isinstance(r, dict)], "sync": sync})
        if views:
            out.append({"id": m["id"], "project": m.get("project"), "name_ko": m.get("name_ko"),
                        "name_en": m.get("name_en"), "views": views})
    return out


def _find(sid, vid):
    for m in _all():
        if m["id"] == sid:
            for v in m["views"]:
                if v["id"] == vid:
                    return m, v
    raise KeyError(f"{sid}/{vid}")


# ---------- pipeline ----------
def records_path(sid):
    return _home() / "services" / sid / "records.jsonl"


def _load(m, name):
    spec = importlib.util.spec_from_file_location(f"cc_service_{m['id']}_{name[:-3]}", m["_dir"] / name)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _provided(m, view):
    """Events a built-in service derives from the pack's own files. Cached briefly: these files are re-read whole."""
    name = view.get("provider")
    if not (m["builtin"] and name and re.fullmatch(r"[a-z_]+\.py", name)):
        return []
    hit = _cache.get((m["id"], view["id"]))
    if hit and time.time() - hit[0] < _CACHE_SECONDS:
        return hit[1]
    try:
        events = [e for e in _load(m, name).events(_home()) if isinstance(e, dict)]
    except Exception as e:  # a broken provider must not take the page down; the view says what went wrong
        events = [{"_error": f"{type(e).__name__}: {e}"}]
    _cache[(m["id"], view["id"])] = (time.time(), events)
    return events


def _recorded(sid):
    out = []
    try:
        lines = records_path(sid).read_text(errors="replace").splitlines()
    except OSError:
        return out
    for line in lines:
        try:
            e = json.loads(line)
        except ValueError:
            continue
        if isinstance(e, dict):
            out.append(e)
    return out


def pipeline(sid, vid):
    m, view = _find(sid, vid)
    if view.get("kind") != "pipeline":
        raise KeyError(f"{sid}/{vid}")
    stages = [s for s in view.get("stages", []) if isinstance(s, dict) and s.get("id")]
    order = {s["id"]: i for i, s in enumerate(stages)}
    provided = _provided(m, view)
    error = next((e["_error"] for e in provided if "_error" in e), None)
    events, refs = [], set()
    for e in sorted((e for e in provided + _recorded(sid) if e.get("key")), key=lambda e: str(e.get("at") or "")):
        mark = (e.get("ref"), e.get("stage"), bool(e.get("unconfirmed"))) if e.get("ref") else None  # a press confirmed later is news
        if mark in refs:
            continue  # one press read twice (Aide's journal, and a line written by hand or by recovery)
        if mark:
            refs.add(mark)
        events.append(e)
    alias = {}
    for e in events:
        if "same_as" in e:
            alias[str(e["key"])] = str(e["same_as"] or "")

    def final(key):
        seen = set()
        while alias.get(key) and key not in seen:
            seen.add(key)
            key = alias[key]
        return key

    gone = {final(str(e["key"])) for e in events if e.get("removed")}
    items = {}
    for e in events:
        if "same_as" in e or final(str(e["key"])) in gone:
            continue
        src, key = str(e["key"]), final(str(e["key"]))
        it = items.setdefault(key, {"key": key, "stage": None, "at": "", "first": "", "tags": [], "history": [], "merged": {}, "_sure": set()})
        taken = src != key  # an event of an item that was joined into this one
        if taken:
            it["merged"][src] = it["merged"].get(src) or str(e.get("title") or "")
        for f in _FIELDS:
            if e.get(f) and not (taken and f in _OWN and f in it and not it.get("_lent", {}).get(f)):
                it[f] = str(e[f])
                if f in _OWN:
                    it.setdefault("_lent", {})[f] = taken
        if isinstance(e.get("tags"), list) and not (taken and it["tags"]):
            it["tags"] = [str(t) for t in e["tags"]]
        if "todo" in e and str(e.get("ref", "")).startswith("todo:"):  # what a mail asks the user to do (or null: nothing)
            it.setdefault("_todos", {})[str(e["ref"])[5:]] = e["todo"] if isinstance(e["todo"], dict) else None
        if e.get("todo_done"):  # the user did it
            it.setdefault("_todos", {})[str(e["todo_done"])] = None
        at, stage, by = str(e.get("at") or ""), e.get("stage"), str(e.get("by") or "")
        if not at:
            continue  # a fact about the item (its title), not something that happened
        it["first"] = it["first"] or at
        moved = False
        if stage in order and (not e.get("unconfirmed") or by == "user"):
            it["_sure"].add(stage)
        if stage in order:
            by_hand = by == "user"
            if it["stage"] is None or by_hand or (not it.get("pinned") and order[stage] > order[it["stage"]]):
                moved = it["stage"] != stage
                it["stage"] = stage
                it["pinned"] = by_hand and bool(stages[order[stage]].get("end"))
        if moved or e.get("note"):
            link = str(e.get("link") or "")
            it["history"].append({"at": at, "by": by, "stage": stage if moved else None, "note": str(e.get("note") or ""),
                                  "link": link if link.startswith("https://") else "", "unconfirmed": bool(e.get("unconfirmed"))})
        it["at"] = at
    for it in items.values():
        if it["stage"] is None:
            it.pop("_sure", None)
    out = [it for it in items.values() if it["stage"] is not None]
    for it in out:
        it["unconfirmed"] = it["stage"] not in it.pop("_sure")
        it.pop("pinned", None)
        it.pop("_lent", None)
        it["todos"] = [t for t in it.pop("_todos", {}).values() if t]
        if it["todos"] and "action" in (view.get("tags") or {}) and "action" not in it["tags"]:
            it["tags"] = ["action", *it["tags"]]
        it["merged"] = [{"key": k, "title": t} for k, t in it["merged"].items()]
    out.sort(key=lambda it: it["at"], reverse=True)
    return {"service": sid, "view": vid, "stages": stages, "tags": view.get("tags", {}),
            "items": out, "records": str(records_path(sid)), "error": error, "sync": _sync_info(m, view)}


def _join(sid, vid, key, into):
    """The user says two cards are one application ({key, same_as}), or takes one apart again (same_as "")."""
    events = [e for e in _provided(*_find(sid, vid)) + _recorded(sid) if e.get("key")]
    known = {str(e["key"]) for e in events}
    if key not in known or (into and into not in known):
        raise KeyError(key)
    if into:
        alias = {}
        for e in sorted(events, key=lambda e: str(e.get("at") or "")):
            if "same_as" in e:
                alias[str(e["key"])] = str(e["same_as"] or "")
        end, seen = into, set()
        while alias.get(end) and end not in seen:
            seen.add(end)
            end = alias[end]
        if end == key:
            raise ValueError("these two are already one card")
        into = end
    _append(sid, [{"key": key, "at": _now_ms(), "by": "user", "same_as": into}])
    return pipeline(sid, vid)


def _now_ms():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _append(sid, events):
    path = records_path(sid)
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a") as f:
        f.write("".join(json.dumps(e, ensure_ascii=False) + "\n" for e in events))


# ---------- sync: slow sources (mail) read in the background ----------
def _now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def _sync_conf(m, view):
    conf = view.get("sync")
    ok = m["builtin"] and isinstance(conf, dict) and re.fullmatch(r"[a-z_]+\.py", str(conf.get("module") or ""))
    return conf if ok else None


def _sync_state(sid, vid=None):
    try:
        state = json.loads((_home() / "services" / sid / "sync.json").read_text())
    except (OSError, ValueError):
        state = {}
    state = state if isinstance(state, dict) else {}
    return state if vid is None else (state.get(vid) or {})


def _sync_info(m, view):
    conf = _sync_conf(m, view)
    if not conf:
        return None
    st = _sync_state(m["id"], view["id"])
    return {"label_ko": conf.get("label_ko"), "label_en": conf.get("label_en"),
            "running": (m["id"], view["id"]) in _syncing, "at": st.get("at"), "ok": st.get("ok"),
            "added": st.get("added"), "joined": st.get("joined"), "error": st.get("error"),
            "window_days": conf.get("window_days"), "from": st.get("from")}


def sync_start(sid, vid):
    """Start one background run for this view. False when one is already running."""
    m, view = _find(sid, vid)
    conf = _sync_conf(m, view)
    if not conf:
        raise KeyError(f"{sid}/{vid}")
    with _lock:
        if (sid, vid) in _syncing:
            return False
        _syncing.add((sid, vid))
    threading.Thread(target=_sync_run, args=(m, view, conf), daemon=True).start()
    return True


def sync_if_due(sid, vid):
    """The view was opened: run when the service asked for a rhythm and the last run is older than that."""
    if os.environ.get("CC_NO_REFRESH") == "1":  # a copy started for a demo or a test reads no live source by itself
        return
    try:
        m, view = _find(sid, vid)
    except KeyError:
        return
    conf = _sync_conf(m, view)
    every = conf.get("every_minutes") if conf else None
    if not isinstance(every, (int, float)) or every <= 0:
        return
    last = _sync_state(sid, vid).get("at")
    try:
        age = time.time() - datetime.fromisoformat(str(last).replace("Z", "+00:00")).timestamp()
    except ValueError:
        age = None
    if age is None or age > every * 60:
        sync_start(sid, vid)


def _tidy(m, view, conf, touched):
    """Let the module join items that are one (its tidy()). `touched` None means look at every item.
    A join is recorded once per item: if the user takes it apart, it is not proposed again."""
    mod = _load(m, conf["module"])
    if not hasattr(mod, "tidy"):
        return 0
    sid, vid = m["id"], view["id"]
    events = mod.tidy(_home(), pipeline(sid, vid)["items"], touched)
    seen = {e.get("ref") for e in _recorded(sid) if e.get("ref")}
    keys = {str(e.get("key")) for e in _provided(m, view) + _recorded(sid) if e.get("key")}
    new = []
    for e in events:
        ok = isinstance(e, dict) and e.get("ref") and e["ref"] not in seen and e.get("key") in keys and e.get("same_as") in keys
        if ok and e["key"] != e["same_as"]:
            seen.add(e["ref"])
            new.append({**e, "at": e.get("at") or _now_ms()})
    if new:
        _append(sid, new)
    return len(new)


def _sync_run(m, view, conf):
    sid, vid = m["id"], view["id"]
    old = _sync_state(sid, vid)
    started, t0 = _now(), time.time()
    window = conf.get("window_days")
    floor = (date.today() - timedelta(days=window)).isoformat() if isinstance(window, int) and window > 0 else None
    full = bool(floor) and not (old.get("from") and old["from"] <= floor)
    try:
        events = _load(m, conf["module"]).sync(_home(), pipeline(sid, vid)["items"], None if full else old.get("since"))
        seen = {(e.get("ref"), e.get("stage")) for e in _recorded(sid) if e.get("ref")}
        new = []
        for e in events:
            mark = (e.get("ref"), e.get("stage")) if isinstance(e, dict) else None
            if mark and e.get("key") and e.get("ref") and mark not in seen:
                seen.add(mark)
                new.append(e)
        if new:
            _append(sid, new)
        joined = _tidy(m, view, conf, {e["key"] for e in new}) if new else 0
        # The next run looks from the day this one started, so nothing that arrives meanwhile is missed.
        new_state = {"at": _now(), "ok": True, "added": len(new), "joined": joined, "error": None, "since": started[:10]}
        if floor:
            new_state["from"] = floor if full else old.get("from")
    except Exception as e:  # shown in the view; the last good "since" is kept so the next run covers the gap
        new_state = {**old, "at": _now(), "ok": False, "added": 0, "error": f"{type(e).__name__}: {e}"[:300]}
    new_state["seconds"] = round(time.time() - t0)
    try:
        path = _home() / "services" / sid / "sync.json"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps({**_sync_state(sid), vid: new_state}, ensure_ascii=False, indent=1))
    finally:
        _syncing.discard((sid, vid))


_OWN_CARD = re.compile(r"^(manual|made|tab-\d+):\d+$")  # keys of cards written by hand, by voice, or as examples


def pipeline_write(sid, vid, body):
    """The user moves a card, or adds one by hand (a phone call, an offer by email):
    {key, stage, note?} or {title, stage, org?, url?, note?}. Appended to the service's records file."""
    _, view = _find(sid, vid)
    if view.get("kind") != "pipeline":
        raise KeyError(f"{sid}/{vid}")
    if "same_as" in body:
        return _join(sid, vid, str(body.get("key") or "").strip(), str(body.get("same_as") or "").strip())
    if "todo_done" in body:  # the user did what a mail asked: {key, todo_done: <mail id>}
        key, mail = str(body.get("key") or "").strip(), str(body.get("todo_done") or "").strip()
        item = next((i for i in pipeline(sid, vid)["items"] if i["key"] == key), None)
        if not item or not any(t.get("mail") == mail for t in item.get("todos", [])):
            raise KeyError(f"{key} {mail}")
        _append(sid, [{"key": key, "at": _now_ms(), "by": "user", "todo_done": mail, "note": "할 일 마침 · done"}])
        return pipeline(sid, vid)
    if body.get("remove"):  # a card the user (or Aide, as an example) wrote here: taken off the tab, the line stays in the file
        key = str(body.get("key") or "").strip()
        if not _OWN_CARD.match(key) or not any(str(e.get("key")) == key for e in _recorded(sid)):
            raise KeyError(key)
        _append(sid, [{"key": key, "at": _now_ms(), "by": "user", "removed": True}])
        return pipeline(sid, vid)
    stage = body.get("stage")
    if stage not in {s.get("id") for s in view.get("stages", [])}:
        raise ValueError("unknown stage")
    event = {"at": _now_ms(), "by": "user", "stage": stage}
    key = str(body.get("key") or "").strip()
    if key:
        if not any(str(e.get("key")) == key for e in _provided(*_find(sid, vid)) + _recorded(sid)):
            raise KeyError(key)
    else:
        if not str(body.get("title") or "").strip():
            raise ValueError("title is required")
        key = f"manual:{int(time.time() * 1000)}"
    event["key"] = key
    for f in _FIELDS:
        v = str(body.get(f) or "").strip()
        if v:
            if f == "url" and not re.match(r"^https?://", v, re.I):
                raise ValueError("url must start with http:// or https://")
            event[f] = v[:2000]
    _append(sid, [event])
    return pipeline(sid, vid)


def pipeline_action(sid, vid, body):
    """A card's button ({key, action}): run by the built-in service's actions module. Returns its message and the view."""
    m, view = _find(sid, vid)
    name = view.get("actions")
    if view.get("kind") != "pipeline" or not (m["builtin"] and name and re.fullmatch(r"[a-z_]+\.py", name)):
        raise KeyError(f"{sid}/{vid}")
    key, action = str(body.get("key") or ""), str(body.get("action") or "")
    item = next((i for i in pipeline(sid, vid)["items"] if i["key"] == key), None)
    if not item:
        raise KeyError(key)
    # an action may name the one that saves what it shows ({"id": "values", "save": "save-values"})
    allowed = {x for s in view.get("stages", []) if s.get("id") == item["stage"] for a in s.get("actions", []) if isinstance(a, dict) for x in (a.get("id"), a.get("save"))} - {None}
    if action not in allowed:
        raise ValueError("this button is not for a card at this stage")
    said = _load(m, name).act(_home(), item, action, body)
    _cache.pop((sid, vid), None)
    return {"said": said, "view": pipeline(sid, vid)}
