// The example application's facts and its "AI signals" logic (no screen code here, so a test can run it in Node).
// Everything the example says comes from the example profile (GET /api/fundraising/state, made up: Lena, Kilnbook).
// Fixes only CUT or REWORD. They never add a number, a name or a claim (checked by newFacts()).
(function (root) {
  // the profile as the seed writes it (cc/fundraising.py EXAMPLE_PROFILE); used only when the API is not there
  const FIXTURE = {
    profile: [
      { id: "company", label: "Company", value: "Kilnbook: booking for pottery studios" },
      { id: "url", label: "Web address", value: "kilnbook.example" },
      { id: "country", label: "Country", value: "Portugal" },
      { id: "founder", label: "Founder", value: "Lena Ortiz, ran a pottery studio for 4 years" },
      { id: "problem", label: "Problem", value: "Lena lost 5 hours every Sunday matching bookings to kiln firings" },
      { id: "research", label: "Research", value: "22 of the 30 studio owners she called did the same by hand" },
      { id: "product", label: "Product", value: "Classes, open studio time, memberships and kiln firings in one calendar" },
      { id: "progress", label: "Progress", value: "Live since June 2026" },
      { id: "traction", label: "Traction", value: "46 paying studios, $3,630 a month" },
      { id: "competitors", label: "Competitors", value: "Booking tools for gyms and salons. None of them track kilns." },
      { id: "deck", label: "Pitch deck", value: "kilnbook-deck.pdf" },
      { id: "video", label: "Video", value: "Empty: only Lena can record it", empty: true },
    ],
    answers: [
      { q: "Company name", a: "Kilnbook" },
      { q: "What does your company do, in 50 characters?", a: "Booking and kiln scheduling for pottery studios" },
    ],
  };
  // words a fix may use that the text did not have (a reword needs a verb); never a number, a name or a claim
  const REWORD_WORDS = ["want", "to", "help", "covers"];

  const lc = (s) => (s ? s[0].toLowerCase() + s.slice(1) : s);
  const tokens = (s) => (String(s).toLowerCase().match(/[a-z0-9$][a-z0-9$,.']*[a-z0-9$]|[a-z0-9$]/g) || []).map((t) => t.replace(/[,.]+$/, ""));

  // state: what GET /api/fundraising/state returned (or nothing). Rows by id, with the fixture where a row is missing.
  function facts(state) {
    const rows = {};
    for (const r of (FIXTURE.profile)) rows[r.id] = r.value;
    let live = 0;
    for (const r of (state && Array.isArray(state.profile) ? state.profile : [])) if (r && r.id && typeof r.value === "string") { rows[r.id] = r.value; live++; }
    const ans = (state && Array.isArray(state.answers) && state.answers.length ? state.answers : FIXTURE.answers);
    const says = (re) => (ans.find((x) => re.test(x.q || "")) || FIXTURE.answers.find((x) => re.test(x.q)) || {}).a || "";
    const name = (rows.company.split(":")[0] || "").trim();
    const first = (rows.founder.split(/[ ,]/)[0] || "").trim();
    const traction = rows.traction.split(/,\s+/);
    return {
      live, rows, name, first,
      desc: says(/what does your company do/i),
      users: traction[0] || "", revenue: traction.slice(1).join(", "),
      text: Object.values(rows).join(" \n ") + " \n " + ans.map((x) => x.a).join(" \n "),   // everything the profile shows
    };
  }

  // the memory a box is filled from: [{label, value, used}], used = the part of the fact that goes into the box
  const LABELS = {}; for (const r of FIXTURE.profile) LABELS[r.id] = r.label;
  const from = (F, id, used) => ({ label: LABELS[id], value: F.rows[id], used: used || "" });
  // what a form asks for, counted from its own questions (t: drop = a list, radio = yes or no, file; everything else is a text box)
  function countAsks(qs) {
    const n = (t) => qs.filter((q) => q.t === t).length, dropdown = n("drop"), yesno = n("radio"), file = n("file");
    return { total: qs.length, text: qs.length - dropdown - yesno - file, dropdown, yesno, file };
  }

  // an answer is a list of parts: a string, or a signal {id, bad, good, kind, why, pb?, pg?}
  function makeAnswer(F) {
    return [
      `${F.name} makes ${lc(F.rows.company.split(":").slice(1).join(":").trim())}`,
      { id: "dash", bad: " \u2014 ", good: ": ", pb: "studios \u2014 classes", pg: "studios: classes", kind: "Long dash", why: "A well-known sign of AI text." },
      `${lc(F.rows.product)}. `,
      { id: "stock", bad: "It seamlessly streamlines every part of a studio's week.", good: "It covers every part of a studio's week.", kind: "Stock AI words", why: "\u201cSeamlessly streamlines\u201d says nothing." },
      { id: "sum", bad: ` In short, ${F.name} gives studios their time back.`, good: "", kind: "Summary last line", why: "It repeats the answer." },
    ];
  }
  // the Idea answer: the problem and the research from the profile, with two signals of its own
  function ideaAnswer(F) {
    F = F || facts(null);
    return [
      { id: "pass", bad: "We are passionate about this problem. ", good: "", kind: "Stock AI words", why: "\u201cPassionate\u201d says nothing about you." },
      F.rows.problem,
      { id: "opp", bad: ", a big opportunity in a fragmented market", good: "", kind: "Empty claim", why: "A studio owner cannot check it." },
      `. ${F.rows.research}.`,
    ];
  }
  const sigsOf = (segs) => segs.filter((s) => typeof s !== "string");
  // st: {id: 0 marked | 1 fixed | 2 ignored}
  function textOf(segs, st, how) {
    return segs.map((s) => (typeof s === "string" ? s : (st[s.id] || 0) === 1 ? s.good : s.bad)).join("");
  }
  const left = (segs, st) => sigsOf(segs).filter((s) => !st[s.id]).length;
  function fixAll(segs, st) { const n = { ...st }; for (const s of sigsOf(segs)) if (!n[s.id]) n[s.id] = 1; return n; }

  // what a text has that the first one had not: numbers, and words other than the ones a reword may use. Empty = no new facts.
  function newFacts(before, after) {
    const had = new Set(tokens(before).concat(REWORD_WORDS));
    return tokens(after).filter((t) => !had.has(t));
  }

  const api = { FIXTURE, REWORD_WORDS, facts, from, countAsks, makeAnswer, ideaAnswer, sigsOf, textOf, left, fixAll, newFacts, tokens };
  root.DemoSignals = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
