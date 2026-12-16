// What may be spoken (2026-12-04; rule: paths are not spoken, speech is the summary, details are on screen).
// Paths, commands, links and ids are taken out of the words before they are spoken and shown, and go to a chip in the box
// instead, where they can be opened. Code does it, so a role that forgets the rule still sounds right.
export type Spoken = { say: string; refs: string[] };

const URL_RE = /\bhttps?:\/\/[^\s<>\]"'”’]+/g;
// a path: ~/x/y, /Users/..., ./x, or two+ segments with a slash. No Hangul in it: a particle right after a path ("…jsonl에")
// stays in the sentence
const PATH_RE = /(?:~|\.{1,2})?\/?[\w.@+-]+(?:\/[\w.@+-]+)+\/?/g;
const FILE_RE = /\b[\w.-]+\.(?:ts|tsx|mts|js|mjs|cjs|py|json|jsonl|md|swift|sh|zsh|html|css|yml|yaml|toml|plist|log|txt|csv|png|pdf)\b/g;
const ID_RE = /\b(?=[0-9a-f-]*\d)(?=[0-9a-f-]*[a-f])[0-9a-f]{8,}(?:-[0-9a-f]{4,}){0,4}\b/gi;

const GONE = "\u0000"; // where an id was taken out
const isDate = (s: string) => /^\d{1,4}\/\d{1,2}(\/\d{1,4})?$/.test(s); // 12/04 is a date, not a path
const base = (p: string) => p.replace(/\/+$/, "").split("/").pop() ?? p;

export function spoken(text: string): Spoken {
  const refs: string[] = [];
  const keep = (r: string) => { if (!refs.includes(r)) refs.push(r); };
  let t = String(text ?? "");
  // `inline code`: a command or a path in backticks is never said
  t = t.replace(/`([^`\n]+)`/g, (_, c: string) => { if (!looksLikeCode(c)) return c; keep(c.trim()); return /^\s*[\w.-]+\.\w{1,5}\s*$/.test(c) ? c.trim().replace(/\.\w+$/, "") : ko(t) ? "명령" : "the command"; });
  // a markdown link says its words, not its address ("[Levels.fyi](https://…/Salary)" → "Levels.fyi")
  t = t.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s]+?)\)(?=[\s,.;:!?)\]]|$)/g, (_m, words: string, u: string) => { keep(u); return words; });
  t = t.replace(URL_RE, (m) => {
    // a url may hold parentheses (Wikipedia, Payscale): keep the balanced ones, give a closing one back to the sentence
    let u = m.replace(/[.,;:]+$/, ""), tail = m.slice(u.length);
    while (u.endsWith(")") && (u.match(/\(/g)?.length ?? 0) < (u.match(/\)/g)?.length ?? 0)) { tail = ")" + tail; u = u.slice(0, -1); }
    keep(u); return (ko(t) ? "링크" : "the link") + GONE + tail;
  });
  t = t.replace(PATH_RE, (m) => { const tail = m.match(/\.+$/)?.[0] ?? "", p = m.slice(0, m.length - tail.length); if (isDate(p) || !/[A-Za-z가-힣]/.test(p)) return m; keep(p); return base(p).replace(FILE_RE, (f) => f.replace(/\.\w+$/, "")) + tail; }); // a sentence's period after a path is not the path's
  t = t.replace(FILE_RE, (f) => { if (/^[A-Z][A-Za-z]*\.js$/.test(f)) return f; keep(f); return f.replace(/\.\w+$/, ""); }); // Node.js is a name
  t = t.replace(ID_RE, (id) => { keep(id); return GONE; });
  // what the removals leave behind: a particle where an id was ("세션 을" → "세션을"; only there, "이 공고" stays), empty
  // brackets, a dangling "·" or ":", doubled spaces
  t = t.replace(new RegExp(` ?${GONE} *(?=(을|를|이|가|은|는|에|에서|으로|로|의|와|과)(?=[\\s.,?!]|$))`, "g"), "").split(GONE).join("");
  t = t.replace(/\(\s*[,·:]?\s*\)|\[\s*\]|「\s*」|“\s*”|"\s*"/g, "").replace(/\s+([,.?!])(?=\s|$)/g, "$1").replace(/[ \t]{2,}/g, " ").replace(/\s*[:·]\s*([.?!]|$)/g, "$1").trim();
  return { say: t, refs };
}

const ko = (t: string) => /[가-힣]/.test(t);

function looksLikeCode(c: string): boolean {
  return /[/\\=|&;$<>]|^\s*(git|npm|npx|node|python3?|cd|ls|cat|curl|claude|launchctl|swift|tsx|open|rm|mv|cp)\b|\.\w{1,5}\b/.test(c);
}
