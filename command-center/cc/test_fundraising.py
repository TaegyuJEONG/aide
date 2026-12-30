"""python3 -m unittest cc.test_fundraising: the built-in example project, Program Apply (cc/fundraising.py, cc/fundraising.js).

Everything runs in a temporary home and a temporary data folder; the real ~/.aide is never read or written.
The last test starts Command Center on FR_TEST_PORT (default 8961) with that home and reads the API over HTTP.
"""
import hashlib
import shutil
import json
import os
import re
import subprocess
import sys
import tempfile
import time
import unittest
from unittest import mock
import urllib.request
from datetime import date
from pathlib import Path

from cc import fundraising, services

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


class CleanInstallTest(unittest.TestCase):
    """No install adds the example. The walk reads it from memory, and an older unused one is put aside."""
    setUp = SeedTest.setUp
    seed = SeedTest.seed
    backlog = SeedTest.backlog

    def test_the_sample_needs_no_files(self):
        s = fundraising.sample()
        self.assertTrue(any("Kilnbook" in r["value"] for r in s["profile"]))
        self.assertEqual(len(s["answers"]), 2)
        self.assertEqual(list(self.tmp.iterdir()), [])

    def test_no_project_no_page(self):
        listed = lambda: [m["id"] for m in services.manifests()]
        with mock.patch.object(services, "_home", lambda: self.home):
            self.assertNotIn("fundraising", listed())
            self.seed()
            self.assertIn("fundraising", listed())

    def test_an_unused_example_is_put_aside_whole(self):
        self.seed()
        was = snapshot(self.home / "projects" / "fundraising")
        self.assertTrue(fundraising.retire(self.home, self.data))
        self.assertFalse((self.home / "projects" / "fundraising").exists())
        now = snapshot(self.home / "hidden" / "fundraising")
        self.assertEqual({k: v for k, v in now.items() if k != "backlog.json"}, was)
        self.assertIn("Remove AI signals", (self.home / "hidden" / "fundraising" / "backlog.json").read_text())
        self.assertEqual(self.backlog(), [])
        self.assertFalse(fundraising.retire(self.home, self.data))

    def test_a_used_example_stays(self):
        def told():
            (fundraising.shared(self.home) / "told.jsonl").write_text('{"a": "mine"}\n')

        def status():
            fundraising.set_status(self.home, "northwind", "submitted")

        def edited():
            f = fundraising.shared(self.home) / "profile.json"
            f.write_text(f.read_text().replace("Portugal", "France"))
            os.utime(f, (time.time() + 600,) * 2)

        def backlog():
            fundraising_backlog().add("Call them", "user", "fundraising")

        def worked():
            (self.home / "tasks.jsonl").write_text('{"id": "a", "pack": "fundraising"}\n')

        fundraising_backlog = lambda: __import__("cc.backlog").backlog.BacklogStore(self.data / "backlog.json")
        for use in (told, status, edited, backlog, worked):
            shutil.rmtree(self.tmp, ignore_errors=True)
            self.seed()
            use()
            before = snapshot(self.tmp)
            self.assertFalse(fundraising.retire(self.home, self.data), use.__name__)
            self.assertEqual(snapshot(self.tmp), before, use.__name__)


class RealProgramsTest(unittest.TestCase):
    """The checked list on the Programs page, apart from the made-up example."""
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.home = self.tmp / "home"
        fundraising.seed(self.home, self.tmp / "data")
        (self.home / "me").mkdir(parents=True, exist_ok=True)
        self.done("done")
        self.list = self.tmp / "list.json"
        self.old = os.environ.get("VS_PROGRAM_LIST")
        os.environ["VS_PROGRAM_LIST"] = str(self.list)
        self.write({"checked": "2026-12-20", "programs": [
            {"id": "past", "name": "Lantern", "deadline": "2027-01-09", "url": "https://lantern.example/"},
            {"id": "today", "name": "Harbor", "deadline": "2027-01-10", "form_url": "javascript:alert(1)", "sources": {"terms": "ftp://x", "stage": "https://harbor.example/s"}},
            {"id": "none", "name": "Open Sea", "sign_in": "maybe"}, {"id": "odd", "name": "Odd", "deadline": "2027-02-31"}, {"name": "no id"}, "text"],
            "questions": [{"id": "team", "question": "Who?", "asked_by": ["today"], "source_urls": ["https://harbor.example/apply"]}]})

    def tearDown(self):
        os.environ.pop("VS_PROGRAM_LIST") if self.old is None else os.environ.update(VS_PROGRAM_LIST=self.old)

    def done(self, step):
        (self.home / "me" / "first-run.json").write_text(json.dumps({"step": step}))

    def write(self, x):
        self.list.write_text(x if isinstance(x, str) else json.dumps(x))

    def rows(self):
        return {p["id"]: p for p in fundraising.real_programs(self.home, date(2027, 1, 10))["programs"]}

    def test_deadline_against_today_and_unknown_stays_unknown(self):
        r = self.rows()
        self.assertEqual(list(r), ["today", "none", "odd", "past"])  # a passed one goes last
        self.assertEqual([(r[k]["passed"], r[k]["days"]) for k in r], [(False, 0), (None, None), (None, None), (True, -1)])
        self.assertIsNone(r["today"]["form_url"])
        self.assertEqual(r["today"]["sources"], {"stage": "https://harbor.example/s"})
        self.assertIsNone(r["none"]["sign_in"])
        self.assertIsNone(r["none"]["terms"])
        self.assertEqual([q["id"] for q in r["today"]["questions"]], ["team"])

    def test_the_example_is_apart(self):
        fundraising.set_status(self.home, "today", "waiting")
        s = fundraising.state(self.home)
        self.assertEqual([p["id"] for p in s["programs"]], ["founder-program", "northwind"])
        self.assertTrue(all("(example)" not in p["name"] for p in s["real"]["programs"]))
        self.assertEqual(self.rows()["today"]["status"], "waiting")

    def test_status_with_kept_answers(self):
        sets = {"sets": [{"program": "today", "at": "2099-01-01T00:00:00.000Z", "project": {"cwd": "/x", "name": "x"}, "answers": [{"id": "what", "answer": "a"}, "bad"]}]}
        (self.home / "me" / "program-answers.json").write_text(json.dumps(sets))
        self.assertEqual(self.rows()["today"]["status"], "preparing")
        self.assertEqual(len(self.rows()["today"]["sets"][0]["answers"]), 1)
        fundraising.set_status(self.home, "today", "submitted")
        self.assertEqual(self.rows()["today"]["status"], "submitted")

    def test_a_missing_or_broken_list_says_so(self):
        self.write("{half")
        self.assertEqual(fundraising.real_programs(self.home)["problem"], "broken")
        self.list.unlink()
        self.assertEqual(fundraising.real_programs(self.home)["problem"], "missing")
        self.assertEqual(fundraising.state(self.home)["example"], True)

    def test_a_press_is_one_line_for_aide(self):
        self.assertTrue(fundraising.press(self.home, {"do": "prepare", "id": "today", "extra": "x"})["ok"])
        line = json.loads((self.home / "me" / "first-job-act.jsonl").read_text())
        self.assertEqual({k: line[k] for k in ("do", "id")}, {"do": "prepare", "id": "today"})
        self.assertNotIn("extra", line)
        for bad in ({"do": "prepare", "id": "northwind"}, {"do": "submit"}, {"do": "answer", "id": "what"}, None, {"do": "answer", "id": "what", "text": "x" * 4000}):
            self.assertFalse(fundraising.press(self.home, bad)["ok"], bad)
        self.done("project")
        self.assertEqual(fundraising.press(self.home, {"do": "prepare", "id": "today"})["error"], fundraising.WAIT)

    def test_none_of_the_projects_can_be_pressed(self):
        self.assertTrue(fundraising.press(self.home, {"do": "none"})["ok"])

    def test_the_tabs_are_named_after_what_is_in_them(self):
        views = {v["id"]: v["title_en"] for v in json.loads((Path(fundraising.__file__).parents[1] / "services/fundraising/service.json").read_text())["views"]}
        self.assertEqual((views["programs"], views["shortlist"]), ("Startup programs", "Investors"))
        page = Path(fundraising.__file__).with_name("fundraising.js").read_text()
        for vid in ("programs", "material"):  # Investors is not in the side menu any more
            self.assertIn(f'["{vid}", "{views[vid]}"]', page)

    def test_memory_lists_the_files_of_the_example(self):
        from cc import memview
        home = Path(tempfile.mkdtemp()) / ".aide"
        fundraising.seed(home, home / "command-center")
        items = memview.project_files("fundraising", home)
        self.assertEqual({x["id"] for x in items}, {"profile", "answers", "programs", "shortlist"})
        for x in items:
            self.assertTrue(memview.resolve(x, "fundraising", home).exists(), x["id"])

    def test_the_list_that_comes_with_aide(self):
        os.environ["VS_PROGRAM_LIST"] = str(fundraising.PROGRAM_LIST)
        r = fundraising.real_programs(self.home)
        self.assertNotIn("problem", r)
        self.assertTrue(r["checked"])
        for p in r["programs"]:
            self.assertTrue(p["url"] and p["sources"], p["id"])


class FilesTest(unittest.TestCase):
    def test_no_korean(self):
        for p in MINE:
            text = p.read_text()
            self.assertIsNone(re.search(r"[\u1100-\u11ff\u3130-\u318f\uac00-\ud7af]", text), f"Korean in {p.name}")


class KeptAnswersTest(unittest.TestCase):
    """The Answers tab: what Aide prepared and keeps, newest first; blanks are not answers."""

    def test_kept(self):
        home = Path(tempfile.mkdtemp()) / ".aide"
        (home / "me").mkdir(parents=True)
        one = {"at": "2026-01-01T00:00:00Z", "answers": [{"label": "Country", "answer": "Portugal", "source": "your CV"}]}
        two = {"at": "2026-02-01T00:00:00Z", "answers": [{"label": "Team", "answer": "Just me", "state": "said"}, {"label": "Users", "answer": ""}]}
        (home / "me" / "program-answers.json").write_text(json.dumps({"sets": [one, two]}))
        self.assertEqual([a["q"] for a in fundraising.kept_answers(home)], ["Team", "Country"])


class OwnProfileTest(unittest.TestCase):
    """The user's own things (me/program-profile.json, written by the engine) never mix with the made-up example."""

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.home = self.tmp / ".aide"
        fundraising.seed(self.home, self.home / "command-center")
        self.cv = self.tmp / "cv.pdf"
        self.cv.write_text("x")

    def keep(self):
        (self.home / "me").mkdir(parents=True, exist_ok=True)
        old = {"name": "old-app", "at": "2026-01-01T00:00:00Z", "items": {"deck": {"value": "old.pdf"}}}
        new = {"name": "new-app", "at": "2026-02-01T00:00:00Z", "items": {"deck": {"value": "new.pdf", "path": str(self.tmp / "gone.pdf")}}}
        (self.home / "me" / "program-profile.json").write_text(json.dumps({
            "you": {"cv": {"value": "cv.pdf", "where": "Documents", "found": "2026-02-01T10:00:00Z", "path": str(self.cv), "url": "file:///x"}},
            "company": {"/p/old": old, "/p/new": new}, "rules": ["Never make things up. You press Submit."],
            "facts": [{"label": "Founder", "answer": "A cook.", "quote": "cook", "from": "cv"},
                      {"label": "Money", "answer": "Monthly.", "quote": "monthly", "from": "deck", "cwd": "/p/old"}]}))

    def test_none_until_the_user_has_one(self):
        self.assertIsNone(fundraising.state(self.home)["mine"])
        self.assertTrue(fundraising.state(self.home)["example"])

    def test_it_is_the_users_own_and_the_example_stays_apart(self):
        self.keep()
        s = fundraising.state(self.home)
        self.assertNotRegex(json.dumps(s["mine"]), "Lena|Kilnbook")
        self.assertIn("Kilnbook", json.dumps(s["profile"]))
        rows = {r["id"]: r for r in s["mine"]["materials"]}
        self.assertEqual((len(rows), rows["cv"]["value"], rows["cv"]["found"], rows["cv"]["gone"], rows["cv"]["url"]), (7, "cv.pdf", "2026-02-01", False, None))
        self.assertEqual((s["mine"]["project"], rows["deck"]["value"], rows["deck"]["gone"]), ("new-app", "new.pdf", True))
        self.assertEqual([f["label"] for f in s["mine"]["facts"]], ["Founder"])
        self.assertEqual(s["mine"]["answers"], [])

    def test_the_company_part_follows_the_form(self):
        self.keep()
        m = fundraising.mine(self.home, "/p/old")
        self.assertEqual((m["project"], [f["label"] for f in m["facts"]]), ("old-app", ["Founder", "Money"]))

    def test_a_broken_file_is_no_profile(self):
        self.keep()
        (self.home / "me" / "program-profile.json").write_text("{half")
        self.assertIsNone(fundraising.state(self.home)["mine"])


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
            self.assertEqual([v["id"] for v in fr["views"]], ["programs", "shortlist", "material", "agents", "skills"])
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
