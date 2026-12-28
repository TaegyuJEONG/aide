// Stop words (D100, 2026-12-12). A bare "stop" stops only what Aide is doing in front of the user (its speech, a skill, a
// tour, the main's turn). Background roles (coders and the rest) keep working: they stop only when the user names them
// ("stop the coders", "stop everything", "다 멈춰") or says yes to "Also stop the N background coders?". On 12/12 a plain
// "stop" said because a skill fired on a common word also killed two coders mid-build, and they could not be resumed.
// Both patterns are the whole sentence (D55): "stop" inside a longer sentence is not a stop.

const END = String.raw`[\s.!?~요]*`;

/** "stop", "cancel", "그만" (stop), "멈춰" (halt) alone: Aide's front work only */
export const STOP_WORDS = new RegExp(`^(?:멈춰|멈춰\\s*줘|그만|그만해|그만해\\s*줘|스톱|중지|취소|stop|stop\\s+it|stop\\s+talking|cancel)${END}$`, "i");

/** names the background roles too: "stop the coders", "stop everything", "다 멈춰" (stop everything), "코더도 멈춰" (stop the coders too) */
export const STOP_ROLES = new RegExp(
  `^(?:` +
    String.raw`(?:please\s+)?(?:stop|cancel|kill)\s+(?:all\s+(?:the\s+)?|the\s+|every\s+)?(?:background\s+)?(?:coders?|roles?|helpers?|agents?|workers?|tasks?|jobs?)(?:\s+too)?` +
    String.raw`|(?:please\s+)?(?:stop|cancel)\s+(?:everything|it\s+all|all(?:\s+of\s+it)?)` +
    String.raw`|(?:다|전부|모두|싹\s*다)\s*(?:멈춰|멈춰\s*줘|그만|그만해|중지|취소)` +
    String.raw`|(?:코더|역할|에이전트|일하는\s*(?:거|것|역할))(?:들)?\s*(?:도|까지|다|전부|모두)?\s*(?:다\s*)?(?:멈춰|멈춰\s*줘|그만|그만해|중지|취소)` +
  `)${END}$`,
  "i",
);

export type StopKind = "front" | "roles" | null;
/** what a sentence asks to stop: "roles" (everything, background roles too), "front" (Aide only) or null (not a stop) */
export const stopKind = (text: string): StopKind => {
  const t = String(text ?? "").trim();
  return STOP_ROLES.test(t) ? "roles" : STOP_WORDS.test(t) ? "front" : null;
};
