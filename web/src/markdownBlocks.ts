// Splits Markdown that is still being written into blocks that are finished and the one that
// isn't, so a streaming reply parses each finished block once instead of the whole reply again
// for every few words.
//
// A block ends at a blank line that is followed by a line starting in the first column, outside
// a code fence. Once that next line has begun, nothing written later can change the blocks before
// it, so they can be kept. Indented lines after a blank line (a list item's second paragraph, an
// indented code block) stay with the block above. A loose list may show as two lists for a moment
// while streaming; the finished reply is parsed whole.

export interface Blocks {
  /** Finished blocks, each of which stays the same as more text arrives. */
  done: string[];
  /** The block still being written (may be empty). */
  open: string;
  /** The open block is inside a code fence that hasn't closed yet. */
  openFence: boolean;
}

const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;

export function splitBlocks(text: string): Blocks {
  const done: string[] = [];
  let start = 0;
  let fence: { ch: string; len: number } | null = null;
  let blank = false;
  let pos = 0;
  while (pos < text.length) {
    const nl = text.indexOf("\n", pos);
    // The last line may still be growing; it counts once its first character is in.
    const end = nl < 0 ? text.length : nl;
    const line = text.slice(pos, end);
    if (!fence && blank && line.length > 0 && !/^\s/.test(line) && pos > start) {
      done.push(text.slice(start, pos));
      start = pos;
    }
    const m = FENCE.exec(line);
    if (fence) {
      if (m && m[1][0] === fence.ch && m[1].length >= fence.len && !m[2].trim()) fence = null;
      blank = false;
    } else {
      // A backtick fence's info string can't hold a backtick; otherwise it is inline code.
      if (m && !(m[1][0] === "`" && m[2].includes("`"))) fence = { ch: m[1][0], len: m[1].length };
      blank = line.trim() === "";
    }
    if (nl < 0) break;
    pos = nl + 1;
  }
  return { done, open: text.slice(start), openFence: fence !== null };
}
