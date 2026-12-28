// A shortcut applies only when the whole utterance is that command (D55, 2026-12-08): in a long consultation utterance, "music …", "lo-fi", and "turn on" were only mentioned,
// yet the music shortcut took it and the utterance never reached the main agent. This is decided by the form of the utterance, not by its length or character count: after removing
// leading filler words and trailing punctuation, what remains must be the command in its entirety (patterns are ^…$). If it doesn't match, the main agent takes it.

// Filler words and calls that come before a command. They are removed only when followed by a space or comma. The "이제" (now) in "이제 부터" (from now on) is part of the recording command, so it is kept.
const LEAD = /^(?:(?:음+|어+|아+|자|그럼|그러면|이제(?!\s*부터)|야|에이드(?:야)?|우리|좀|응|네|그래|좋아|오케이)[\s,.!~…]+)+/;

/** The utterance with leading filler words and trailing punctuation removed */
export const core = (text: string) => text.trim().replace(/[\s.,!?~…。？！]+$/, "").replace(LEAD, "");
