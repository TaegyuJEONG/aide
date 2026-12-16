// Does this copy of Aide hold a push back until a QA role passed the commits (verify.mjs qaMissing, D89)? That is the
// builder's way of working. The installed product has no QA step: the installer and the zip write "qaPushGate": false into
// this copy's config/settings.json. Anything else (no file, no such key) keeps the rule on. 16-install.md.
import { readFileSync } from "node:fs";

const FILE = new URL("../../config/settings.json", import.meta.url);

export function qaStepOn(file = FILE) {
  try { return JSON.parse(readFileSync(file, "utf8")).qaPushGate !== false; } catch { return true; }
}
