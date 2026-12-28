// One released recording gets two transcription results: Claude Code's text (about 0.2 seconds after release) and the helper's macOS file transcription (1 second to several seconds).
// If there is Claude Code text, it is passed on right away without waiting for macOS. The macOS text is the backup for when Claude Code cannot give text.
// Only one kind is waited for: text whose rewrite result differs depending on the macOS text (replacements.ts hintMatters).
import { hintMatters } from "./replacements.js";

export type HeardEv = { audio: string; text?: string; error?: string; early?: boolean };

/** take: the path that passes on the transcribed text (once per recording). late: the macOS result for an already passed-on recording, arriving afterwards. */
export function heardFirst(take: (ev: HeardEv) => void, late: (ev: HeardEv) => void) {
  const waiting = new Set<string>(); // recordings waiting for the Claude Code answer
  const sent = new Set<string>();    // Recording handed over before the macOS result
  return {
    /** Released. said: the text Claude Code transcribed (null if it can't give one) */
    up(audio: string, said: Promise<string | null>) {
      waiting.add(audio);
      void said.then((t) => {
        if (!waiting.delete(audio) || !t || hintMatters(t)) return;
        sent.add(audio);
        take({ audio, early: true });
      });
    },
    /** The helper's macOS result arrived */
    mac(ev: HeardEv) {
      if (sent.delete(ev.audio)) return late(ev);
      waiting.delete(ev.audio);
      take(ev);
    },
  };
}
