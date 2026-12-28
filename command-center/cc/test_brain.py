"""What the Claude Code runs of brain.py may do: they read outside text, so they can do nothing with it."""
import json
import subprocess
import unittest
from unittest import mock

from cc import brain


class Runs(unittest.TestCase):
    def commands(self, call, result):
        seen = []

        def run(cmd, **kw):
            if cmd[0] != brain.CLAUDE:
                return subprocess.CompletedProcess(cmd, 1, "", "")
            seen.append(cmd)
            return subprocess.CompletedProcess(cmd, 0, json.dumps({"result": json.dumps(result)}), "")

        with mock.patch.object(brain.subprocess, "run", run):
            call()
        return seen

    def test_draft_and_translate_have_no_tools(self):
        for call, result in ((lambda: brain.draft("x", "en", None, [], "2026-01-01"), {}),
                             (lambda: brain.translate({"title_ko": "x"}, "en"), {})):
            cmd, = self.commands(call, result)
            self.assertEqual(cmd[cmd.index("--tools") + 1], "")
            self.assertEqual(cmd[cmd.index("--setting-sources") + 1], "")
            self.assertIn("--strict-mcp-config", cmd)
            self.assertNotIn("--allowedTools", cmd)

    def test_radar_may_only_read_mail(self):
        cmd, = self.commands(lambda: brain.radar("none", {}, [], "2026-01-01"), [])
        self.assertEqual(cmd[cmd.index("--allowedTools") + 1], brain.GMAIL_TOOLS)
        for tool in ("Bash", "Read", "Write", "WebFetch", "WebSearch"):
            self.assertIn(tool, cmd[cmd.index("--disallowedTools") + 1].split(","))
        self.assertEqual(cmd[cmd.index("--setting-sources") + 1], "")


if __name__ == "__main__":
    unittest.main()
