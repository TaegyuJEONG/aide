// 리허설 되돌리기 장부: 리허설 중 에이드가 실제 세상에 남긴 것을 적어 두었다가, 리셋할 때 거꾸로 되돌린다.
//   켜기: 서랍(AIDE_HOME)에 rehearsal.json {"enabled": true}가 있을 때만 (데모 서랍 ~/.aide-demo). 진짜 서랍에선 꺼져 있다.
//   적는 것: file(처음 바뀌기 전 내용, 없었으면 null) · task(만든 할 일 id) · mail(보낸 답장을 찾을 스레드 주소와 글 첫머리)
//   장부: <AIDE_HOME>/rehearsal/ledger.json
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { AIDE_HOME } from "./aide-memory.js";

export type Entry =
  | { type: "file"; path: string; before: string | null }
  | { type: "task"; id: string }
  | { type: "mail"; thread: string; marker: string };

const ledgerFile = () => join(AIDE_HOME(), "rehearsal", "ledger.json");

export function rehearsalOn(): boolean {
  try {
    return !!JSON.parse(readFileSync(join(AIDE_HOME(), "rehearsal.json"), "utf8")).enabled;
  } catch {
    return false;
  }
}

/** 리허설 답장을 휴지통에서 영구 삭제해도 되는지 (사용자가 허락함: rehearsal.json "purgeMail": true) */
export function purgeMailOn(): boolean {
  try {
    return !!JSON.parse(readFileSync(join(AIDE_HOME(), "rehearsal.json"), "utf8")).purgeMail;
  } catch {
    return false;
  }
}

function read(): Entry[] {
  try {
    return JSON.parse(readFileSync(ledgerFile(), "utf8"));
  } catch {
    return [];
  }
}
function write(entries: Entry[]) {
  mkdirSync(dirname(ledgerFile()), { recursive: true });
  writeFileSync(ledgerFile(), JSON.stringify(entries, null, 1));
}

/** 이 파일을 바꾸기 직전에 부른다. 같은 파일은 처음 한 번만 적는다 (리허설 전 상태로 돌아가야 하니까). */
export function noteFile(path: string) {
  if (!rehearsalOn()) return;
  const entries = read();
  if (entries.some((e) => e.type === "file" && e.path === path)) return;
  entries.push({ type: "file", path, before: existsSync(path) ? readFileSync(path, "utf8") : null });
  write(entries);
}
export function noteTask(id: string) {
  if (!rehearsalOn()) return;
  write([...read(), { type: "task", id }]);
}
export function noteMail(thread: string, marker: string) {
  if (!rehearsalOn()) return;
  const entries = read();
  if (!entries.some((e) => e.type === "mail" && e.thread === thread && e.marker === marker)) write([...entries, { type: "mail", thread, marker }]);
}

/** 보낸 답장을 스레드에서 알아볼 글 조각: 가장 긴 한 줄의 앞부분 (줄바꿈은 화면마다 달라서 빼고) */
export const markerOf = (text: string) => text.split("\n").map((l) => l.trim()).sort((a, b) => b.length - a.length)[0]?.slice(0, 40) ?? "";

export type Undo = { deleteTask(id: string): Promise<void>; trashSentReplies(thread: string, marker: string): Promise<number> };

/** 장부를 거꾸로 되돌리고 비운다. 실패한 항목은 장부에 남겨 다음 리셋 때 다시 해 본다. */
export async function rollback(undo: Undo, log: (s: string) => void): Promise<string[]> {
  const done: string[] = [];
  const left: Entry[] = [];
  for (const e of read().reverse()) {
    try {
      if (e.type === "file") {
        if (e.before === null) rmSync(e.path, { force: true });
        else writeFileSync(e.path, e.before);
        done.push(`파일 되돌림: ${e.path}`);
      } else if (e.type === "task") {
        await undo.deleteTask(e.id);
        done.push(`할 일 지움: ${e.id}`);
      } else if (e.type === "mail") {
        const n = await undo.trashSentReplies(e.thread, e.marker);
        done.push(`보낸 답장 ${n}통 휴지통으로`);
      }
    } catch (err: any) {
      log(`  (되돌리기 실패, 다음 리셋 때 다시: ${e.type} ${err.message})`);
      left.push(e);
    }
  }
  write(left.reverse());
  return done;
}
