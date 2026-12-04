import { PARTICIPANTS, isNote, type Participant, type SequenceItem } from "./sequence.ts";

/**
 * Geometry of the How it works sequence diagram for a container width, in
 * CSS px, so the diagram is drawn at its natural size and its text keeps its
 * font size. Lanes spread over the width up to MAX_WIDTH. When the lanes are
 * too close for their names side by side, the names alternate between two
 * rows. Message labels are moved inwards so none leaves the drawing.
 */

export const SEQ_FONT = 11;
export const SEQ_HEAD_FONT = 12;
/** Wider than this, the diagram stays this wide and is centred. */
export const SEQ_MAX_WIDTH = 880;
/** Narrower than this, the diagram is scaled down rather than squeezed further. */
export const SEQ_MIN_WIDTH = 280;
const HEAD_H = 28;
const HEAD_GAP = 4;
const STEP = 30;
const TOP = 4;
/** Inter is about 0.58 em per character for these lowercase names; JetBrains Mono is 0.6 em. */
const UI_ADVANCE = 0.58;
const MONO_ADVANCE = 0.6;
const HEAD_PAD = 12;

export interface SeqHead {
  readonly p: Participant;
  readonly x: number;
  readonly y: number;
  readonly w: number;
}

export interface SeqRow {
  readonly item: SequenceItem;
  /** Baseline of the arrow, or the centre of a note. */
  readonly y: number;
  /** Arrow ends, for a message. */
  readonly x1: number;
  readonly x2: number;
  /** The label's centre, kept inside the drawing. */
  readonly labelX: number;
}

export interface SequenceLayout {
  readonly width: number;
  readonly height: number;
  readonly headH: number;
  /** Top of the lifelines, below the heads. */
  readonly bodyTop: number;
  readonly staggered: boolean;
  readonly heads: readonly SeqHead[];
  readonly rows: readonly SeqRow[];
  readonly x: (p: Participant) => number;
}

export function monoWidth(text: string, font = SEQ_FONT): number {
  return text.length * font * MONO_ADVANCE;
}

/** The width the head boxes need: the longest participant name. */
function headWidth(): number {
  return Math.max(...PARTICIPANTS.map((p) => p.length)) * SEQ_HEAD_FONT * UI_ADVANCE + HEAD_PAD;
}

export function sequenceLayout(containerWidth: number, items: readonly SequenceItem[]): SequenceLayout {
  const width = containerWidth <= 0 ? SEQ_MAX_WIDTH : Math.max(SEQ_MIN_WIDTH, Math.min(SEQ_MAX_WIDTH, containerWidth));
  const hw = headWidth();
  const side = hw / 2 + 2;
  const col = (width - side * 2) / (PARTICIPANTS.length - 1);
  const staggered = col < hw + 4;
  const x = (p: Participant) => side + PARTICIPANTS.indexOf(p) * col;
  const heads = PARTICIPANTS.map((p, i) => ({ p, x: x(p), y: TOP + (staggered && i % 2 === 1 ? HEAD_H + HEAD_GAP : 0), w: hw }));
  const bodyTop = TOP + (staggered ? 2 * HEAD_H + HEAD_GAP : HEAD_H) + 14;
  const rows = items.map((item, i) => {
    const y = bodyTop + i * STEP + STEP / 2;
    if (isNote(item)) return { item, y, x1: x(item.over), x2: x(item.over), labelX: x(item.over) };
    const x1 = x(item.from);
    const x2 = x(item.to);
    const half = monoWidth(item.label) / 2 + 2;
    const labelX = Math.max(half, Math.min(width - half, (x1 + x2) / 2));
    return { item, y, x1, x2, labelX };
  });
  return { width, height: bodyTop + items.length * STEP + 8, headH: HEAD_H, bodyTop, staggered, heads, rows, x };
}
