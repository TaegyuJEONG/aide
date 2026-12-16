// Where this copy of Aide lives, and where its sibling Command Center lives. Nothing here names a person or a fixed home folder:
// the Aide folder is the folder this file sits in (src/..), Command Center is the folder named command-center next to it
// (CC_DIR overrides). In this repo command-center/ sits inside the Aide folder, which is also the fallback.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The Aide folder of this copy (the one with src/ and helper/). AIDE_DIR overrides. */
export const AIDE_ROOT: string = process.env.AIDE_DIR
  ? resolve(process.env.AIDE_DIR.replace(/^~(?=\/|$)/, homedir()))
  : resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** The Command Center folder of this copy. CC_DIR overrides; else <Aide>/command-center; else a sibling folder. */
export const CC_DIR = (): string => {
  if (process.env.CC_DIR) return resolve(process.env.CC_DIR.replace(/^~(?=\/|$)/, homedir()));
  const inside = join(AIDE_ROOT, "command-center");
  const sibling = join(dirname(AIDE_ROOT), "command-center");
  return existsSync(inside) || !existsSync(sibling) ? inside : sibling;
};

/** Command Center's aide/ folder (applicant.py, fill/). VS_AIDE_DIR overrides. */
export const CC_AIDE_DIR = (): string => process.env.VS_AIDE_DIR ?? join(CC_DIR(), "aide");
/** The page-fill engine folder (fill.js, grounds.py). VS_FILL_DIR overrides. */
export const FILL_DIR = (): string => process.env.VS_FILL_DIR ?? join(CC_DIR(), "aide", "fill");
