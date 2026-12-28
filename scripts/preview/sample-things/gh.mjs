// The stand-in for the gh tool in the sample walk: signed out until the walk's "Connect GitHub" pop-up was answered.
import { readFileSync } from "node:fs";
import { join } from "node:path";

const a = process.argv.slice(2), cmd = `${a[0]} ${a[1]}`;
let opened = [];
try { opened = JSON.parse(readFileSync(join(process.env.AIDE_HOME ?? "", "me", "reach.json"), "utf8")).opened ?? []; } catch {}
if (!opened.includes("github")) process.exit(1);
const soup = a.includes("sam-sample/soup-shelf");
const out = { "auth status": "", "api user": { login: "sam-sample", name: "Sam Sample", public_repos: 8 },
  "release list": soup ? ["search by any part of a name", "tags", "a quieter page", "first version"].map((name, i) => ({ name, tagName: `v${4 - i}`, isDraft: false })) : [],
  "issue list": soup ? [{ number: 7, title: "Search misses a recipe with an accent in its name", url: "https://github.com/sam-sample/soup-shelf/issues/7" }] : [] }[cmd];
if (out === undefined) process.exit(1);
process.stdout.write(typeof out === "string" ? out : JSON.stringify(out));
