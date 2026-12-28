// What is taken from a LinkedIn profile page, and the window it is read in (src/first-job-linkedin.ts). A made-up profile in
// English, Korean and French interface labels, as the accessibility tree gives it: one piece of text per line, with the
// site's menu, buttons, other people and adverts around it. No LinkedIn, no browser, no key press: all stand-ins.
//   npx tsx scripts/test-first-job-linkedin.mts
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let failed = 0, total = 0;
const ok = (name: string, cond: unknown, more: unknown = "") => { total++; console.log(`${cond ? "✓" : "✗"} ${name}${!cond && more !== "" ? ` (${JSON.stringify(more)?.slice(0, 900)})` : ""}`); if (!cond) failed++; };
const root = mkdtempSync(join(tmpdir(), "li-"));
Object.assign(process.env, { HOME: root, AIDE_HOME: join(root, ".aide") });
delete process.env.AIDE_LINKEDIN_URL;
await import("../src/first-job.ts"); // first, as Aide loads them
const LI = await import("../src/first-job-linkedin.ts");

const WORDS = {
  English: { nav: ["Home", "My Network", "Messaging"], degree: "· 1st", contact: "Contact info", buttons: ["Open to", "Add profile section", "More"], about: "About", more: "…see more", experience: "Experience", all: "Show all 3 experiences", education: "Education", skills: "Skills", others: "People also viewed", ad: "Promoted", foot: "Accessibility" },
  Korean: { nav: ["홈", "1촌", "메시지"], degree: "· 1촌", contact: "연락처 정보", buttons: ["구직", "프로필 섹션 추가", "더보기"], about: "소개", more: "…더보기", experience: "경력", all: "모두 보기 3개", education: "학력", skills: "보유 기술", others: "다른 사람들이 본 프로필", ad: "광고", foot: "접근성" },
  French: { nav: ["Accueil", "Réseau", "Messagerie"], degree: "· 1er", contact: "Coordonnées", buttons: ["Ouvert à", "Ajouter une section au profil", "Plus"], about: "Infos", more: "…voir plus", experience: "Expérience", all: "Afficher tout (3)", education: "Formation", skills: "Compétences", others: "Autres profils consultés", ad: "Sponsorisé", foot: "Accessibilité" },
};
const page = (w: (typeof WORDS)["English"]) => [...w.nav, "Sam Sample", "He/Him", w.degree, "Building Soup Shelf. Cook before that", "Porto, Portugal", w.contact, ...w.buttons,
  w.about, "I make a recipe box for home cooks.", "18 people use it every week.", w.more,
  w.experience, "Founder", "Soup Shelf", "2026 to now", "Cook", "Small cafe", "2022 to 2025", w.all,
  w.education, "Cooking School of Porto", "2019 to 2021", w.skills, "Knife work", w.others, "Alex Other", "Head of Sales at Bike Barn", w.ad, "Buy our course", w.foot, w.about].join("\n");

for (const [lang, w] of Object.entries(WORDS)) {
  const p = LI.profileOf(page(w), "(2) Sam Sample | LinkedIn");
  ok(`${lang}: name and headline, exactly`, p.name === "Sam Sample" && p.headline === "Building Soup Shelf. Cook before that", [p.name, p.headline]);
  ok(`${lang}: about`, p.about === "I make a recipe box for home cooks.\n18 people use it every week.", p.about);
  ok(`${lang}: experience`, p.experience === "Founder\nSoup Shelf\n2026 to now\nCook\nSmall cafe\n2022 to 2025", p.experience);
  ok(`${lang}: education`, p.education === "Cooking School of Porto\n2019 to 2021", p.education);
  ok(`${lang}: no menu, button, other person or advert goes on`, !/Alex Other|Bike Barn|Buy our course|Knife work/.test(p.text) && ![...w.nav, ...w.buttons, w.all, w.others, w.skills].some((x) => p.text.split("\n").includes(x)), p.text);
}
ok("a toolbar word is never taken for the headline", LI.profileOf("Back\nForward\nReload", "Sam Sample | LinkedIn").headline === "");

// ---------------------------------------------------------------- the window: opened, read, closed again
const CHROME = "com.google.Chrome";
function screen(pages: { url: string; text?: string; title?: string }[], front = CHROME) {
  const done = { opened: 0, keys: [] as string[] };
  let at = -1, now = { bundle: front, pid: 7, url: "http://127.0.0.1:8800/welcome", title: "Welcome", text: "" };
  Object.assign(LI.hands, { every: 5, wake: async () => {}, open: async () => (done.opened++, at = 0, true),
    desktop: async (c: any) => {
      if (c.op === "key") { done.keys.push(c.keys); at = -1; return { ok: true }; }
      if (at < 0) return now;
      // a page that is read for its words moves on once it has been read twice
      const p = pages[Math.min(at, pages.length - 1)]; if (c.text) at += 0.5;
      const q = pages[Math.min(Math.floor(at), pages.length - 1)] ?? p;
      return { bundle: CHROME, pid: 7, url: q.url, title: q.title ?? "Sam Sample | LinkedIn", text: q.text ?? "" };
    } });
  return done;
}
let asked = 0;
const ways = { on: () => true, signIn: () => void asked++ };
const full = page(WORDS.English).repeat(1) + "\n" + "x".repeat(200);
const ME = { url: "https://www.linkedin.com/in/sam-sample/", text: full };
let done = screen([ME]);
let r = await LI.theirs(ways);
ok("read in a new window, and the window is closed: they are back where they were", r.ok && r.url === "https://www.linkedin.com/in/sam-sample" && r.headline.startsWith("Building Soup Shelf") && done.opened === 1 && done.keys.join() === "cmd+w", [r, done]);
done = screen([{ url: "https://www.linkedin.com/authwall" }, { url: "https://www.linkedin.com/authwall" }, ME]);
r = await LI.theirs(ways);
ok("not signed in: asked once, read after the sign-in, closed", r.ok && asked === 1 && done.keys.join() === "cmd+w", [r, asked, done]);
done = screen([{ url: "https://www.linkedin.com/in/sam-sample/", text: "short" }]);
let stop = Date.now() + 100;
r = await LI.theirs({ on: () => Date.now() < stop, signIn: () => {} });
ok("skipped or unreadable: the window is closed all the same", !r.ok && done.keys.join() === "cmd+w", [r, done]);
done = screen([ME], "com.apple.Safari");
r = await LI.theirs(ways);
ok("another browser in front: nothing is opened in theirs", !r.ok && done.opened === 0 && !done.keys.length, done);

rmSync(root, { recursive: true, force: true });
console.log(failed ? `${failed} of ${total} FAILED` : `all ${total} passed`);
process.exit(failed ? 1 : 0);
