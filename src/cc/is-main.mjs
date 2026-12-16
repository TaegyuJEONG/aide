// Was this file started directly? Node gives the script its real path while argv keeps the way it was called, so through a
// macOS link (/var is /private/var) a plain comparison said no: the work board printed nothing and the hooks checked nothing.
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const real = (p) => { try { return realpathSync(p); } catch { return resolve(p); } };
export const startedDirectly = (url) => !!process.argv[1] && real(process.argv[1]) === real(fileURLToPath(url));
