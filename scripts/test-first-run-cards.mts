// First run, Aide's card: every button on the played Coder's and Designer's cards at every place they show, and the words the
// page waits for (cues) against the lines Aide says. On a throwaway home: no voice, no Chrome, nothing sent.
//   npx tsx scripts/test-first-run-cards.mts
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const T = mkdtempSync(join(tmpdir(), "first-run-cards-"));
Object.assign(process.env, { HOME: T, AIDE_HOME: join(T, "aide"), VS_LOCALE: "en-US", VS_MUTE: "1" });
const C = await import("../src/first-run-card.js");
const B = await import("../src/first-run-buttons.js");
const F = await import("../src/first-run-talk.js");
const { sounded } = await import("../src/voice.js");

let bad = 0;
const ok = (c: boolean, what: string, got: unknown = "") => { if (!c) { bad++; console.log(`FAIL  ${what}  ${JSON.stringify(got)}`); } else console.log(`PASS  ${what}`); };
const at = (place: string) => { const [step, view] = place.split("/"); mkdirSync(join(T, "aide", "me"), { recursive: true }); writeFileSync(C.stateFile(), JSON.stringify({ step, view, started_at: new Date().toISOString(), name: "Sam" })); };
const now = () => C.keyOf(C.step()!);
const press = (what: "now" | "show" | "tell" | "skip", role: "Coder" | "Designer") => {
  const said: string[] = [];
  const after = B.pressCard(what, role, { deps: { say: (l: string) => void said.push(l) } as any, quiet: () => {} });
  return { after, said: said.join(" "), place: now() };
};

for (const place of ["build/both", "yours/ready", "yours/t4", "yours/gone"]) {
  const [coder, designer] = C.exampleCards(place);
  ok(coder.hear?.tour === false && designer.hear?.tour === true && coder.hear.key !== designer.hear.key, `${place}: Hear on the Coder's card, Tour on the Designer's, told apart`, [coder.hear, designer.hear]);
  at(place);
  let r = press("now", "Coder");
  ok(r.said === F.LINES.coderReport && r.place === place && r.after === "Report heard.", `${place}: Hear speaks the Coder's report, the walk stays`, r);
  at(place);
  r = press("tell", "Designer");
  const ready = place === "yours/ready";
  ok(r.place === place && r.said.startsWith(ready ? F.LINES.inWords : F.LINES.designerReport) && r.after === (ready ? "" : "Report heard."), `${place}: Tell me speaks, the walk stays${ready ? " and the Tour stays on the card" : ""}`, r);
  at(place);
  r = press("show", "Designer");
  if (place !== "yours/gone") ok(r.place === "yours/t1", `${place}: Tour starts the tour`, r);
  else ok(r.place === place && /underlined/.test(r.said), `${place}: Tour says the change and does not throw the walk back`, r);
  for (const role of ["Coder", "Designer"] as const) {
    at(place);
    r = press("skip", role);
    const goes = ready && role === "Designer";
    ok(r.after === "Skipped. It stays in the record." && r.place === (goes ? "start/pick" : place) && !r.said, `${place}: Skip on the ${role}'s ${goes ? "goes on to the picks" : "only puts its buttons away"}`, r);
  }
}
at("change/two");
ok(press("now", "Coder").after === null, "no button where the card has none");

// ---------- the words the page waits for, and a line for every place
const steps = C.stepWords(), stops = C.stops();
for (const s of steps) for (const [view, cues] of Object.entries(s.cues ?? {})) {
  const line = C.lineOf(s.id, view, "Sam")!;
  const missing = Object.entries(cues).filter(([, w]) => !line.toLowerCase().includes(w.toLowerCase()));
  ok(!missing.length, `${s.id}/${view}: every cue is in the spoken line`, missing);
  ok(C.cuesOf(`${s.id}/${view}`, line, 9000).length === Object.keys(cues).length, `${s.id}/${view}: every cue gets a time`);
}
// the lit words the page also looks for by itself (cc/welcome.html CUES and the skill's steps)
const page = readFileSync(resolve("command-center/cc/welcome.html"), "utf8");
for (const [, word] of page.matchAll(/words2\("\w+", \/([^/]+)\//g)) ok(steps.some((s) => Object.values(s.views ?? {}).some((l) => new RegExp(word).test(l))), `the page's pop-up words "${word}" are in a line`);
for (const s of steps) for (const view of ["", ...Object.keys(s.views ?? {})]) {
  const key = `${s.id}/${view}`;
  ok(stops.some((x) => x.has.includes(key) || x.has.includes(s.id)) || s.id === "start", `${key}: the guide bar knows this place`);
}
const all = steps.flatMap((s) => [s.say, ...Object.values(s.views ?? {}), ...Object.values(s.off ?? {})]).concat(Object.values(F.LINES).filter((l): l is string => typeof l === "string"));
ok(all.every((l) => !/\bAide\b/.test(sounded(l, "en"))), "the voice is given the word aid for Aide", all.filter((l) => /\bAide\b/.test(sounded(l, "en"))));

// ---------- Pause (the guide bar, or by voice): the voice is cut at once; Resume says the place's line again from its start
{
  at("see/esc");
  const said: string[] = [];
  let hushed = 0, speaking = false;
  const stop = F.watch((l) => { said.push(l); speaking = true; }, 10, { hush: () => { hushed++; speaking = false; }, speaking: () => speaking });
  const wait = () => new Promise((r) => setTimeout(r, 120));
  await wait();
  ok(said.length === 1 && speaking, "the place's line is being said", said);
  await F.heard("Pause.", { say: () => {} } as any);
  await wait();
  ok(C.halted() && hushed >= 1 && !speaking && said.length === 1, "Pause by voice cuts it and nothing more is said", { hushed, said });
  await F.heard("Resume.", { say: () => {} } as any);
  await wait();
  ok(!C.halted() && said.length === 2 && said[1] === said[0], "Resume says the same line again from its start", said);
  stop();
}

rmSync(T, { recursive: true, force: true });
console.log(bad ? `${bad} failed` : "All passed.");
process.exit(bad ? 1 : 0);
