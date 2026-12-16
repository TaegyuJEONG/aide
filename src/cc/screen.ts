// A small terminal screen: just enough of a VT100 to replay what the hidden Claude Code draws, so the words it is
// hearing can be read out of its input box (2026-12-05). Claude Code redraws only the cells that changed, with cursor
// moves in between, so the box text exists only on a screen, never whole in one chunk of output.
// Handled: printable text (Hangul and other wide characters take two cells), CR, LF, BS, cursor moves (A B C D G H f),
// erase in line/display (K J). Colors, modes, charsets and OSC titles are read and dropped.

const ESC = "\x1b";

function wide(cp: number): boolean {
  return (cp >= 0x1100 && cp <= 0x115f) || (cp >= 0x2e80 && cp <= 0xa4cf) || (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0xfe30 && cp <= 0xfe4f) || (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) || (cp >= 0x1f300 && cp <= 0x1faff) || (cp >= 0x20000 && cp <= 0x3fffd);
}
function zeroWidth(cp: number): boolean {
  return (cp >= 0x0300 && cp <= 0x036f) || (cp >= 0x200b && cp <= 0x200f) || cp === 0xfe0f || cp === 0xfe0e;
}

export class MiniScreen {
  private grid: string[][];
  private x = 0;
  private y = 0;
  private rest = ""; // an escape sequence cut in two by the end of a chunk
  private saved: [number, number] = [0, 0]; // ESC 7

  constructor(readonly cols: number, readonly rows: number) {
    this.grid = Array.from({ length: rows }, () => this.blank());
  }

  private blank() { return Array<string>(this.cols).fill(" "); }
  private clampY() { this.y = Math.max(0, Math.min(this.rows - 1, this.y)); }
  private clampX() { this.x = Math.max(0, Math.min(this.cols - 1, this.x)); }
  private lineFeed() {
    if (this.y < this.rows - 1) { this.y++; return; }
    this.grid.shift(); this.grid.push(this.blank());
  }
  private put(ch: string, w: number) {
    if (this.x + w > this.cols) { this.x = 0; this.lineFeed(); }
    const row = this.grid[this.y];
    if (row[this.x] === "") row[this.x - 1] = " "; // overwriting the right half of a wide character
    row[this.x] = ch;
    if (w === 2) row[this.x + 1] = "";
    else if (row[this.x + 1] === "") row[this.x + 1] = " "; // a narrow one over the left half of a wide one
    this.x += w;
  }

  write(data: string) {
    const s = this.rest + data;
    this.rest = "";
    let i = 0;
    while (i < s.length) {
      const c = s[i];
      if (c === ESC) {
        if (i + 1 >= s.length) { this.rest = s.slice(i); return; }
        const n = s[i + 1];
        if (n === "[") {
          let j = i + 2;
          while (j < s.length && !(s.charCodeAt(j) >= 0x40 && s.charCodeAt(j) <= 0x7e)) j++;
          if (j >= s.length) { this.rest = s.slice(i); return; }
          this.csi(s.slice(i + 2, j), s[j]);
          i = j + 1;
        } else if (n === "]") { // OSC: up to BEL or ESC \
          let j = i + 2;
          while (j < s.length && s[j] !== "\x07" && !(s[j] === ESC && s[j + 1] === "\\")) j++;
          if (j >= s.length) { this.rest = s.slice(i); return; }
          i = s[j] === "\x07" ? j + 1 : j + 2;
        } else if (n === "(" || n === ")" || n === "*" || n === "+" || n === "#") {
          if (i + 2 >= s.length) { this.rest = s.slice(i); return; }
          i += 3;
        } else { // ESC 7 / ESC 8 save and restore the cursor (Claude Code sends "ESC 7 ESC [r ESC 8" at start); ESC =, … dropped
          if (n === "7") this.saved = [this.x, this.y];
          else if (n === "8") [this.x, this.y] = this.saved;
          i += 2;
        }
        continue;
      }
      const cp = s.codePointAt(i)!;
      const len = cp > 0xffff ? 2 : 1;
      i += len;
      if (c === "\r") this.x = 0;
      else if (c === "\n") this.lineFeed();
      else if (c === "\b") this.x = Math.max(0, this.x - 1);
      else if (c === "\t") this.x = Math.min(this.cols - 1, (Math.floor(this.x / 8) + 1) * 8);
      else if (cp < 0x20 || cp === 0x7f || zeroWidth(cp)) continue;
      else this.put(String.fromCodePoint(cp), wide(cp) ? 2 : 1);
    }
  }

  private csi(params: string, f: string) {
    if (params.startsWith("?") || params.startsWith(">") || params.startsWith("=")) return; // private modes
    const p = params.split(";").map((v) => parseInt(v, 10));
    const n = (k: number, d = 1) => (Number.isFinite(p[k]) && p[k] > 0 ? p[k] : d);
    switch (f) {
      case "A": this.y -= n(0); this.clampY(); break;
      case "B": this.y += n(0); this.clampY(); break;
      case "C": this.x += n(0); this.clampX(); break;
      case "D": this.x -= n(0); this.clampX(); break;
      case "E": this.y += n(0); this.x = 0; this.clampY(); break;
      case "F": this.y -= n(0); this.x = 0; this.clampY(); break;
      case "G": this.x = n(0) - 1; this.clampX(); break;
      case "d": this.y = n(0) - 1; this.clampY(); break;
      case "H": case "f": this.y = n(0) - 1; this.x = n(1) - 1; this.clampY(); this.clampX(); break;
      case "K": {
        const row = this.grid[this.y];
        const m = Number.isFinite(p[0]) ? p[0] : 0;
        const [a, b] = m === 1 ? [0, this.x + 1] : m === 2 ? [0, this.cols] : [this.x, this.cols];
        for (let k = a; k < b; k++) row[k] = " ";
        break;
      }
      case "J": {
        const m = Number.isFinite(p[0]) ? p[0] : 0;
        if (m === 2 || m === 3) { this.grid = Array.from({ length: this.rows }, () => this.blank()); break; }
        if (m === 0) { this.csi("0", "K"); for (let r = this.y + 1; r < this.rows; r++) this.grid[r] = this.blank(); }
        break;
      }
      default: break; // SGR (m) and the rest change nothing we read
    }
  }

  lines(): string[] {
    return this.grid.map((r) => r.join("").replace(/\s+$/, ""));
  }

  /** The text in Claude Code's input box: the rows between the two horizontal rules around the cursor (Claude Code
   *  leaves it at the caret), else the last two; "❯ " dropped, wrapped rows joined with a space, the recording level
   *  meter (▁…█) dropped. "" when there is no box. (2026-12-09: a frame left over below the live one was read instead.) */
  inputBox(): string {
    const ls = this.lines();
    const rules: number[] = [];
    ls.forEach((l, k) => { if (/^\s*─{20,}\s*$/.test(l)) rules.push(k); });
    if (rules.length < 2) return "";
    let a = rules[rules.length - 2], b = rules[rules.length - 1];
    const below = rules.findIndex((r) => r > this.y);
    if (below > 0) { a = rules[below - 1]; b = rules[below]; }
    return ls.slice(a + 1, b)
      .map((l) => l.replace(/^\s*❯[\s ]?/, "").replace(/[▁▂▃▄▅▆▇█]/g, "").trim())
      .filter(Boolean)
      .join(" ")
      .replace(/ /g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }
}
