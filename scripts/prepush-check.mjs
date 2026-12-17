// git pre-push check: blocks a push that carries your private words or a key. It reads every commit being pushed: author,
// committer and message, tag messages, branch names, and the names and contents of the files each commit adds or changes.
// Private words: ~/.aide/private-words.txt, kept outside the repo (format in scripts/setup-prepush.sh). Any doubt blocks.
// Skip it once, on purpose: git push --no-verify
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { contentRules } from "./release/scan.mjs";

const git = (...args) => execFileSync("git", args, { maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] });
const line = (...args) => { try { return git(...args).toString().trim(); } catch { return ""; } };
const stop = (why) => { console.error(`Push blocked: ${why}`); process.exit(1); };
const norm = (s) => s.normalize("NFC").toLowerCase();

const LIST = join(process.env.AIDE_HOME || join(homedir(), ".aide"), "private-words.txt");
let listed;
try { listed = readFileSync(LIST, "utf8").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#")); }
catch { stop(`the list of private words cannot be read (${LIST}).`); }
const words = listed.filter((l) => !l.startsWith("!")).map(norm);
if (!words.length) stop(`the list of private words is empty (${LIST}).`);

// What is public on purpose: your "!" lines, the GitHub noreply author set for this repo, the repo's own GitHub address,
// and the copyright line of the license. These exact phrases are set aside before looking for private words.
const email = line("config", "user.email");
const repo = /github\.com[:/]([^/]+\/[^/]+?)(\.git)?$/.exec(line("remote", "get-url", "origin"))?.[1];
let license = "";
try { license = readFileSync("LICENSE.md", "utf8"); } catch {}
const allowed = [
  ...listed.filter((l) => l.startsWith("!")).map((l) => l.slice(1).trim()),
  email.endsWith("@users.noreply.github.com") ? `${line("config", "user.name")} <${email}>` : "",
  repo ? `github.com/${repo}` : "",
  ...(license.match(/^Copyright .*$/gm) ?? []),
].filter(Boolean).map(norm);

const keys = contentRules([]).filter(([name]) => !["email", "home path"].includes(name)); // the secret patterns only
const hits = new Set();
function check(where, text) {
  for (const [name, re] of keys) { re.lastIndex = 0; if (re.test(text)) hits.add(`${where}: ${name}`); }
  let left = norm(text);
  for (const a of allowed) left = left.split(a).join(" ");
  for (const w of words) if (left.includes(w)) hits.add(`${where}: private word "${w}"`);
}

const remote = process.argv[2] ?? "";
const seen = new Set();
try {
  for (const row of readFileSync(0, "utf8").split("\n")) {
    const [localRef, local, remoteRef, old] = row.split(" ");
    if (!old || /^0+$/.test(local)) continue; // nothing, or a branch being deleted
    check("branch or tag name", remoteRef);
    for (let id = local; line("cat-file", "-t", id) === "tag"; ) {
      const tag = git("cat-file", "tag", id).toString();
      check(`tag ${localRef}`, tag);
      id = /^object (\w+)/.exec(tag)[1];
    }
    const known = !/^0+$/.test(old) && line("cat-file", "-t", old) ? [old] : [];
    for (const commit of git("rev-list", local, "--not", ...known, `--remotes=${remote}`).toString().split("\n").filter(Boolean)) {
      if (seen.has(commit)) continue;
      seen.add(commit);
      const at = commit.slice(0, 8);
      check(`commit ${at} (author or message)`, git("cat-file", "commit", commit).toString());
      // -z records: ":<old mode> <new mode> <old id> <new id> <status>" then the path
      const parts = git("diff-tree", "-r", "-m", "--root", "--no-commit-id", "--no-renames", "-z", commit).toString().split("\0");
      for (let i = 0; i + 1 < parts.length; i += 2) {
        const [, mode, , blob, status] = parts[i].split(" ");
        const path = parts[i + 1];
        if (status === "D" || mode === "160000") continue;
        check(`commit ${at}, file name ${path}`, path);
        check(`commit ${at}, ${path}`, git("cat-file", "blob", blob).toString());
      }
    }
  }
} catch (e) {
  stop(`the check itself failed (${String(e.message).split("\n")[0]}).`);
}
if (hits.size) stop(`private words or keys found.\n  ${[...hits].slice(0, 30).join("\n  ")}`);
