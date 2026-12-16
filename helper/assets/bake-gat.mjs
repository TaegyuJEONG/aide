// 역할의 갓 그림을 미리 굽는다: node helper/assets/bake-gat.mjs
// 헤드리스 크롬으로 bake-gat.html을 열어 나온 PNG 판들을 helper/assets/gat/에 쓴다. build-app.sh가 앱 안(Resources/gat)에 넣는다.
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
if (!m || !m[1].startsWith("{")) { console.error("굽기 실패:", m ? m[1].slice(0, 300) : dom.slice(0, 300)); process.exit(1); }
const out = JSON.parse(m[1].replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">"));
const dir = join(here, "gat"); mkdirSync(dir, { recursive: true });
for (const [name, s] of Object.entries(out.sheets)) {
  writeFileSync(join(dir, name + ".png"), Buffer.from(s.png.split(",")[1], "base64"));
  out.meta[name] = s.n;
}
writeFileSync(join(dir, "meta.json"), JSON.stringify(out.meta, null, 1));
console.log(Object.keys(out.sheets).length, "판 →", dir);
