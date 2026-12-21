/**
 * The face of a split-flap board: text laid out one character to a fixed
 * cell, and, where the text changes, which cells flip and from what.
 *
 * The flip itself is a CSS animation (src/ui/recorder/boards.css) whose end
 * state is the new text, so a paused or stepped view always settles readable.
 * The durations here mirror that stylesheet: each flipping cell turns over in
 * FLIP_MS, starting FLIP_STAGGER_MS after the cell to its left, and the last
 * cell starts no later than FLIP_STAGGER_MAX_MS, so every flip has finished
 * FLIP_SETTLE_MS after the change.
 */

/** One character cell. */
export interface FlapCell {
  /** The character it shows once settled; a space is a blank tile. */
  readonly ch: string;
  /** The character it flips from, or null when it does not flip. */
  readonly from: string | null;
  /** When it starts to flip, in milliseconds after the change; 0 when it does not flip. */
  readonly delayMs: number;
}

/** A word and the blank after it: cells the board keeps together. */
export type FlapWord = readonly FlapCell[];

/** How a face fits its column. */
export interface FlapFit {
  /**
   * The face's cells: a shorter text is padded with blanks, and a longer one is cut to one cell less and ends on an
   * ellipsis cell, so every row of the column keeps one line of this many cells. 0 leaves it as long as its text.
   */
  readonly width: number;
}

const LOOSE: FlapFit = { width: 0 };

/** The cell that ends a text cut to its column. */
export const ELLIPSIS = "\u2026";

export interface FlapFace {
  /** The text the face shows, without padding: what a screen reader reads. */
  readonly text: string;
  readonly words: readonly FlapWord[];
  /** Whether any cell flips. */
  readonly flips: boolean;
  /** Whether the text was cut to its column: the board then shows it whole in a tooltip. */
  readonly cut: boolean;
}

/** Matches `--dur-base` in src/ui/tokens.css, the length of a flap's fall in boards.css. */
export const FLIP_MS = 200;
export const FLIP_STAGGER_MS = 8;
export const FLIP_STAGGER_MAX_MS = 80;
export const FLIP_SETTLE_MS = FLIP_MS + FLIP_STAGGER_MAX_MS;

const BLANK = " ";

/** Lays text out in cells. Faces that do not flip are cached by text and width, so a still row keeps its face. */
export class SplitFlap {
  private readonly still = new Map<string, FlapFace>();

  /**
   * The face of `text`, fitted to its column. With `previous`, the face shows a change from that text: every cell
   * whose character differs flips from the old one (a new row flips from blanks, "").
   */
  face(text: string, fit: FlapFit = LOOSE, previous: string | null = null): FlapFace {
    if (previous === null || previous === text) return this.cached(text, fit);
    return layout(text, fit, previous);
  }

  private cached(text: string, fit: FlapFit): FlapFace {
    const key = `${String(fit.width)}|${text}`;
    let f = this.still.get(key);
    if (f === undefined) {
      f = layout(text, fit, null);
      this.still.set(key, f);
    }
    return f;
  }
}

/** What a column of `width` cells shows of `text`: padded with blanks, or cut to an ellipsis cell (FlapFit). */
function fitted(text: string, width: number): string {
  if (width <= 0) return text;
  return text.length > width ? text.slice(0, width - 1) + ELLIPSIS : text.padEnd(width, BLANK);
}

/** The board's words are ASCII (the trace's names and the board's own words), so a character is a UTF-16 unit. */
function layout(text: string, fit: FlapFit, previous: string | null): FlapFace {
  const shown = fitted(text, fit.width);
  const before = previous === null ? null : fitted(previous, fit.width);
  const words: FlapCell[][] = [];
  let word: FlapCell[] = [];
  let flips = false;
  for (let i = 0; i < shown.length; i++) {
    const ch = shown.charAt(i);
    let was = ch;
    if (before !== null) was = i < before.length ? before.charAt(i) : BLANK;
    const flip = was !== ch;
    flips ||= flip;
    word.push({ ch, from: flip ? was : null, delayMs: flip ? Math.min(i * FLIP_STAGGER_MS, FLIP_STAGGER_MAX_MS) : 0 });
    // A word ends at its blank; padding past the text stays with its last word.
    if (ch === BLANK && i < text.length) {
      words.push(word);
      word = [];
    }
  }
  if (word.length > 0) words.push(word);
  return { text, words, flips, cut: fit.width > 0 && text.length > fit.width };
}
