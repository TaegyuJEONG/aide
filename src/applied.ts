// "Already applied" as the posting page itself says it (a posting can show "Application submitted ... ago" when the user
// applied there by hand and Command Center did not know).
// Only phrases that speak of THIS posting: LinkedIn's search list marks other postings "Applied", so that word alone is not one.
const PHRASES: RegExp[] = [
  /Application submitted(?:\s+\d+\s+\w+\s+ago)?/i,           // LinkedIn, the posting's own "Application status"
  /You(?:'ve| have) already applied(?: to this job| for this (?:job|position|role))?/i, // Greenhouse, Lever, Workday, Indeed
  /You applied (?:on|\d+\s+\w+\s+ago)[^.\n]{0,30}/i,         // Indeed, Wellfound
  /Vous avez (?:déjà )?postulé[^.\n]{0,30}/i,                 // Welcome to the Jungle
  /Candidature (?:envoyée|déjà envoyée)/i,
  /이미 지원(?:한|하신|했)[^.\n]{0,20}|지원 완료/,
];

/** The phrase that says this posting was applied to, or null. */
export function appliedOn(text: string): string | null {
  for (const re of PHRASES) { const m = re.exec(text); if (m) return m[0].replace(/\s+/g, " ").trim().slice(0, 80); }
  return null;
}

// "No longer accepting applications" as the posting page itself says it (Apply can be pressed on a posting
// that is already closed). Only the posting's own words: the card goes to Dropped, tagged so.
const CLOSED: RegExp[] = [
  /No longer accepting applications/i,                                   // LinkedIn
  /This (?:job|position|role|posting|opening) (?:is|has been) (?:no longer (?:available|open|active|accepting applications)|closed)/i, // Greenhouse, Lever, Workday
  /(?:The )?job (?:you are looking for|posting) (?:is no longer|has expired)[^.\n]{0,30}/i,
  /(?:Cette offre|L'offre) (?:n'est plus (?:disponible|active)|est (?:expirée|pourvue))/i,
  /더 이상 (?:지원|접수)(?:을|를)? 받지 않[^.\n]{0,10}|채용이 마감되었[^.\n]{0,10}|마감된 공고(?:입니다|예요)/,
];

/** The phrase that says this posting takes no more applications, or null. */
export function closedOn(text: string): string | null {
  for (const re of CLOSED) { const m = re.exec(text); if (m) return m[0].replace(/\s+/g, " ").trim().slice(0, 80); }
  return null;
}
