// macOS's "Aide wants access to control Google Chrome". Aide does not need it (2026-12-29, the user asked): the page in front
// is read through the accessibility tree, address included. Allowed, it only lets Aide go back to a tab that is already
// open; without it Aide opens a new one. So Aide never brings that box up by itself: whatever would send Chrome an Apple Event
// looks here first. Asked without showing anything, through the Mac app's "consent" command (helper Desktop.swift).
import { execFile } from "node:child_process";
import { desktopAsync } from "./desktop.js";

export type Ways = { running: () => Promise<boolean>; consent: () => Promise<string> };
const real: Ways = {
  // only a running Chrome is asked about: the Mac app's check would otherwise start it
  running: () => new Promise((done) => execFile("/usr/bin/pgrep", ["-x", "Google Chrome"], (e) => done(!e))),
  consent: async () => String((await desktopAsync({ op: "consent", bundle: "com.google.Chrome" }, 10_000)).consent ?? "unknown"),
};
/** True unless macOS already allows it: no Apple Event to Chrome then. Chrome not running counts as allowed (nothing is sent) */
export async function held(w: Ways = real): Promise<boolean> {
  if (!(await w.running().catch(() => true))) return false;
  return (await w.consent().catch(() => "unknown")) !== "granted";
}
/** Chrome to the front with no Apple Event from Aide */
export const frontChrome = () => void execFile("open", ["-b", "com.google.Chrome"], () => {});
