import { PARTICIPANTS, ROLES, isNote, type Participant, type SequenceItem } from "./sequence.ts";

/**
 * Geometry of the How it works sequence diagram for a container width, in
 * CSS px, so the diagram is drawn at its natural size and its text keeps its
 * font size. Lanes spread over the width up to MAX_WIDTH. The diagram is
 * never narrower than the width at which the heads sit in one row and each
 * message label stays within half a lane of its arrow, so no label reaches
 * a lifeline it does not touch; a narrower container scrolls sideways.
 * Message labels are moved inwards so none leaves the drawing.
 */

export const SEQ_FONT = 11;
export const SEQ_HEAD_FONT = 12;
/** The role line under a head's name ("payer bank"). */
export const SEQ_ROLE_FONT = 11;
/** Wider than this, the diagram stays this wide and is centred. */
export const SEQ_MAX_WIDTH = 880;
/** Tall enough for the name and the role line under it. */
const HEAD_H = 40;
const STEP = 30;
const TOP = 4;
/** Inter is about 0.58 em per character for these lowercase names; JetBrains Mono is 0.6 em. */
const UI_ADVANCE = 0.58;
const MONO_ADVANCE = 0.6;
const HEAD_PAD = 12;
/** Clear space between a label and the next lifeline, and between two heads. */
const LABEL_PAD = 8;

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
  readonly heads: readonly SeqHead[];
  readonly rows: readonly SeqRow[];
  readonly x: (p: Participant) => number;
}

export function monoWidth(text: string, font = SEQ_FONT): number {
  return text.length * font * MONO_ADVANCE;
}

/** The width the head boxes need: the longest participant name or role. */
function headWidth(): number {
  const name = Math.max(...PARTICIPANTS.map((p) => p.length)) * SEQ_HEAD_FONT;
  const role = Math.max(...PARTICIPANTS.map((p) => (ROLES[p] ?? "").length)) * SEQ_ROLE_FONT;
  return Math.max(name, role) * UI_ADVANCE + HEAD_PAD;
}

/**
 * The narrowest lane spacing that keeps the heads apart and every message
 * label within half a lane of each end of its arrow: a label w wide over an
 * arrow k lanes long needs (k + 1) lanes.
 */
function minColumn(items: readonly SequenceItem[]): number {
  let col = headWidth() + LABEL_PAD;
  for (const item of items) {
    if (isNote(item)) continue;
    const k = Math.abs(PARTICIPANTS.indexOf(item.to) - PARTICIPANTS.indexOf(item.from));
    col = Math.max(col, (monoWidth(item.label) + LABEL_PAD) / (k + 1));
  }
  return col;
}

/** The narrowest width the diagram is drawn at; a narrower container scrolls it sideways. */
export function sequenceMinWidth(items: readonly SequenceItem[]): number {
  return Math.ceil(minColumn(items) * (PARTICIPANTS.length - 1) + headWidth() + 4);
}

export function sequenceLayout(containerWidth: number, items: readonly SequenceItem[]): SequenceLayout {
  const width = Math.max(sequenceMinWidth(items), containerWidth <= 0 ? SEQ_MAX_WIDTH : Math.min(SEQ_MAX_WIDTH, containerWidth));
  const hw = headWidth();
  const side = hw / 2 + 2;
  const col = (width - side * 2) / (PARTICIPANTS.length - 1);
  const x = (p: Participant) => side + PARTICIPANTS.indexOf(p) * col;
  const heads = PARTICIPANTS.map((p) => ({ p, x: x(p), y: TOP, w: hw }));
  const bodyTop = TOP + HEAD_H + 14;
  const rows = items.map((item, i) => {
    const y = bodyTop + i * STEP + STEP / 2;
    if (isNote(item)) return { item, y, x1: x(item.over), x2: x(item.over), labelX: x(item.over) };
    const x1 = x(item.from);
    const x2 = x(item.to);
    const half = monoWidth(item.label) / 2 + 2;
    const labelX = Math.max(half, Math.min(width - half, (x1 + x2) / 2));
    return { item, y, x1, x2, labelX };
  });
  return { width, height: bodyTop + items.length * STEP + 8, headH: HEAD_H, bodyTop, heads, rows, x };
}
