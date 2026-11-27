// Maths in replies: whether a message might hold any (so messages without it never load the
// typesetter), and the \( \) and \[ \] forms Claude sometimes writes, turned into the $ forms
// the Markdown parser reads.

/**
 * A `$` formula needs a closing `$` later on its line that doesn't follow a space, the way the
 * parser reads it. So prices ("$5 or $10") don't load the typesetter.
 */
function mayHaveDollarMath(text: string): boolean {
  let open = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\n") open = false;
    else if (ch === "$" && text[i - 1] !== "\\") {
      if (open && text[i - 1] !== " ") return true;
      open = true;
    }
  }
  return false;
}

/** Cheap check before parsing: could this text hold a formula? */
export function mayHaveMath(text: string): boolean {
  return mayHaveDollarMath(text) || text.includes("\\(") || text.includes("\\[") || /(^|\n) {0,3}(`{3,}|~{3,})\s*math\b/.test(text);
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/**
 * `\[ … \]` becomes `$$ … $$` and `\( … \)` becomes `$ … $`, outside code. Markdown would
 * otherwise read `\[` and `\(` as escaped brackets and drop the backslash. A `$` that is money,
 * not maths, is escaped (see loneDollars).
 */
export function normaliseMath(text: string): string {
  if (!text.includes("$") && !text.includes("\\(") && !text.includes("\\[")) return text;
  const lines = text.split("\n");
  let fence: string | null = null;
  let inDisplay = false;
  const out: string[] = [];
  let display: string[] | null = null;
  for (const line of lines) {
    const m = FENCE.exec(line);
    // Inside a $$ … $$ block every line is TeX.
    if (!fence && !display && line.trim().startsWith("$$") && (line.trim() === "$$" || !line.trim().slice(2).includes("$$"))) {
      inDisplay = !inDisplay;
      out.push(line);
      continue;
    }
    if (inDisplay) {
      if (line.trim().endsWith("$$")) inDisplay = false;
      out.push(line);
      continue;
    }
    if (fence) {
      if (m && m[1][0] === fence[0] && m[1].length >= fence.length) fence = null;
      out.push(line);
      continue;
    }
    if (display) {
      const end = line.indexOf("\\]");
      if (end < 0) {
        display.push(line);
        continue;
      }
      display.push(line.slice(0, end));
      out.push("$$", ...display.filter((l, i) => l.trim() || (i > 0 && i < display!.length - 1)), "$$");
      display = null;
      const rest = line.slice(end + 2);
      if (rest.trim()) out.push(inline(rest));
      continue;
    }
    if (m) {
      fence = m[1];
      out.push(line);
      continue;
    }
    // A display formula that starts on this line and runs on to later ones.
    const start = /^(\s*)\\\[(.*)$/.exec(line);
    if (start && !start[2].includes("\\]")) {
      display = [start[2]];
      continue;
    }
    out.push(inline(line));
  }
  if (display) out.push(`\\[${display.join("\n")}`);
  return out.join("\n");
}

/** One line: `\[x\]` and `\(x\)` outside inline code, and a lone `$` kept as a dollar sign. */
function inline(line: string): string {
  if (!line.includes("$") && !line.includes("\\(") && !line.includes("\\[")) return line;
  return line
    .split(/(`+[^`]*`+)/)
    .map((part, i) =>
      i % 2
        ? part
        : loneDollars(part)
            .replace(/\\\[(.+?)\\\]/g, (_m, tex: string) => `$$${tex}$$`)
            .replace(/\\\((.+?)\\\)/g, (_m, tex: string) => `$${tex.trim()}$`),
    )
    .join("");
}

/**
 * Escape a `$` that can't open or close a formula, by the rule Pandoc uses: an opening `$` has
 * no space after it, a closing one no space before it and no digit after it. So "$5 or $10"
 * stays money, while "$x$" and "$n = 2$" are maths. `$$` is left alone.
 */
export function loneDollars(text: string): string {
  if (!text.includes("$")) return text;
  const singles: number[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== "$" || text[i - 1] === "\\") continue;
    if (text[i + 1] === "$") {
      i++;
      continue;
    }
    singles.push(i);
  }
  const keep = new Set<number>();
  for (let k = 0; k < singles.length; k++) {
    const open = singles[k];
    if (/\s/.test(text[open + 1] ?? " ")) continue;
    const at = singles.findIndex((j, n) => n > k && !/\s/.test(text[j - 1]) && !/\d/.test(text[j + 1] ?? ""));
    if (at < 0) continue;
    keep.add(open).add(singles[at]);
    k = at;
  }
  const lone = new Set(singles.filter((i) => !keep.has(i)));
  if (!lone.size) return text;
  let out = "";
  for (let i = 0; i < text.length; i++) out += lone.has(i) ? "\\$" : text[i];
  return out;
}
