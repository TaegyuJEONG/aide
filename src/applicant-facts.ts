// Basic applicant information: when filling in applications, the source of truth for facts is passed over whole, so Aide doesn't rely on memory search.
//   Source = applicant profile (~/.aide/projects/jobsearch/shared/profile.json: things the user answered or said directly) + resume (file). It is the same text the judging and application roles read (profile.ts).
//   Conversation records and the journal are not sources: a record saying something "was done" is something to verify.
import { createHash } from "node:crypto";
import * as prof from "./profile.js";

export const ATS_URL = /greenhouse\.io|lever\.co|ashbyhq\.com|myworkdayjobs\.com|workday|sapsf\.|successfactors|teamtailor\.com|smartrecruiters\.com|workable\.com|recruitee\.com|join\.com|personio\.|bamboohr\.com|jobvite\.com|icims\.com|taleo\.net|welcometothejungle\.com|linkedin\.com\/jobs|\/apply|\/application|\/careers?\//i;

export function facts(): { text: string; hash: string } {
  const body = [
    "[Applicant basics — the source of truth for application forms and application decisions. Use what's here without asking.]",
    "Priority: what the user just said > applicant profile (values the user answered or stated directly) > resume. Conversation history, the log, and records saying something was 'done' are not facts but things to verify (check again on screen). If two sources disagree, don't guess: say they differ and ask.",
    "For personal facts not listed here (licenses, certifications, health, family, etc.), don't guess an answer; ask the user. Record anything newly learned with aide remember(pack: JobSearch) and it will be organized into this profile.",
    "Resume language: follow the language the job posting is written in (not the work location). English posting → English resume, German posting → German resume.",
    "Dropdowns: type a short word to bring up suggestions, and pick only the one whose text matches exactly (e.g. United States → 'United States of America'. 'United States Minor Outlying Islands' is a different place).",
    `\n[Applicant profile and resume]\n${prof.memory() || "(Could not read the profile)"}`,
  ].join("\n");
  return { text: body, hash: createHash("sha1").update(body).digest("hex").slice(0, 12) };
}
