// Pre-bakes the gat (traditional Korean hat) images for the roles: node helper/assets/bake-gat.mjs
// Opens bake-gat.html with headless Chrome and writes the resulting PNG sheets to helper/assets/gat/. build-app.sh puts them inside the app (Resources/gat).
import { execFileSync } from "node:child_process";
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const dom = execFileSync(chrome, ["--headless=new", "--disable-gpu", "--allow-file-access-from-files", "--virtual-time-budget=120000",
  `--user-data-dir=${join(process.env.TMPDIR || "/tmp", "aide-bake-gat")}`, "--dump-dom", "file://" + join(here, "bake-gat.html")],
  { maxBuffer: 1 << 30, encoding: "utf8" });
const m = dom.match(/<pre id="out">([\s\S]*?)<\/pre>/);
if (!m || !m[1].startsWith("{")) { console.error("Bake failed:", m ? m[1].slice(0, 300) : dom.slice(0, 300)); process.exit(1); }
const out = JSON.parse(m[1].replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">"));
const dir = join(here, "gat"); mkdirSync(dir, { recursive: true });
for (const [name, s] of Object.entries(out.sheets)) {
  writeFileSync(join(dir, name + ".png"), Buffer.from(s.png.split(",")[1], "base64"));
  out.meta[name] = s.n;
}
writeFileSync(join(dir, "meta.json"), JSON.stringify(out.meta, null, 1));
console.log(Object.keys(out.sheets).length, "sheets →", dir);
