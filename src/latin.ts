// Names and words in other scripts, written with Latin letters: for the English voice and the English name step. By code, no
// model. Hangul (Revised Romanization), Japanese kana, Cyrillic and accented Latin are covered; Chinese characters and
// scripts not listed here have no reading without a dictionary, so they are left out of what is spoken.

const L = ["g", "kk", "n", "d", "tt", "r", "m", "b", "pp", "s", "ss", "", "j", "jj", "ch", "k", "t", "p", "h"];
const V = ["a", "ae", "ya", "yae", "eo", "e", "yeo", "ye", "o", "wa", "wae", "oe", "yo", "u", "wo", "we", "wi", "yu", "eu", "ui", "i"];
const T = ["", "k", "k", "k", "n", "n", "n", "t", "l", "k", "m", "l", "l", "l", "p", "l", "m", "p", "p", "t", "t", "ng", "t", "t", "k", "t", "p", "t"];
const hangul = (ch: string) => {
  const n = ch.charCodeAt(0) - 0xac00;
  return L[Math.floor(n / 588)] + V[Math.floor(n / 28) % 21] + T[n % 28];
};

const pairs = (kana: string, latin: string) => Object.fromEntries([...kana].map((k, i) => [k, latin.split(" ")[i]]));
const KANA: Record<string, string> = {
  ...pairs("あいうえおかきくけこさしすせそたちつてとなにぬねのはひふへほまみむめもやゆよらりるれろわをん", "a i u e o ka ki ku ke ko sa shi su se so ta chi tsu te to na ni nu ne no ha hi fu he ho ma mi mu me mo ya yu yo ra ri ru re ro wa o n"),
  ...pairs("がぎぐげござじずぜぞだぢづでどばびぶべぼぱぴぷぺぽ", "ga gi gu ge go za ji zu ze zo da ji zu de do ba bi bu be bo pa pi pu pe po"),
};
const CYRILLIC: Record<string, string> = pairs("абвгдеёжзийклмнопрстуфхцчшщыэюяіїєґ", "a b v g d e yo zh z i y k l m n o p r s t u f kh ts ch sh shch y e yu ya i yi ye g");

/** Other letters than Latin ones are in it */
export const foreign = (t: string) => /(?!\p{Script=Latin})\p{L}/u.test(t);
const cap = (t: string) => (t ? t[0].toUpperCase() + t.slice(1) : t);

function word(w: string): string {
  let out = "";
  for (const ch of w) {
    const low = ch.toLowerCase(), kana = ch >= "ァ" && ch <= "ヶ" ? String.fromCharCode(ch.charCodeAt(0) - 0x60) : ch;
    if (/[가-힣]/.test(ch)) out += hangul(ch);
    else if (KANA[kana]) out += KANA[kana];
    else if ("ゃゅょ".includes(kana)) out = out.replace(/i$/, "") + { "ゃ": "ya", "ゅ": "yu", "ょ": "yo" }[kana]!;
    else if (kana === "っ" || kana === "ー") continue;
    else if (CYRILLIC[low] !== undefined) out += ch === low ? CYRILLIC[low] : cap(CYRILLIC[low]);
    else if (low === "ь" || low === "ъ") continue;
    else if (/\p{L}/u.test(ch) && !/\p{Script=Latin}/u.test(ch)) continue; // no reading for it here
    else out += ch;
  }
  return out;
}

/** The text with other scripts written in Latin letters and the accents taken off; what has no reading is dropped. */
export function latin(text: string): string {
  const t = text.normalize("NFC");
  if (!/[^\x00-\x7F]/.test(t)) return t;
  const out = t.replace(/[\p{L}\p{M}]+/gu, (w) => {
    const r = word(w);
    return foreign(w) ? cap(r) : r;
  }).normalize("NFD").replace(/\p{M}/gu, "").normalize("NFC");
  return out.replace(/\(\s*\)|""|''|“\s*”/g, "").replace(/\s+([.,!?;:])/g, "$1").replace(/\s{2,}/g, " ").trim();
}

/** The name in Latin letters, or null when some of it has no reading here. */
export function latinName(name: string): string | null {
  const all = [...name.normalize("NFC")].every((c) => !/\p{L}/u.test(c) || /\p{Script=Latin}/u.test(c) || /[가-힣ぁ-ヶЀ-ӿ]/.test(c));
  const out = all ? latin(name) : "";
  return out ? cap(out) : null;
}
