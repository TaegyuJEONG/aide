// Is it a change you can see (2026-12-08, reason: code decides what counts as a visual change). That day two reports changed screens and offered no tour: the buttons came only when the role itself wrote
// them (§답 / §대본, the answer / script markers). Now code reads which files the role changed (its own Edit/Write calls, and the shell commands that
// write or commit files) and, when one of them is a screen file, asks "둘러보기 / 말로 설명" (take a tour / explain in words) itself (src/asks.ts viewAsk).
// Limit, told to the user: only the file is looked at. What shows differently with no screen file changed (words kept in
// a .json, a server's .py, a .ts that sends the box its text) is missed.

const SCREEN_EXT = "html|htm|css|scss|less|jsx|tsx|js|vue|svelte|swift|svg";
const SCREEN = new RegExp(`\\.(${SCREEN_EXT})$`, "i");
/** not a screen anyone looks at: tests, tools, benches, throwaway files */
const NOT_SCREEN = /(^|\/)(scripts|tests?|__tests__|node_modules|\.build|archeval|bench\w*|scratchpad)\/|^\/(private\/)?tmp\/|(^|\/)(test[-_.][^/]*|[^/]*\.(test|spec|config)\.\w+|Package\.swift)$/i;
/** The screens that are registered (2026-12-09, 둘러보기 (tour) stage 1): Command Center's own screens, the drafts in docs/aide-look,
 *  the box app, the tour examples. Nothing else counts, whatever its extension: a role's work folder (~/.aide/work, where
 *  a measuring job wrote trim.js, trim1.js, trim2.js and its numbers report was offered a tour) and scratch folders are not
 *  screens. A path relative to an unknown folder is read as if from a repo root. A screen file only tells code that a
 *  script was due; whether there is something to see is the checked script (src/show.ts reportKind). */
export const SCREEN_DIRS = /(?:^|\/)(?:command-center\/(?:cc|design|docs\/aide-look)|docs\/aide-look|helper\/Sources|src\/tour\/examples)\/|^(?:cc|design|docs\/aide-look|helper\/Sources|src\/tour\/examples)\//;
const ROLE_WORK = /(?:^|\/)\.aide(?:-night)?\/work\//;
export const isScreenFile = (path: string) => SCREEN.test(path) && !NOT_SCREEN.test(path) && SCREEN_DIRS.test(path) && !ROLE_WORK.test(path);

// Only what a shell command WRITES counts, never what it merely names (2026-12-08, a PM's research: a command that
// read a job board's index.html and wrote its own scratch .py was counted as a screen change, and the box offered a tour).
const PATH = `[^\\s"'\`=(){}<>|;&,]+`;
const NAMED = new RegExp(`${PATH}\\.(${SCREEN_EXT})(?![\\w.])`, "gi");
/** a commit or an in-place edit: the files its own part of the command names */
const CHANGES_NAMED = /commit-mine\.mjs|\bgit\s+(-C\s+\S+\s+)?commit\b|\bsed\s+(-\w+\s+)*-i|\bperl\s+-\w*i/;
const REDIRECT = new RegExp(`(?:(?<![=\\-<])>>?|\\btee\\s+(?:-a\\s+)?)\\s*["']?(${PATH})`, "g");
/** a program writing a file: the path as written, or the variable that holds it */
const CODE_WRITES = [/\bopen\(\s*([^,()]+?)\s*,\s*['"][wa]/g, /\bPath\(\s*([^()]+?)\s*\)\.write_(?:text|bytes)/g, /\b(\w+)\.write_(?:text|bytes)\(/g, /\bwriteFileSync\(\s*([^,()]+?)\s*,/g];
const QUOTED = /^(['"])([^'"]+)\1$/;

function written(cmd: string): string[] {
  const out: string[] = [];
  const bare = cmd.replace(/\s-m\s+("(?:[^"\\]|\\.)*"|'[^']*')/g, " "); // a commit message names files too
  for (const part of bare.split(/\n|&&|;/)) if (CHANGES_NAMED.test(part)) out.push(...(part.match(NAMED) ?? []));
  for (const m of cmd.matchAll(REDIRECT)) out.push(m[1]);
  for (const re of CODE_WRITES) for (const m of cmd.matchAll(re)) {
    const q = QUOTED.exec(m[1]);
    if (q) out.push(q[2]);
    else if (/^\w+$/.test(m[1])) for (const v of cmd.matchAll(new RegExp(`\\b${m[1]}\\s*=\\s*(?:Path\\()?(['"])([^'"\\n]+)\\1`, "g"))) out.push(v[2]);
  }
  // relative to where the command went first (a scratch folder is not a screen)
  const dir = /^\s*cd\s+["']?([^\s"';&]+)/.exec(cmd)?.[1];
  return out.map((f) => (dir && !/^[\/~$]/.test(f) ? `${dir}/${f}` : f));
}

/** The screen files one tool call of a role changed. */
export function screenFiles(tool: string, input: any): string[] {
  if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(tool)) return [String(input?.file_path ?? input?.notebook_path ?? "")].filter(isScreenFile);
  return tool === "Bash" ? written(String(input?.command ?? "")).filter(isScreenFile) : [];
}

/** Only the box app changed: it shows after a build and Aide's restart, so there is nothing to tour yet. A web page only
 *  needs a reload, which the tour does itself (src/tour/tour.mjs --open). */
export const needsRestart = (files: string[]) => files.length > 0 && files.every((f) => /(^|\/)helper\/.*\.swift$/.test(f));
