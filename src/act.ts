// Chips in the Aide box: what Aide actually did (actions), memory it actually read, and climbs up the ladder (model, computer use).
// Chips are sent only from where the work actually runs: there are no chips made up from a summary for display (it has to be debuggable).
// Sending again with the same key changes the same chip (running → done or failed). Speech (voice, text) carries only the thinking, and does not repeat what the chips say.
import { emit } from "./events.js";

export type ActState = "run" | "done" | "fail";
const en = () => (process.env.VS_LOCALE ?? "ko").startsWith("en");
/** On-screen text: whichever one of Korean and English is the current language */
export const tr = (ko: string, eng: string) => (en() ? eng : ko);

let seq = 0;
/** One action chip. The returned function changes the same chip to done or failed. */
/** o.turn: the time of the utterance this chip belongs to (so that work finishing late does not get mixed into the next utterance) */
export function act(text: string, o: { icon?: string; details?: string[]; key?: string; state?: ActState; turn?: number } = {}) {
  const key = o.key ?? `a${Date.now()}-${seq++}`;
  const send = (t: string, state: ActState, details?: string[]) =>
    emit({ type: "action", id: key, text: t, icon: o.icon ?? "sf:bolt.fill", state, details: (details ?? o.details ?? []).filter(Boolean).map(String), turn: o.turn } as any);
  send(text, o.state ?? "run");
  return {
    key,
    done: (t = text, details?: string[]) => send(t, "done", details),
    fail: (t = text, details?: string[]) => send(t, "fail", details),
    update: (t: string, details?: string[]) => send(t, "run", details),
  };
}

/** Chip for memory actually read (file, item count, part used) */
export function readMemory(title: string, details: string[] = [], link?: string) {
  emit({ type: "memory", title, text: title, details: details.filter(Boolean), link } as any);
}

/** Climbing the ladder: show changes in model and computer use with the badge at the top of the box and with chips */
export function ladder(o: { model: string; computerUse: boolean; why: string }) {
  emit({ type: "ladder", model: o.model, cu: o.computerUse, text: o.why } as any);
}
