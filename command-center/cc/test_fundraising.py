"""python3 -m unittest cc.test_fundraising: the built-in example project, Program Apply (cc/fundraising.py, cc/fundraising.js).

Everything runs in a temporary home and a temporary data folder; the real ~/.aide is never read or written.
The last test starts Command Center on FR_TEST_PORT (default 8961) with that home and reads the API over HTTP.
"""
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.request
from pathlib import Path

from cc import fundraising

CC = Path(__file__).resolve().parent.parent
MINE = [CC / "cc" / "fundraising.py", CC / "cc" / "fundraising.js", CC / "services" / "fundraising" / "service.json"]


def snapshot(root):
    return {str(p.relative_to(root)): hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted(Path(root).rglob("*")) if p.is_file()}


class SeedTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.home, self.data = self.tmp / "home", self.tmp / "home" / "command-center"

    def seed(self):
        return fundraising.seed(self.home, self.data)

    def backlog(self):
        return json.loads((self.data / "backlog.json").read_text())

    def test_seed_fills_every_part(self):
        self.assertTrue(self.seed())
        s = fundraising.state(self.home, self.backlog())
        labels = {r["id"]: r["value"] for r in s["profile"]}
        for fact in ("46 paying studios", "$3,630 a month", "5 hours every Sunday", "22 of the 30 studio owners", "4 years", "June 2026"):
            self.assertTrue(any(fact in v for v in labels.values()), fact)
        self.assertEqual(s["rules"], ["Never make things up. You press Submit."])
        self.assertGreaterEqual(len(s["answers"]), 2)
        self.assertEqual([p["name"] for p in s["programs"]][0], "Y Combinator (example)")
        self.assertGreaterEqual(len(s["shortlist"]), 2)
        self.assertEqual([b["title"] for b in s["backlog"]], ["Remove AI signals from answers"])
        self.assertFalse(s["backlog"][0]["done"])
        self.assertTrue((self.home / "projects" / "fundraising" / "project.json").is_file())
        self.assertEqual(json.loads((self.home / "projects" / "fundraising" / "project.json").read_text())["name"], "Program Apply")

    def test_seed_twice_changes_nothing(self):
        self.seed()
        before = snapshot(self.tmp)
        self.assertEqual(self.seed(), [])
        self.assertEqual(snapshot(self.tmp), before)
        self.assertEqual(len(self.backlog()), 1)

    def test_seed_never_overwrites_user_data(self):
        sh = fundraising.shared(self.home)
        sh.mkdir(parents=True)
        (sh / "profile.json").write_text('{"rows": [{"id": "company", "label": "Company", "value": "Mine"}], "rules": []}')
        (self.data).mkdir(parents=True)
        (self.data / "backlog.json").write_text(json.dumps([{"id": "b1", "title": "My own item", "done": False, "project": "other"}]))
        self.seed()
        self.assertIn("Mine", (sh / "profile.json").read_text())
        self.assertEqual([b["title"] for b in self.backlog()], ["My own item", "Remove AI signals from answers"])

    def test_a_deleted_item_does_not_come_back(self):
        self.seed()
        (self.data / "backlog.json").write_text("[]")
        self.seed()
        self.assertEqual(self.backlog(), [])

    def test_status_is_one_more_line(self):
        self.seed()
        path = fundraising.shared(self.home) / "programs.jsonl"
        before = path.read_text()
        self.assertTrue(fundraising.set_status(self.home, "northwind", "submitted")["ok"])
        self.assertTrue(path.read_text().startswith(before))
        self.assertEqual(next(p for p in fundraising.programs(self.home) if p["id"] == "northwind")["status"], "submitted")
        self.assertFalse(fundraising.set_status(self.home, "northwind", "won")["ok"])
        self.assertFalse(fundraising.set_status(self.home, "nope", "waiting")["ok"])

    def test_missing_home(self):
        s = fundraising.state(self.tmp / "none")
        self.assertEqual((s["profile"], s["answers"], s["programs"], s["shortlist"], s["backlog"]), ([], [], [], [], []))


class FilesTest(unittest.TestCase):
    def test_no_korean(self):
        for p in MINE:
            text = p.read_text()
            self.assertIsNone(re.search(r"[\u1100-\u11ff\u3130-\u318f\uac00-\ud7af]", text), f"Korean in {p.name}")


class ServerTest(unittest.TestCase):
    def test_page_api_and_status(self):
        port = int(os.environ.get("FR_TEST_PORT", "8961"))
        tmp = Path(tempfile.mkdtemp())
        home, data = tmp / "home" / ".aide", tmp / "home" / ".aide" / "command-center"
        fundraising.seed(home, data)
        env = {**os.environ, "HOME": str(tmp / "home"), "AIDE_HOME": str(home), "CC_DATA": str(data), "CC_NO_REFRESH": "1"}
        proc = subprocess.Popen([sys.executable, "-m", "cc.server", "--port", str(port)], cwd=CC, env=env,
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            base = f"http://127.0.0.1:{port}"
            for _ in range(60):
                try:
                    urllib.request.urlopen(base + "/api/services", timeout=1).read()
                    break
                except OSError:
                    time.sleep(0.5)
            get = lambda path: urllib.request.urlopen(base + path, timeout=10).read().decode()
            svc = json.loads(get("/api/services"))
            fr = next(s for s in svc if s["id"] == "fundraising")
            self.assertEqual([v["id"] for v in fr["views"]], ["programs", "shortlist", "material", "skills"])
            self.assertEqual(fr["name_en"], "Program Apply")
            st = json.loads(get("/api/fundraising/state"))
            self.assertEqual(set(["profile", "rules", "answers", "programs", "shortlist", "backlog"]) - set(st), set())
            self.assertEqual(st["backlog"][0]["title"], "Remove AI signals from answers")
            self.assertIn("fr-pane", get("/fundraising.js"))
            self.assertIn("/fundraising.js", get("/?all"))  # a seeded-only home is a first run, so "/" goes to /welcome
            req = urllib.request.Request(base + "/api/fundraising/status", json.dumps({"id": "northwind", "status": "waiting"}).encode(),
                                         {"Content-Type": "application/json"})
            self.assertTrue(json.loads(urllib.request.urlopen(req, timeout=10).read())["ok"])
            self.assertEqual(next(p for p in json.loads(get("/api/fundraising/state"))["programs"] if p["id"] == "northwind")["status"], "waiting")
        finally:
            proc.terminate()
            proc.wait(timeout=10)


if __name__ == "__main__":
    unittest.main()
