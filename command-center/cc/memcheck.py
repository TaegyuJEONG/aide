"""The memory map shows every file a project keeps (2026-12-08, D54): fails when it would not.

On 2026-12-07 the map was redrawn and the job search files (profile, appeal index, written answers) dropped off it; no test
noticed. This check holds what a list in words could not:
  1. every file in a project's drawer (~/.aide/projects/<id>/…) is on that project's list (its pack's aide-pack.json
     memory.files, then project.json memory_files), apart from the drawer's own card and memory lines;
  2. every listed file is really there (outside the drawer too: the pack folder, ~/.aide/services, the user's resume folder),
     apart from files that exist only after use: a list entry with "on_use", or a built-in service's data that its
     service.json names (a Mac that has not used it yet has none);
  3. the map's panel (cc/memview.py) gives back every listed file;
  4. the map page still has the 'project' card that opens them (cc/app.html).

    python3 -m cc.memcheck          prints one line per problem, exit 1; "기억 지도 점검 통과 …" and exit 0
Run by the aide repo's `npx tsx scripts/spec.mts --check`.
"""
import fnmatch
import re
import sys
from pathlib import Path

from cc import aide, memview

ap = aide.ap
OWN = ("project.json", "shared/memories.json", "roles/*/memories.json")  # the drawer's card and memory lines (규칙)
SKIP = (".DS_Store",)


def _drawer_files(d: Path):
    for f in sorted(d.rglob("*")):
        if f.is_file() and f.name not in SKIP and not f.name.startswith(".") and not f.name.endswith((".lock", ".tmp")):
            yield f.relative_to(d).as_posix()


def _made_on_use(x: dict) -> bool:
    """May this listed file be absent because nothing has made it yet?"""
    if x.get("on_use"):
        return True
    path = str(x.get("path") or "").rstrip("/")
    parts = path.split("/")
    if x.get("base") != "aide_home" or len(parts) < 2 or parts[0] != "services":
        return False
    try:
        declared = (aide.CC_ROOT / "services" / parts[1] / "service.json").read_text(errors="replace")
    except OSError:
        return False
    return bool(re.search(re.escape("~/.aide/" + path) + r'(?=["/])', declared))


def problems(home=None) -> tuple:
    home = home or aide.aide_home()[0]
    out, files = [], 0
    for pid in [*[x for x in ap.pack_ids(home) if x != "me"], "me"]:
        listed = memview.project_files(pid, home)
        data = [x for x in listed if x.get("kind") != "rules"]
        files += len(data)
        if pid != "me":
            d = ap.project_dir(pid, home)
            mine = [str(x.get("path") or "").rstrip("/") for x in data if (x.get("base") or "drawer") == "drawer"]
            rules = [str(x.get("path") or "") for x in listed if x.get("kind") == "rules"]
            for rel in _drawer_files(d):
                if any(fnmatch.fnmatch(rel, p) for p in (*OWN, *rules)) or any(rel == p or rel.startswith(p + "/") for p in mine if p):
                    continue
                out.append(f"{pid}: {rel} 이 자료 목록에 없어요 (그 프로젝트 팩의 aide-pack.json memory.files나 project.json memory_files에 더하세요)")
        for x in data:
            p = memview.resolve(x, pid, home)
            if p is None:
                if x.get("base") == "setup":
                    continue  # a setup answer not given yet: nothing to show, nothing missing
                out.append(f"{pid}: 목록의 {x['id']} 경로가 잘못됐어요 ({x.get('path')})")
            elif not p.exists() and not _made_on_use(x):
                out.append(f"{pid}: 목록의 {x['id']} 파일이 없어요 ({memview._short(p)})")
        try:
            shown = {r["id"] for r in memview.view("project", pid)["items"]} if home == aide.aide_home()[0] else {x["id"] for x in data}
        except (KeyError, OSError) as e:
            out.append(f"{pid}: 지도 패널이 이 프로젝트를 못 읽어요 ({e})")
            continue
        for x in data:
            if x["id"] not in shown:
                out.append(f"{pid}: 목록의 {x['id']} 이 지도 패널에 안 나와요")
    page = (Path(__file__).parent / "app.html").read_text(errors="replace")
    if 'mwRow("project"' not in page:
        out.append("기억 목록에 '프로젝트' 줄이 없어요 (cc/app.html mwListHtml)")
    return out, files


def main():
    out, files = problems()
    for line in out:
        print(line)
    if out:
        return 1
    print(f"기억 지도 점검 통과 (자료 {files}개, 모두 지도에 있음)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
