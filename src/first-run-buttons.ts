// The buttons on Aide's card during the first run: the answers to what Aide asks, and the ways back. One list for both places
// that draw the card: Aide.app (src/coworker.ts) and the preview (scripts/preview/run.mts). A press on "say:..." is the same
// as saying those words; typing or saying others works too.
import * as C from "./first-run-card.js";
import * as T from "./first-run-talk.js";
import * as FJ from "./first-job.js";
import * as G from "./first-job-things.js";
import * as K from "./first-job-agents.js";

export type Button = { id: string; label: string };
const RUNNING = new Set(["reading", "working", "making", "opening", "filling"]);
const AROUND = ["project/tree"], SETTINGS = ["project/", "project/sources", "project/mem", "project/own", "project/kit"];
const NEW_IDEAS = { inside: ["A flat finder", "A used car checker"], own: ["An app for my reading list", "A website for my studio"] };

/** Aide asks: the answers one can click on its card. A click is the same as saying these words; typing or saying others works too. */
export function answers(): string[] {
  const s = C.step(), key = s ? C.keyOf(s) : "", j = FJ.jobNow();
  if (key === "build/ask") return ["Underline them", "Color them"];
  if (s?.step !== "start" || !j) return [];
  if (j.kind === "apply" && ["things", "latest", "missing"].includes(j.phase)) return G.choices(j);
  if (j.phase === "program") return [...(j.programs ?? []).filter((p: any) => !p.passed).slice(0, 3).map((p: any) => String(p.name).replace(/ \(.*\)$/, "")), ...(j.flow ? ["Not yet"] : [])];
  if (j.phase === "material") return [...(j.ask?.check ? ["Yes, that's right"] : []), "Skip", "Skip the rest"];
  if (j.phase === "material-ready") return ["Choose a program", "Later"];
  if (j.phase === "ask") return j.ask?.id === "files" ? ["Yes, add them", "No"] : j.told ? [] : [...(j.form?.find((f) => f.id === j.ask?.id)?.options ?? []).slice(0, 4), "Skip this one"];
  if (j.phase === "signin") return ["I'm signed in", "Use my prepared answers", "Pick another program", "Not now"];
  if (j.phase === "ready") return ["I'll do it later", "Pick another program"];
  if (j.phase === "which") return [...(j.projects ?? []).slice(0, 3).map((p: any) => p.name), "None of these", ...(j.kind === "fix" && j.projects?.length ? ["Keep my chats closed"] : [])];
  if (j.kind === "fix" && j.phase === "suggest") return K.choices(j);
  if (j.kind === "fix" && j.phase === "words") return j.ideas?.length ? [j.ideas[0].ask] : [];
  if (j.kind === "fix" && j.phase === "next" && j.offer) return [j.offer.yes, "Not now"];
  if (j.kind === "fix" && j.phase === "next") return [...(j.ideas?.length ? [j.ideas[0].ask] : []), "That's all"];
  if (j.phase === "product") return (j.products ?? []).slice(0, 4).map((p: any) => typeof p === "string" ? p : p.name);
  return [];
}
const OVER = ["done", "failed", "stopped", "undone"];
/** The ways on of a job on the last page. The card is the only place for them: the page draws no box of its own. */
function ways(j: any): Button[] {
  const again = { id: "again", label: "Try something else" }, finish = { id: "finish", label: "Finish" }, out: Button[] = [];
  if (OVER.includes(j.phase)) return [again, finish];
  if (j.kind === "build" && ["made", "add"].includes(j.phase) && j.where !== "own") return [finish, again];
  if (j.kind === "build" && j.phase === "made") return [{ id: "enough", label: "That's all" }];
  // the card leaves out the "stop" above (the app has its own box for that): a step in a project can be stopped from here
  if (j.kind !== "apply" && ["working", "making", "reading"].includes(j.phase)) out.push({ id: "stopjob", label: "Stop" });
  if (j.kind === "fix" && j.phase === "which" && !j.projects?.length) out.push({ id: "somethingnew", label: "Something new" });
  if (j.kind === "fix" && j.phase === "words" && j.last?.text) out.push({ id: "carry", label: "Carry on with that" });
  const kept = (j.steps ?? []).filter((x: any) => x.state === "kept").pop(), asked = String(kept?.asked ?? "");
  if (j.phase === "next" && kept) out.push({ id: "undolast", label: `Undo: ${asked.length > 26 ? `${asked.slice(0, 26).replace(/\s+\S*$/, "")}\u2026` : asked}` });
  if (j.kind === "fix" && ["allow", "connect", "reading", "suggest", "next"].includes(j.phase)) out.push(again);
  return out;
}
/** What a press of these says, as the user's own words */
const SAID: Record<string, string> = { enough: "That's all.", somethingnew: "Something new.", carry: "Carry on with that.", undolast: "Undo." };
/** tour: the finished example card is up, with its Tour (the app has these on that card already) */
export function buttons(o: { tour?: boolean } = {}): Button[] {
  const out: { id: string; label: string }[] = [];
  if (o.tour) out.push({ id: "tour", label: "Tour" }, { id: "tell", label: "Tell me" }, { id: "skip", label: "Skip" });
  const here = C.step(); if (here && AROUND.includes(C.keyOf(here))) out.push({ id: "skipcc", label: "Back to my choices" });
  if (here && SETTINGS.includes(C.keyOf(here))) out.push({ id: "skipcc", label: "Skip this" });
  for (const a of answers()) out.push({ id: `say:${a}`, label: a });
  { const n = C.step()?.step === "start" ? FJ.jobNow() : null; if (n?.kind === "build" && n.phase === "words" && n.where) { for (const a of NEW_IDEAS[n.where]) out.push({ id: `idea:${a}`, label: a }); out.push({ id: "threestarts", label: "Back to the three starts" }); } }
  { const p = C.step()?.step === "start" ? FJ.jobNow()?.phase : ""; if (p === "allow") out.push({ id: "reach:files:yes", label: "Allow" }, { id: "reach:files:shut", label: "Skip this" }); if (p === "connect") out.push({ id: "reach:github:yes", label: "Sign in to GitHub" }, { id: "reach:github:shut", label: "Go on without it" }); }
  if (C.step()?.step === "start" && (FJ.jobNow()?.kind === "apply" && FJ.jobNow()?.phase === "which" || FJ.jobNow()?.phase === "program" && !FJ.jobNow()?.flow)) out.push({ id: "picks", label: "Back to the three starts" });
  { const f = FJ.jobNow(); if (f?.kind === "fix" && C.step()?.step === "start" && ["which", "words"].includes(f.phase)) out.push({ id: "picks", label: "Back to the three starts" }); }
  const j = FJ.jobNow();
  if (j && C.step()?.step === "start" && RUNNING.has(j.phase)) out.push({ id: "stop", label: "Stop" });
  if (j && C.step()?.step === "start") out.push(...ways(j));
  if (j && C.step()?.step === "start" && j.kind !== "apply" && j.phase === "look") out.push({ id: "keep", label: "Keep it" }, { id: "undo", label: "Undo it" });
  if (j && C.step()?.step === "start" && j.kind === "apply" && j.phase === "check") out.push({ id: "keep", label: "Keep it" }, { id: "shorter", label: "Make it shorter" });
  if (j && C.step()?.step === "start" && j.phase === "where") out.push(...(j.choices ?? []));
  return out;
}
/** A press on one of them. null: this id is not one of these; false: its button is not there any more. hear: the words as the
 *  user's own; quiet: what Aide was still saying is over. */
export function press(id: string, o: { deps: T.Deps; hear: (text: string) => void; quiet: () => void; tour?: boolean }): boolean | null {
  const act = (a: Record<string, unknown>) => FJ.doAct(a, T.jobDeps(o.deps)), lost = (e: any) => console.log(`(card button: ${e?.message ?? e})`);
  const there = () => buttons({ tour: o.tour }).some((b) => b.id === id);
  if (id.startsWith("idea:") || id === "threestarts") {
    if (!there()) return false;
    if (id.startsWith("idea:")) { o.hear(id.slice(5) + "."); return true; }
    o.quiet(); void act({ do: "again" }).catch(lost);
    return true;
  }
  if (id.startsWith("say:")) { const a = id.slice(4); if (!answers().includes(a)) return false; o.hear(/[.?!]$/.test(a) ? a : `${a}.`); return true; }
  if (id.startsWith("reach:")) {
    if (!there()) return false;
    const [, what, text] = id.split(":"); o.quiet();
    void act({ do: "reach", id: what, text }).catch(lost); return true;
  }
  if (id in SAID) { if (!there()) return false; o.hear(SAID[id]); return true; }
  if (id === "again" || id === "finish") { if (!there()) return false; o.quiet(); void act({ do: id }).catch(lost); return true; }
  if (id === "stopjob") { if (!there()) return false; o.quiet(); void act({ do: "stop" }).catch(lost); return true; }
  if (id === "picks") { if (!there()) return false; o.quiet(); void act({ do: "again" }).catch(lost); return true; }
  if (id === "skipcc") { const s = C.step(); if (!s || s.step !== "project") return false; o.quiet(); return C.move(C.keyOf(s), AROUND.includes(C.keyOf(s)) ? "start/pick" : "apply/"); }
  if (id === "stop") { o.quiet(); T.cancel(); return true; }
  if (["keep", "undo", "shorter"].includes(id)) {
    if (!there()) return false;
    void act({ do: id, id: FJ.jobNow()?.check }).catch(lost); return true;
  }
  const j = FJ.jobNow();
  if (j?.phase === "where" && j.choices?.some((c) => c.id === id)) { void act({ do: "answer", id: "where", text: id }).catch(lost); return true; }
  return null;
}

/** A press on an example card's own button: Hear or Skip on the Coder's, Tour, Tell me or Skip on the Designer's. What the card
 *  says afterwards; "" when it keeps its buttons; null when it has none now. Once everything is
 *  fixed there is nothing left to light: Tour then only says the change. */
export function pressCard(what: "now" | "show" | "tell" | "skip", role: "Coder" | "Designer", o: { deps: T.Deps; quiet: () => void }): string | null {
  const s = C.step(), key = s ? C.keyOf(s) : "";
  if (!s || !C.exampleCards(key).some((c) => c.role === role && c.hear)) return null;
  const fixed = key === "yours/gone", done = what === "skip" ? "Skipped. It stays in the record." : "Report heard.";
  if (what === "skip") { if (key === "yours/ready" && role === "Designer") C.move(key, "start/pick"); return done; }
  o.quiet();
  if (what === "now") o.deps.say(T.LINES.coderReport);
  // "Tell me" while Aide asks for the Tour: the change in words, and the Tour stays on the card
  else if (what === "tell") { if (T.tellMe(o.deps)) return ""; o.deps.say(T.LINES.designerReport); }
  // the tour, also again from the Fix all step: each changed part is lit and told, Fix all last
  else if (!fixed) { T.untell("yours/t1", "yours/t2", "yours/t4"); C.move(key, "yours/t1"); o.deps.raise?.(); }
  else o.deps.say(C.line({ ...s, view: "t2", say: undefined }) ?? "");
  return done;
}
