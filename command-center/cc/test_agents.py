"""python3 -m unittest cc.test_agents: Settings › Agents (cc/agents.py). A made-up home folder; the real list of tools."""
import json
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from unittest import mock

from cc import agents, memview, server

BODY = """---
name: coder
description: Coder of the Demo pack. Builds things.
model: sonnet
tools: Bash, Read
---
You are the Coder.
[Pack card] Demo: a project
[Role card] Coder: Builds things.
[Aide common rules] rules
- a rule
[Same memory as the main] what main knows
[Role card] a heading inside a list
"""


class Agents(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.home = Path(self.tmp.name)
        (self.home / "plugins/demo/agents").mkdir(parents=True)
        (self.home / "work").mkdir()
        for r in ("coder", "pm"):
            (self.home / f"plugins/demo/agents/{r}.md").write_text(BODY)
        self.built = {"agents": [
            {"key": "demo:coder", "project": "Demo", "role": "Coder", "does": "Builds things.", "tools": ["Bash", "Read", "mcp__aide__browse"], "never": []},
            {"key": "demo:pm", "project": "Demo", "role": "PM", "does": "Plans.", "tools": None, "never": ["mcp__aide__read_posting"]}]}
        (self.home / "work/agents.json").write_text(json.dumps(self.built))

    def tearDown(self):
        self.tmp.cleanup()

    def agent(self, key, v=None):
        return next(a for p in (v or agents.view(self.home))["projects"] for a in p["agents"] if a["key"] == key)

    def saved(self):
        f = self.home / "agent-tools.json"
        return json.loads(f.read_text())["off"] if f.exists() else None

    def test_real_tools_only(self):
        self.assertEqual([t["id"] for t in self.agent("demo:coder")["tools"]], ["run", "read", "browser"])
        pm = [t["id"] for t in self.agent("demo:pm")["tools"]]
        self.assertIn("services", pm)
        self.assertNotIn("posting", pm)

    def test_the_text_is_the_whole_file(self):
        a = self.agent("demo:coder")
        self.assertEqual([p["id"] for p in a["parts"]], ["start", "project", "job", "rules", "main"])
        whole = "\n".join(agents.text("demo:coder", i, self.home)["text"] for i in range(len(a["parts"])))
        self.assertEqual(whole, BODY.split("\n---\n", 1)[1].strip())

    def project(self, **card):
        d = self.home / "projects/demo-id"
        d.mkdir(parents=True, exist_ok=True)
        (d / "project.json").write_text(json.dumps({"id": "demo-id", "name": "Demo", "roles": ["Coder", "PM"], **card}))
        return d / "project.json"

    def test_only_its_own_things(self):
        """The project's id (not the first part of the key), the job from the project's card, folders and files it is given."""
        self.project(role_cards={"PM": "Plans it. " + "More. " * 60})
        (self.home / "plugins/demo/agents/coder.md").write_text(BODY.replace("[Aide common rules]", "[This pack's repositories] /x/one, /x/two words\n[Aide common rules]")
            .replace("[Same memory", "[Claude Code instructions for this repository] as written\n/x/one/AGENTS.md (first 6,000 characters)\n# text\n[Same memory"))
        (self.home / "plugins/demo/agents/pm.md").write_text(BODY.replace("[Aide common rules]", f"[This pack's drawer] {self.home}/projects/demo-id (only here)\n[Aide common rules]"))
        v = agents.view(self.home)
        self.assertEqual(v["projects"][0]["pid"], "demo-id")
        coder, pm = self.agent("demo:coder", v), self.agent("demo:pm", v)
        self.assertEqual([f["name_en"] for f in coder["folders"]], ["one", "two words"])
        self.assertEqual([f["name_en"] for f in pm["folders"]], ["Aide's Demo folder"])
        self.assertEqual([(f["id"], f["name"]) for f in coder["docs"]], [("-x-one:AGENTS.md", "one · AGENTS.md")])
        self.assertEqual((coder["card"], pm["docs"]), ("Builds things.", []))
        self.assertGreater(len(pm["card"]), 360)
        self.assertLessEqual(len(pm["does"]), 170)

    def test_a_long_job_is_kept_whole_or_refused(self):
        f = self.project()
        with mock.patch.dict("os.environ", {"AIDE_HOME": str(self.home)}):
            memview.set_role_card({"pack": "demo-id", "role": "PM", "text": "a" * 2439})
            self.assertEqual(len(json.loads(f.read_text())["role_cards"]["PM"]), 2439)
            with self.assertRaises(ValueError):
                memview.set_role_card({"pack": "demo-id", "role": "PM", "text": "a" * 4001})
            self.assertEqual(len(json.loads(f.read_text())["role_cards"]["PM"]), 2439)

    def test_the_rules_by_heading_and_who_is_not_given_one(self):
        g = memview._rule_groups("[Aide common rules] x\n- one\n- two\n\nA new heading\n- three", {"PM": "- one\n- two", "QA": "- one"})
        self.assertEqual([x["title_en"] for x in g], ["Always", "A new heading"])
        self.assertEqual([(i["text"], i["not"]) for x in g for i in x["items"]], [("one", []), ("two", ["QA"]), ("three", [])])

    def test_off_and_on_again(self):
        v = agents.switch({"key": "demo:coder", "tool": "run", "on": False}, self.home)
        self.assertEqual(self.saved(), {"demo:coder": ["run"]})
        self.assertFalse(self.agent("demo:coder", v)["tools"][0]["on"])
        self.assertTrue(self.agent("demo:pm", v)["tools"][0]["on"])
        agents.switch({"key": "demo:coder", "tool": "run", "on": True}, self.home)
        self.assertIsNone(self.saved())

    def test_a_switch_never_gives(self):
        for body in ({"key": "demo:coder", "tool": "edit", "on": True}, {"key": "demo:coder", "tool": "restart", "on": True},
                     {"key": "demo:pm", "tool": "posting", "on": True}, {"key": "nobody", "tool": "run", "on": False}):
            with self.assertRaises(KeyError):
                agents.switch(body, self.home)
        self.assertIsNone(self.saved())

    def test_a_broken_file_is_said_and_not_written_over(self):
        (self.home / "agent-tools.json").write_text("{broken")
        self.assertTrue(agents.view(self.home)["broken"])
        with self.assertRaises(ValueError):
            agents.switch({"key": "demo:coder", "tool": "run", "on": False}, self.home)
        self.assertEqual((self.home / "agent-tools.json").read_text(), "{broken")

    def test_before_the_first_restart(self):
        (self.home / "work/agents.json").unlink()
        v = agents.view(self.home)
        self.assertFalse(v["ready"])
        self.assertEqual([t["id"] for t in self.agent("demo:coder", v)["tools"]], ["run", "read"])
        with self.assertRaises(KeyError):
            agents.switch({"key": "demo:coder", "tool": "run", "on": False}, self.home)

    def test_a_worker_of_the_users_own_folder(self):
        """No agents.json: the file itself. Its job is the worker's, not edited here; its folder is the project's."""
        (self.home / "work/agents.json").unlink()
        self.project(made_from="claude-code", repos=["/x/shop"], workers={"Tester": {"job": "Runs the tests.", "access": "read"}}, role_cards={"Coder": "other"})
        (self.home / "plugins/demo/agents/coder.md").write_text("---\nname: tester\ndescription: Demo project, Tester. Runs the tests. Started with the project_work tool.\ntools: Read, Grep\n---\nYou are Tester\n\n[Instructions the user wrote for Claude Code] Follow them\n/x/shop/CLAUDE.md\n# text")
        v = agents.view(self.home)
        a = self.agent("demo:coder", v)
        self.assertEqual((v["switches"], a["role"], a["card"], a["edit"]), ("none", "Tester", "Runs the tests.", False))
        self.assertEqual(([f["name_en"] for f in a["folders"]], [d["name"] for d in a["docs"]], [t["id"] for t in a["tools"]]), (["shop"], ["shop · CLAUDE.md"], ["read", "find"]))
        given, apart = memview._agent_texts(self.home)
        self.assertEqual((list(given), apart), (["Coder"], ["Demo"]))

    def test_the_server_opens_no_switch(self):
        with mock.patch.dict("os.environ", {"AIDE_HOME": str(self.home)}):
            s = server.Server(("127.0.0.1", 0), server.Handler)
            threading.Thread(target=s.serve_forever, daemon=True).start()
            at = f"http://127.0.0.1:{s.server_port}"
            body = json.dumps({"key": "demo:coder", "tool": "run", "on": False}).encode()
            try:
                self.assertEqual(urllib.request.urlopen(at + "/api/aide/agents").status, 200)
                self.assertEqual(urllib.request.urlopen(at + "/hat/coder.png").status, 200)
                with self.assertRaises(urllib.error.HTTPError):
                    urllib.request.urlopen(urllib.request.Request(at + "/api/aide/agent-tool", body, {"Content-Type": "application/json", "Origin": at, "X-CC-Press": "agent-tool"}))
                self.assertIsNone(self.saved())
            finally:
                s.shutdown()
                s.server_close()


if __name__ == "__main__":
    unittest.main()
