// 지원자 기본 정보: 지원서를 채울 때 Aide가 기억 검색에 기대지 않도록, 사실의 원천(source of truth)을 통째로 넘긴다.
//   원천 = 지원자 프로필(~/.aide/projects/jobsearch/shared/profile.json: 사용자가 직접 답하거나 말한 것) + 이력서(파일). 판단·지원서 역할이 읽는 것과 같은 글이다 (profile.ts).
//   대화 기록·일지는 원천이 아니다: "했다"는 기록은 확인할 대상이다.
import { createHash } from "node:crypto";
import * as prof from "./profile.js";

export const ATS_URL = /greenhouse\.io|lever\.co|ashbyhq\.com|myworkdayjobs\.com|workday|sapsf\.|successfactors|teamtailor\.com|smartrecruiters\.com|workable\.com|recruitee\.com|join\.com|personio\.|bamboohr\.com|jobvite\.com|icims\.com|taleo\.net|welcometothejungle\.com|linkedin\.com\/jobs|\/apply|\/application|\/careers?\//i;

export function facts(): { text: string; hash: string } {
  const body = [
    "[지원자 기본 정보 — 지원서·지원 판단의 사실 원천. 여기 있는 것은 묻지 말고 쓴다.]",
    "우선순위: 사용자가 지금 한 말 > 지원자 프로필(사용자가 직접 답하거나 말한 값) > 이력서. 대화 기록·일지·'했다'는 기록은 사실이 아니라 확인할 대상이다 (화면에서 다시 확인). 둘이 다르면 짐작하지 말고 다르다고 말하고 물어.",
    "여기 없는 개인 사실(면허, 자격, 건강, 가족 등)은 짐작해서 답하지 말고 사용자에게 물어. 새로 들은 것은 aide remember(pack: JobSearch)로 남기면 이 프로필에 정리된다.",
    "이력서 언어: 공고 글이 쓰인 언어를 따른다 (근무지 아님). 영어 공고 → 영어 이력서, 독일어 공고 → 독일어 이력서.",
    "드롭다운: 짧은 낱말을 쳐서 후보를 띄우고 글자가 정확히 같은 후보만 고른다 (예: United States → 'United States of America'. 'United States Minor Outlying Islands'는 다른 곳).",
    `\n[지원자 프로필과 이력서]\n${prof.memory() || "(프로필을 읽지 못했어요)"}`,
  ].join("\n");
  return { text: body, hash: createHash("sha1").update(body).digest("hex").slice(0, 12) };
}
