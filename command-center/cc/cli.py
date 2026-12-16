"""Command-line access to the task store, for the daily Claude run and scripts.

  python3 -m cc.cli list [--open]                 tasks as JSON
  python3 -m cc.cli add --title T --area A [--priority P2] [--status Inbox] [--source S]
                        [--next N] [--due YYYY-MM-DD] [--frequency One-off]
  python3 -m cc.cli update ID [--status S] [--next N] [--priority P] [--due D]
  python3 -m cc.cli snapshot                      refresh data/snapshot.json and print it
  python3 -m cc.cli idea list                     idea bank as JSON
  python3 -m cc.cli idea add --title-ko T [--title-en T] [--pitch-ko P] [--pitch-en P]
                             [--said "the user's words"] [--tags a,b] [--source Aide]
  python3 -m cc.cli idea note ID "a later thought" [--by Aide]

Ideas are also written over HTTP while the server runs (POST /api/ideas, same fields); the server then
fills the missing language by itself. The CLI writes data/ideas.json directly and does not translate.

`add` skips a task whose source matches an existing open task, so re-running is safe.
"""
import argparse
import json
import sys
from pathlib import Path

from cc import collectors
from cc.ideas import IdeaStore
from cc.tasks import STATUSES, TaskStore

ROOT = Path(__file__).resolve().parent.parent
store = TaskStore(ROOT / "data/tasks.json", seed=ROOT / "seed_tasks.json")
ideas = IdeaStore(ROOT / "data/ideas.json")
IDEA_FIELDS = ("title_ko", "title_en", "pitch_ko", "pitch_en", "said", "tags", "source")
FIELDS = ("title", "area", "priority", "status", "source", "next", "due", "frequency")


def main(argv=None):
    parser = argparse.ArgumentParser(prog="cc.cli")
    sub = parser.add_subparsers(dest="cmd", required=True)
    ls = sub.add_parser("list")
    ls.add_argument("--open", action="store_true", help="only tasks not Done")
    add = sub.add_parser("add")
    upd = sub.add_parser("update")
    upd.add_argument("id")
    for p in (add, upd):
        for f in FIELDS:
            p.add_argument(f"--{f}")
    sub.add_parser("snapshot")
    idea = sub.add_parser("idea").add_subparsers(dest="icmd", required=True)
    idea.add_parser("list")
    iadd = idea.add_parser("add")
    for f in IDEA_FIELDS:
        iadd.add_argument(f"--{f.replace('_', '-')}", dest=f)
    inote = idea.add_parser("note")
    inote.add_argument("id")
    inote.add_argument("text")
    inote.add_argument("--by", default="Aide")
    args = parser.parse_args(argv)

    if args.cmd == "list":
        tasks = store.all()
        if args.open:
            tasks = [t for t in tasks if t["status"] != "Done"]
        print(json.dumps(tasks, ensure_ascii=False, indent=1))
    elif args.cmd == "add":
        fields = {f: getattr(args, f) for f in FIELDS if getattr(args, f)}
        if not fields.get("title") or not fields.get("area"):
            parser.error("add needs --title and --area")
        if fields.get("status") and fields["status"] not in STATUSES:
            parser.error(f"--status must be one of {STATUSES}")
        source = fields.get("source")
        dup = next((t for t in store.all() if source and t["source"] == source and t["status"] != "Done"), None)
        if dup:
            print(json.dumps({"skipped": "duplicate source", "id": dup["id"]}))
            return
        print(json.dumps(store.create(fields), ensure_ascii=False))
    elif args.cmd == "update":
        fields = {f: getattr(args, f) for f in FIELDS if getattr(args, f)}
        print(json.dumps(store.update(args.id, fields), ensure_ascii=False))
    elif args.cmd == "idea":
        if args.icmd == "list":
            out = ideas.all()
        elif args.icmd == "add":
            out = ideas.create({f: getattr(args, f) for f in IDEA_FIELDS if getattr(args, f)})
        else:
            out = ideas.note(args.id, args.text, args.by)
        print(json.dumps(out, ensure_ascii=False, indent=1))
    elif args.cmd == "snapshot":
        data = collectors.collect_all()
        (ROOT / "data").mkdir(exist_ok=True)
        (ROOT / "data/snapshot.json").write_text(json.dumps(data, ensure_ascii=False))
        print(json.dumps(data, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    sys.exit(main())
