// What of a cut speech is said later (rule: words the user cut off are not said again until asked). Until then a role's words cut off by the user's talking were held and said again from the
// cut sentence, every time. Default now: what the user cut is not said again. Words behind it by another speaker never started,
// so they are still said later. The setting repeatCut = 1 brings the old way back.
export type Cut = { text: string; by: string };

/** queued: the sentences put to the voice, by: who each is from (undefined: Aide's own reply, never said again: the new
 *  words replace it), started: how many have started sounding. Returns what to hold, one entry per speaker run. */
export function cutBack(queued: string[], by: (string | undefined)[], started: number, repeat: boolean): Cut[] {
  let from = repeat ? Math.max(0, started - 1) : started; // repeat: the sentence being said starts over
  // started === 0: nothing was heard yet, so nothing counts as cut by the user
  if (!repeat && started > 0) while (from < queued.length && by[from] === by[started - 1]) from++; // the rest of the cut speech
  const back: Cut[] = [];
  for (let i = from; i < queued.length; i++) {
    const who = by[i];
    if (!who) continue;
    const last = back[back.length - 1];
    if (last && last.by === who) last.text += " " + queued[i]; else back.push({ text: queued[i], by: who });
  }
  return back;
}
