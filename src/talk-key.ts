// The talk key: right Command arrives as F18 (the key Aide's Mac app listens for). Aide sets this itself each time it
// starts, so there is no separate background service for it. No permission needed. It lasts until the Mac restarts.
import { spawnSync } from "node:child_process";

const MAPPING = '{"UserKeyMapping":[{"HIDKeyboardModifierMappingSrc":0x7000000E7,"HIDKeyboardModifierMappingDst":0x70000006D}]}';

/** Only the installed Aide does this (install/install.sh sets AIDE_TALK_KEY): a test run never changes the Mac's keys. */
export function setTalkKey(env: NodeJS.ProcessEnv = process.env, run: typeof spawnSync = spawnSync): boolean {
  if (env.AIDE_TALK_KEY !== "rightcmd") return false;
  const r = run("/usr/bin/hidutil", ["property", "--set", MAPPING], { encoding: "utf8", timeout: 10_000 });
  if (r.status === 0) return true;
  console.error(`Could not set right Command as the talk key: ${String(r.stderr || r.error?.message || r.status).trim()}`);
  return false;
}
