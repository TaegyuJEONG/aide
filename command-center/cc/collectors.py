"""Read-only collectors for every data source Command Center shows.

Each collector returns plain JSON-able data and never writes to its source.
A failing collector returns {"error": ...} so one broken source never blanks the page.
"""
import json
import os
import subprocess
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

from cc.projects import BY_ID, HOME, PROJECTS

# Optional: the Google Cloud project billed for API quota (needed by some gcloud accounts).
GCP_QUOTA_PROJECT = os.environ.get("CC_GCP_QUOTA_PROJECT", "")


def _now():
    return datetime.now(timezone.utc)


def _sh(cmd, cwd=None, timeout=60):
    try:
        res = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, timeout=timeout)
        return res.stdout.strip(), res.stderr.strip()
    except (OSError, subprocess.TimeoutExpired) as e:
        return "", str(e)


def _json_request(url, headers, body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, headers={**headers, "Content-Type": "application/json"})
    return json.load(urllib.request.urlopen(req, timeout=25))


def _google_headers():
    token, err = _sh(["gcloud", "auth", "application-default", "print-access-token"])
    if not token:
        raise RuntimeError(f"Google sign-in missing: {err[:200]}")
    headers = {"Authorization": f"Bearer {token}"}
    if GCP_QUOTA_PROJECT:
        headers["x-goog-user-project"] = GCP_QUOTA_PROJECT
    return headers


def _each(attr, only=None):
    """Projects that have this source, or just the one asked for."""
    return [p for p in PROJECTS if p.get(attr) and (only is None or p["id"] == only)]


def _days(n):
    today = _now().date()
    return [(today - timedelta(days=i)).isoformat() for i in range(n - 1, -1, -1)]


# ---------------------------------------------------------------- git

def repos(only=None):
    out = {}
    since = _days(14)[0]
    for p in _each("repo", only):
        repo = p["repo"]
        if not (repo / ".git").exists():
            continue
        branch, _ = _sh(["git", "branch", "--show-current"], repo)
        status, _ = _sh(["git", "status", "-s"], repo)
        log, _ = _sh(["git", "log", "--all", f"--since={since}", "--format=%H\t%aI\t%s"], repo)
        commits = []
        for line in log.splitlines():
            sha, at, subject = (line.split("\t", 2) + ["", ""])[:3]
            commits.append({"sha": sha[:7], "at": at, "subject": subject})
        by_day = {d: 0 for d in _days(14)}
        for c in commits:
            if c["at"][:10] in by_day:
                by_day[c["at"][:10]] += 1
        out[p["id"]] = {
            "branch": branch,
            "uncommitted": [l for l in status.splitlines() if l.strip()],
            "commits": commits[:30],
            "commits_by_day": by_day,
        }
    return out


# ---------------------------------------------------------------- GitHub

def github(only=None):
    out = {}
    for p in _each("github", only):
        repo = p["github"]
        info, err = _sh(["gh", "api", f"repos/{repo}", "--jq", "{stars: .stargazers_count, forks: .forks_count, issues: .open_issues_count}"])
        prs, _ = _sh(["gh", "pr", "list", "-R", repo, "--json", "number,title,createdAt,url,isDraft", "--limit", "20"])
        issues, _ = _sh(["gh", "issue", "list", "-R", repo, "--json", "number,title,createdAt,url", "--limit", "20"])
        out[p["id"]] = {
            **(json.loads(info) if info else {"error": err[:200]}),
            "prs": json.loads(prs or "[]"),
            "issues": json.loads(issues or "[]"),
        }
    return out


# ---------------------------------------------------------------- Vercel

def vercel(only=None):
    out = {}
    for p in _each("vercel", only):
        project = p["vercel"]
        stdout, stderr = _sh(["vercel", "ls", project], timeout=90)
        deploys = []
        for line in (stdout + "\n" + stderr).splitlines():
            parts = line.split()
            if "https://" not in line or not any(s in line for s in ("Ready", "Error", "Building", "Canceled", "Queued")):
                continue
            state = next(s for s in ("Ready", "Error", "Building", "Canceled", "Queued") if s in line)
            env = "Production" if "Production" in line else "Preview"
            url = next((w for w in parts if w.startswith("https://")), "")
            deploys.append({"age": parts[0], "state": state, "env": env, "url": url})
        out[p["id"]] = {"deploys": deploys[:8], "site": p.get("site")}
    return out


# ---------------------------------------------------------------- Google

def search_console(only=None):
    headers = _google_headers()
    end = (_now() - timedelta(days=3)).date().isoformat()
    start = (_now() - timedelta(days=30)).date().isoformat()
    out = {"range": [start, end]}
    for p in _each("search_console", only):
        site = p["search_console"]
        url = f"https://www.googleapis.com/webmasters/v3/sites/sc-domain:{site}/searchAnalytics/query"
        try:
            totals = _json_request(url, headers, {"startDate": start, "endDate": end, "dimensions": ["date"]})
            queries = _json_request(url, headers, {"startDate": start, "endDate": end, "dimensions": ["query"], "rowLimit": 8})
            out[p["id"]] = {
                "clicks": sum(r["clicks"] for r in totals.get("rows", [])),
                "impressions": sum(r["impressions"] for r in totals.get("rows", [])),
                "top_queries": [[r["keys"][0], r["clicks"], r["impressions"]] for r in queries.get("rows", [])],
            }
        except Exception as e:
            out[p["id"]] = {"error": str(e)[:200]}
    return out


COLLECTORS = {
    "repos": repos,
    "github": github,
    "vercel": vercel,
    "search_console": search_console,
}


# One collector per project ("keyed": its result is {project id: ...}), or one for a single project
# (SINGLE: collector name -> project id; none built in).
KEYED = {"repos": "repo", "github": "github", "vercel": "vercel", "search_console": "search_console"}
SINGLE = {}

# What each source is, for the Sources window. Ids stay English; the labels are shown by language.
SOURCE_INFO = {
    "repos": {"ko": "git 저장소 (이 Mac)", "en": "git repository (this Mac)", "how_ko": "git 명령", "how_en": "git command",
              "what_ko": "브랜치, 커밋 안 한 파일, 최근 14일 커밋", "what_en": "Branch, uncommitted files, commits of the last 14 days"},
    "github": {"ko": "GitHub", "en": "GitHub", "how_ko": "gh 명령", "how_en": "gh command",
               "what_ko": "별, 포크, 열린 PR과 이슈", "what_en": "Stars, forks, open PRs and issues"},
    "vercel": {"ko": "Vercel", "en": "Vercel", "how_ko": "vercel 명령", "how_en": "vercel command",
               "what_ko": "최근 배포 8개와 상태", "what_en": "Latest 8 deploys and their state"},
    "search_console": {"ko": "Google Search Console", "en": "Google Search Console", "how_ko": "Google API", "how_en": "Google API",
                       "what_ko": "최근 30일 검색 클릭·노출, 많이 찾은 검색어", "what_en": "Search clicks and impressions over 30 days, top queries"},
}


def detail(name, project):
    """Where a source points for one project: repo name, Vercel project, site."""
    if name in SOURCE_INFO and SOURCE_INFO[name].get("detail"):
        return SOURCE_INFO[name]["detail"]
    v = project.get(KEYED.get(name, ""))
    return str(v).replace(str(HOME), "~") if v else ""


def plan(project=None):
    """The (collector, project id or None) jobs a refresh runs: everything, or one project's sources."""
    jobs = []
    for name in COLLECTORS:
        if name in KEYED:
            jobs += [(name, p["id"]) for p in _each(KEYED[name], project)
                     if name != "repos" or (p["repo"] / ".git").exists()]  # a plain folder has no git to read
        elif project is None or SINGLE.get(name) == project:
            jobs.append((name, None))
    return jobs


def key(name, pid):
    return f"{name}/{pid}" if pid else name


def run(jobs):
    """Run the jobs in parallel; one failure never blocks the rest. -> [(name, pid, value, meta)]"""
    def one(job):
        name, pid = job
        started = time.time()
        try:
            value = COLLECTORS[name](only=pid) if pid else COLLECTORS[name]()
            if pid:
                value = value.get(pid) or {"error": "no data"}
            error = value.get("error") if isinstance(value, dict) else None
        except Exception as e:
            error = f"{type(e).__name__}: {e}"[:300]
            value = {"error": error}
        return name, pid, value, {"at": _now().isoformat(), "seconds": round(time.time() - started, 1), "error": error}

    if not jobs:
        return []
    with ThreadPoolExecutor(max_workers=min(16, len(jobs))) as pool:
        return list(pool.map(one, jobs))


def merge(snapshot, results, full):
    """Put results into a snapshot. A one-project run leaves the other projects as they were."""
    snapshot = dict(snapshot or {})
    snapshot["projects"] = [{k: v for k, v in p.items() if k not in ("repo", "paths")} for p in PROJECTS]
    if full:
        snapshot["generated_at"] = _now().isoformat()
    sources = dict(snapshot.get("sources") or {})
    if full:  # forget only what no project reads any more; a one-project run that finished meanwhile stays
        wanted = plan()
        sources = {k: v for k, v in sources.items() if k in {key(*j) for j in wanted}}
        for name in KEYED:
            part = snapshot.get(name)
            if isinstance(part, dict):
                keep = {pid for n, pid in wanted if n == name} | {"range"}
                snapshot[name] = {k: v for k, v in part.items() if k in keep}
    for name, pid, value, meta in results:
        if pid:
            part = snapshot.get(name)
            part = dict(part) if isinstance(part, dict) and "error" not in part else {}
            part[pid] = value
            if name == "search_console":
                part["range"] = [(_now() - timedelta(days=30)).date().isoformat(), (_now() - timedelta(days=3)).date().isoformat()]
            snapshot[name] = part
        else:
            snapshot[name] = value
        sources[key(name, pid)] = meta
    snapshot["sources"] = sources
    return snapshot


def collect_all():
    """Every source of every project, read now."""
    return merge(None, run(plan()), True)


__all__ = ["collect_all", "plan", "run", "merge", "key", "detail", "BY_ID", "SOURCE_INFO", "KEYED", "SINGLE"]
