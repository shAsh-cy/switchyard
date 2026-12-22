import { overlaps, type Box } from "../geometry.ts";

/** Width of a column of the placer's index, in pixels. */
const COLUMN_PX = 32;
/** Height of a row of the placer's index, in pixels: about one label. */
const ROW_PX = 16;
/** A cell's key is column * CELL_KEY + row, one key per cell for rows within half of it either side of 0 (8 million px). */
const CELL_KEY = 2 ** 20;

/**
 * Greedy label placement without overlaps. Callers offer candidate boxes in
 * order of preference; the first that fits inside the bounds and clear of
 * every box placed so far wins. Labels are placed in priority order, so the
 * most important ones claim space first. Boxes placed are indexed by the
 * cells (columns and rows) of the plot they span, so a candidate is checked
 * only against boxes near it.
 */
export class LabelPlacer {
  private readonly placed: Box[] = [];
  private readonly cells = new Map<number, Box[]>();
  private readonly bounds: Box;
  private readonly gap: number;
  /** Extra room kept either side of each box placed (not of those blocked), so placed labels keep gap + apart from each other. */
  private readonly apart: number;

  constructor(bounds: Box, gap = 2, apart = 0) {
    this.bounds = bounds;
    this.gap = gap;
    this.apart = apart;
  }

  private add(b: Box): void {
    this.placed.push(b);
    // The cells the box, widened by the gap, spans.
    const gap = this.gap;
    const top = Math.floor((b.y - gap) / ROW_PX);
    const bottom = Math.floor((b.y + b.h + gap) / ROW_PX);
    for (let c = Math.floor((b.x - gap) / COLUMN_PX), hi = Math.floor((b.x + b.w + gap) / COLUMN_PX); c <= hi; c++) {
      for (let r = top; r <= bottom; r++) {
        const key = c * CELL_KEY + r;
        const list = this.cells.get(key);
        if (list === undefined) this.cells.set(key, [b]);
        else list.push(b);
      }
    }
  }

  /** Reserves a box that labels must avoid (a glyph, the playhead label), without a bounds check. */
  block(b: Box): void {
    this.add(b);
  }

  /** Whether a box fits the bounds clear of every box placed or blocked, but `except` (one blocked box itself). */
  fits(b: Box, except: Box | null = null): boolean {
    const o = this.bounds;
    if (b.x < o.x || b.y < o.y || b.x + b.w > o.x + o.w || b.y + b.h > o.y + o.h) return false;
    // Called for every candidate of every label, so it allocates nothing. Two boxes within the gap of each other
    // share a cell: each is indexed in the cells it spans widened by the gap.
    const gap = this.gap;
    const top = Math.floor((b.y - gap) / ROW_PX);
    const bottom = Math.floor((b.y + b.h + gap) / ROW_PX);
    for (let c = Math.floor((b.x - gap) / COLUMN_PX), hi = Math.floor((b.x + b.w + gap) / COLUMN_PX); c <= hi; c++) {
      for (let r = top; r <= bottom; r++) {
        const list = this.cells.get(c * CELL_KEY + r);
        if (list === undefined) continue;
        for (const p of list) {
          if (p !== except && overlaps(b, p, gap)) return false;
        }
      }
    }
    return true;
  }

  /**
   * fits for a search over many candidates inside `area`, while nothing is
   * placed: the boxes placed or blocked near the area are looked up once,
   * and the one that ruled out the last candidate is tried first, as
   * neighbouring candidates overlap. A box outside the area is never fitted.
   */
  searcher(area: Box): (b: Box) => boolean {
    const o = this.bounds;
    const gap = this.gap;
    const near = this.near(area);
    return (b: Box) => {
      if (b.x < area.x || b.y < area.y || b.x + b.w > area.x + area.w || b.y + b.h > area.y + area.h) return false;
      if (b.x < o.x || b.y < o.y || b.x + b.w > o.x + o.w || b.y + b.h > o.y + o.h) return false;
      for (let i = 0; i < near.length; i++) {
        const p = near[i];
        if (p === undefined || !overlaps(b, p, gap)) continue;
        // To the front, for the next candidate.
        near[i] = near[0] ?? p;
        near[0] = p;
        return false;
      }
      return true;
    };
  }

  /** The boxes placed or blocked within the gap of `area`, each once: any that overlaps a box inside the area is one. */
  private near(area: Box): Box[] {
    const gap = this.gap;
    const out = new Set<Box>();
    const top = Math.floor((area.y - gap) / ROW_PX);
    const bottom = Math.floor((area.y + area.h + gap) / ROW_PX);
    for (let c = Math.floor((area.x - gap) / COLUMN_PX), hi = Math.floor((area.x + area.w + gap) / COLUMN_PX); c <= hi; c++) {
      for (let r = top; r <= bottom; r++) {
        for (const p of this.cells.get(c * CELL_KEY + r) ?? []) if (overlaps(area, p, gap)) out.add(p);
      }
    }
    return [...out];
  }

  /** Adds a placed box, widened by `apart` on either side. */
  private claim(b: Box): void {
    this.add(this.apart === 0 ? b : { x: b.x - this.apart, y: b.y, w: b.w + 2 * this.apart, h: b.h });
  }

  /** Places the first candidate that fits and returns it, or null when none does. */
  place(candidates: readonly Box[]): Box | null {
    return this.placePreferring(candidates, () => false);
  }

  /**
   * Places the first candidate that fits and is not `avoid`ed, or, when every
   * fitting candidate is avoided, the first that fits. `avoid` marks soft
   * obstacles: lines a label should not sit on but may as a last resort.
   */
  placePreferring(candidates: readonly Box[], avoid: (b: Box) => boolean): Box | null {
    let fallback: Box | null = null;
    for (const c of candidates) {
      if (!this.fits(c)) continue;
      if (!avoid(c)) {
        this.claim(c);
        return c;
      }
      fallback ??= c;
    }
    if (fallback !== null) this.claim(fallback);
    return fallback;
  }

  /** A placer with the same bounds and the boxes placed so far, to try a layout on. */
  clone(): LabelPlacer {
    const c = new LabelPlacer(this.bounds, this.gap, this.apart);
    for (const b of this.placed) c.add(b);
    return c;
  }

  /**
   * Places the first candidate that fits and is not `blocked`, or none.
   * `blocked` is called only for candidates that fit, so a costly test runs
   * on few boxes.
   */
  placeClear(candidates: readonly Box[], blocked: (b: Box) => boolean): Box | null {
    for (const c of candidates) {
      if (this.fits(c) && !blocked(c)) {
        this.claim(c);
        return c;
      }
    }
    return null;
  }

  get count(): number {
    return this.placed.length;
  }
}

/**
 * The last pass over a frame's texts: each in turn is kept unless its box overlaps one kept before it or one of
 * `fixed` (text drawn elsewhere, such as the ruler's), so no two texts drawn overlap whatever the passes before
 * placed. Texts come in priority order, so the lower priority of two that overlap is the one left out.
 */
export function withoutOverlaps<T extends { readonly box: Box }>(texts: readonly T[], fixed: readonly Box[] = []): { kept: T[]; dropped: T[] } {
  const kept: T[] = [];
  const dropped: T[] = [];
  for (const t of texts) {
    if (fixed.some((b) => overlaps(t.box, b)) || kept.some((k) => overlaps(t.box, k.box))) dropped.push(t);
    else kept.push(t);
  }
  return { kept, dropped };
}

/**
 * Moves a box of width w so it lies inside [min, max], keeping it as close to
 * x as possible. A box wider than the range starts at min.
 */
export function clampInto(x: number, w: number, min: number, max: number): number {
  if (w >= max - min) return min;
  return Math.max(min, Math.min(x, max - w));
}

/** A straight line from (x0, y0) to (x1, y1). */
export interface Segment {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

/** How far inside a band's sides an arrow must reach to enter it: one that starts or ends at its edge only touches it. */
export const BAND_INSET_PX = 2;

/**
 * Whether a segment enters a band (a node-down period): passes through it
 * more than BAND_INSET_PX inside its left and right sides. An arrow sent at
 * a restart starts on the band's right edge and is not inside the outage.
 */
export function entersBand(s: Segment, b: Box): boolean {
  if (b.w <= 2 * BAND_INSET_PX) return false;
  return segmentHitsBox(s, { x: b.x + BAND_INSET_PX, y: b.y, w: b.w - 2 * BAND_INSET_PX, h: b.h });
}

/**
 * Whether a segment passes through a box (Liang-Barsky clipping). Label
 * placement calls it for every candidate box against each arrow near it, so
 * it allocates nothing and branches little: the part of the segment inside
 * the box's sides is [t0, t1] of its length, empty when t0 > t1.
 */
export function segmentHitsBox(s: Segment, b: Box): boolean {
  const dx = s.x1 - s.x0;
  const dy = s.y1 - s.y0;
  // How far inside each side the segment's start lies.
  const left = s.x0 - b.x;
  const right = b.x + b.w - s.x0;
  const top = s.y0 - b.y;
  const bottom = b.y + b.h - s.y0;
  // A segment parallel to two sides misses the box when it lies outside either.
  if ((dx === 0 && (left < 0 || right < 0)) || (dy === 0 && (top < 0 || bottom < 0))) return false;
  let t0 = 0;
  let t1 = 1;
  if (dx > 0) {
    t0 = Math.max(t0, left / -dx);
    t1 = Math.min(t1, right / dx);
  } else if (dx < 0) {
    t1 = Math.min(t1, left / -dx);
    t0 = Math.max(t0, right / dx);
  }
  if (dy > 0) {
    t0 = Math.max(t0, top / -dy);
    t1 = Math.min(t1, bottom / dy);
  } else if (dy < 0) {
    t1 = Math.min(t1, top / -dy);
    t0 = Math.max(t0, bottom / dy);
  }
  return !(t0 > t1);
}

/** A numbered badge at a point. */
export interface Badge {
  readonly x: number;
  readonly y: number;
  readonly n: number;
  /** The event the badge numbers, when the badge sits apart from it on a callout row. */
  readonly ax?: number;
  readonly ay?: number;
}

/** How far above its lane a callout row of badges sits, beyond the badge radius. */
const CALLOUT_RISE = 4;
/**
 * Badges keep this gap from each other and from what they must not cover. At 2 px, two badges with a chain arrow
 * between them read as one shape.
 */
export const BADGE_GAP = 4;
/** The longest leader line from a badge's rim to its event. */
export const BADGE_LEADER_MAX = 16;
/** Points closer than this along a lane are one point: their badges fan out around it. */
export const FAN_SPAN = 4;
/** Degrees between badges fanned on their ring: on a ring of 22 px, 60 degrees leave 2 px between halos, 64 leave BADGE_GAP. */
const FAN_STEP_DEG = 64;
/**
 * A wider spread of a fan of two, tried after FAN_STEP_DEG: two badges fanned over a line through their point (the playhead's,
 * at the violation) keep clear of it either side.
 */
const FAN_WIDE_DEG = 80;

/**
 * Every other way to fan two badges on their ring, FAN_PAIR_STEP_DEG apart from -180 (left of the point, at its
 * height) to 0 (right of it), at least FAN_STEP_DEG between them, nearest to above the point first: where a line runs
 * through the point and arrows reach it from one side, the two may sit far apart.
 */
const FAN_PAIR_STEP_DEG = 5;
/** The pairs of angles FAN_PAIR_STEP_DEG apart, worked out when the usual fans have no room. */
function* pairs(): Generator<readonly number[]> {
  const out: number[][] = [];
  for (let a = -180; a <= 0; a += FAN_PAIR_STEP_DEG) {
    for (let b = a + FAN_STEP_DEG; b <= 0; b += FAN_PAIR_STEP_DEG) out.push([a, b]);
  }
  const off = (p: readonly number[]) => p.reduce((s, x) => s + Math.abs(x + 90), 0);
  yield* out.sort((p, q) => off(p) - off(q));
}

/** Where badges may go (layoutBadges): between minY and maxY, clear of the round `badges` already placed (of radius r). */
export interface BadgeBounds {
  readonly minY?: number;
  readonly maxY?: number;
  readonly badges?: readonly { readonly x: number; readonly y: number }[];
  /** Round marks badges keep BADGE_GAP from: a delayed message's clock, the violation's focus ring. */
  readonly discs?: readonly Disc[];
}

/** A round mark: its centre and its outer radius as drawn. */
export interface Disc {
  readonly x: number;
  readonly y: number;
  readonly r: number;
}

/** Whether a badge of outer radius r at (x, y) comes within BADGE_GAP of a disc. */
export function nearDisc(d: Disc, x: number, y: number, r: number): boolean {
  return Math.hypot(d.x - x, d.y - y) < d.r + r + BADGE_GAP;
}

/** A violation's diamond: its centre and its half-diagonal. */
export interface Diamond {
  readonly x: number;
  readonly y: number;
  readonly r: number;
}

/** The distance from (x, y) to a diamond (0 inside it). */
export function diamondDistance(d: Diamond, x: number, y: number): number {
  const ax = Math.abs(x - d.x);
  const ay = Math.abs(y - d.y);
  if (ax + ay <= d.r) return 0;
  // Beyond a vertex the nearest point is the vertex; else it lies on an edge.
  if (ax - ay >= d.r) return Math.hypot(ax - d.r, ay);
  if (ay - ax >= d.r) return Math.hypot(ax, ay - d.r);
  return (ax + ay - d.r) / Math.SQRT2;
}

interface BadgeGroup {
  readonly y: number;
  readonly members: Badge[];
  /** Centre of the row before it is clamped into the plot. */
  centre: number;
}

/**
 * Places round badges of outer radius r (with their halo) for points that
 * are numbered in causal order, BADGE_GAP apart from each other, from the
 * `obstacles`, and from the `diamonds`. A badge alone on its point, clear of
 * them, stays on it. Badges whose points are one point (within FAN_SPAN)
 * fan out on a ring above it, in numeric order left to right, each with a
 * leader at most BADGE_LEADER_MAX long; never below it. All stay inside the
 * band `o` gives and clear of the round badges it lists. Badges whose
 * points sit closer than one badge apart along the lane, or a badge on an
 * obstacle that no ring spot clears, move to a callout row just above the
 * lane (below it, or moved along, when that row meets an obstacle): in
 * numeric order left to right, centred over their points, inside
 * [minX, maxX], each with its point kept as (ax, ay) for a leader line. Rows
 * that would touch merge, so the order holds across them.
 */
export function layoutBadges(points: readonly Badge[], r: number, obstacles: readonly Box[], minX: number, maxX: number, diamonds: readonly Diamond[] = [], o: BadgeBounds = {}): Badge[] {
  const step = 2 * r + BADGE_GAP;
  const box = (x: number, y: number): Box => ({ x: x - r, y: y - r, w: 2 * r, h: 2 * r });
  const inside = (y: number) => y - r >= (o.minY ?? -Infinity) && y + r <= (o.maxY ?? Infinity);
  const free = (x: number, y: number) =>
    inside(y) &&
    !obstacles.some((b) => overlaps(box(x, y), b, BADGE_GAP)) &&
    !(o.badges ?? []).some((b) => Math.hypot(b.x - x, b.y - y) < 2 * r + BADGE_GAP) &&
    !(o.discs ?? []).some((d) => nearDisc(d, x, y, r)) &&
    !diamonds.some((d) => diamondDistance(d, x, y) < r + BADGE_GAP);
  const sorted = [...points].sort((a, b) => a.n - b.n);
  // Group by lane, then merge neighbours closer than one badge.
  const lanes = new Map<number, Badge[]>();
  for (const p of sorted) {
    const l = lanes.get(p.y) ?? [];
    l.push(p);
    lanes.set(p.y, l);
  }
  const out: Badge[] = [];
  for (const [y, lane] of lanes) {
    const byX = [...lane].sort((a, b) => a.x - b.x || a.n - b.n);
    const groups: BadgeGroup[] = [];
    for (const p of byX) {
      const last = groups.at(-1);
      const prev = last?.members.at(-1);
      if (last !== undefined && prev !== undefined && p.x - prev.x < step) last.members.push(p);
      else groups.push({ y, members: [p], centre: p.x });
    }
    for (const g of groups) g.centre = g.members.reduce((s, m) => s + m.x, 0) / g.members.length;
    const callout = (g: BadgeGroup) => g.members.length > 1 || !free(g.members[0]?.x ?? 0, y);
    // Badges of one point fan out around it, clear of each other and of what is already placed.
    const fanned = (g: BadgeGroup): Badge[] | null => {
      const xs = g.members.map((m) => m.x);
      if (Math.max(...xs) - Math.min(...xs) > FAN_SPAN || g.members.length > 6) return null;
      const members = [...g.members].sort((a, b) => a.n - b.n);
      // As far out as the leader allows from the farthest member's point (its rim is r - 1 from its centre).
      const ring = BADGE_LEADER_MAX + r - 1 - Math.max(...xs.map((x) => Math.abs(x - g.centre)));
      const k = members.length;
      // Slots FAN_STEP_DEG apart (so neighbours keep their gap), centred above the point, else turned to either side,
      // never below the lane, where they would hang into the note row; a pair then FAN_WIDE_DEG apart.
      const arcs = (k === 2 ? [FAN_STEP_DEG, FAN_WIDE_DEG] : [FAN_STEP_DEG])
        .flatMap((spread) => [0, 30, -30, 60, -60].map((turn) => Array.from({ length: k }, (_, i) => -90 + turn + (i - (k - 1) / 2) * spread)))
        .filter((a) => a.every((x) => x >= -180 && x <= 0));
      const tries = function* (): Generator<readonly number[]> {
        yield* arcs;
        if (k === 2) yield* pairs();
      };
      for (const angles of tries()) {
        const spots = angles.map((a) => ({ x: g.centre + ring * Math.cos((a * Math.PI) / 180), y: y + ring * Math.sin((a * Math.PI) / 180) }));
        const clear = spots.every((p) => p.x >= minX + r && p.x <= maxX - r && free(p.x, p.y) && !out.some((o) => Math.hypot(o.x - p.x, o.y - p.y) < 2 * r + BADGE_GAP));
        if (!clear) continue;
        // Left to right in numeric order.
        const byX = [...spots].sort((a, b) => a.x - b.x || a.y - b.y);
        return members.map((m, i) => ({ x: byX[i]?.x ?? m.x, y: byX[i]?.y ?? y, n: m.n, ax: m.x, ay: y }));
      }
      return null;
    };
    // Rows of callouts: merge while two rows would overlap.
    const rows: BadgeGroup[] = [];
    for (const g of groups) {
      if (!callout(g)) {
        const m = g.members[0];
        if (m !== undefined) out.push({ x: Math.max(minX + r, Math.min(maxX - r, m.x)), y, n: m.n });
        continue;
      }
      const fan = fanned(g);
      if (fan !== null) {
        out.push(...fan);
        continue;
      }
      rows.push(g);
      for (;;) {
        const b = rows.at(-1);
        const a = rows.at(-2);
        if (a === undefined || b === undefined) break;
        const aRight = a.centre + (a.members.length * step) / 2;
        const bLeft = b.centre - (b.members.length * step) / 2;
        if (aRight + 2 <= bLeft) break;
        rows.splice(-2, 2, merged(a, b));
      }
    }
    for (const row of rows) {
      const members = [...row.members].sort((a, b) => a.n - b.n);
      const width = members.length * step - 2;
      const at = (shift: number) => Math.max(minX, Math.min(maxX - width, row.centre - width / 2 + shift));
      // Above the lane, else below it inside the lanes, moved along as little as keeps every badge clear of the obstacles.
      let left = at(0);
      let ry = y - r - CALLOUT_RISE - r;
      search: for (const rise of [-1, 1]) {
        for (const shift of [0, step, -step, 2 * step, -2 * step, 3 * step, -3 * step]) {
          const l = at(shift);
          const yy = y + rise * (2 * r + CALLOUT_RISE);
          if (members.every((_, i) => free(l + r + i * step, yy))) {
            left = l;
            ry = yy;
            break search;
          }
        }
      }
      members.forEach((m, i) => {
        out.push({ x: left + r + i * step, y: ry, n: m.n, ax: m.x, ay: y });
      });
    }
  }
  return out.sort((a, b) => a.n - b.n);
}

/**
 * Moves each badge that sits on its own point (no leader) but over a line it
 * does not belong to (`crossed`) to the first clear spot around the point,
 * with its point kept as (ax, ay) for a leader line. A spot is clear when no
 * foreign line crosses it, it lies inside `bounds`, and it keeps off every
 * other badge. A badge with no clear spot stays where it is.
 */
export function moveOffLines(badges: readonly Badge[], r: number, crossed: (b: Box, n: number) => boolean, bounds: Box, diamonds: readonly Diamond[] = []): Badge[] {
  const out = [...badges];
  const box = (x: number, y: number): Box => ({ x: x - r, y: y - r, w: 2 * r, h: 2 * r });
  // Around the point, as far as a leader of BADGE_LEADER_MAX reaches (from the badge's drawn rim, r - 1).
  const d = BADGE_LEADER_MAX + r - 1;
  const q = d / Math.SQRT2;
  // Above the point and beside it first; below it last, where it may meet the lane below or the note row.
  const offsets: readonly (readonly [number, number])[] = [
    [0, -d],
    [-q, -q],
    [q, -q],
    [-d, 0],
    [d, 0],
    [0, d],
    [-q, q],
    [q, q],
  ];
  out.forEach((b, i) => {
    if (b.ax !== undefined || !crossed(box(b.x, b.y), b.n)) return;
    for (const [dx, dy] of offsets) {
      const c = box(b.x + dx, b.y + dy);
      if (c.x < bounds.x || c.y < bounds.y || c.x + c.w > bounds.x + bounds.w || c.y + c.h > bounds.y + bounds.h) continue;
      if (crossed(c, b.n) || out.some((o, j) => j !== i && Math.hypot(o.x - b.x - dx, o.y - b.y - dy) < 2 * r + BADGE_GAP)) continue;
      if (diamonds.some((dm) => diamondDistance(dm, b.x + dx, b.y + dy) < r + BADGE_GAP)) continue;
      out[i] = { x: b.x + dx, y: b.y + dy, n: b.n, ax: b.x, ay: b.y };
      return;
    }
  });
  return out;
}

function merged(a: BadgeGroup, b: BadgeGroup): BadgeGroup {
  const members = [...a.members, ...b.members];
  return { y: a.y, members, centre: members.reduce((s, m) => s + m.x, 0) / members.length };
}

/** The point of a box nearest to (x, y): the point itself when it lies inside. */
export function nearestOnBox(b: Box, x: number, y: number): { x: number; y: number } {
  return { x: Math.max(b.x, Math.min(b.x + b.w, x)), y: Math.max(b.y, Math.min(b.y + b.h, y)) };
}

/** The point of a segment nearest to (x, y). */
export function nearestOnSegment(s: Segment, x: number, y: number): { x: number; y: number } {
  const dx = s.x1 - s.x0;
  const dy = s.y1 - s.y0;
  const l2 = dx * dx + dy * dy;
  const f = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((x - s.x0) * dx + (y - s.y0) * dy) / l2));
  return { x: s.x0 + dx * f, y: s.y0 + dy * f };
}

/** A shortest line between a box and a segment: its end on the box, its end on the segment, and its length. */
export interface Gap {
  readonly from: { readonly x: number; readonly y: number };
  readonly to: { readonly x: number; readonly y: number };
  readonly length: number;
}

/**
 * The length of boxToSegment's line, worked out the same way without
 * building it: leader placement measures many boxes and keeps few.
 */
export function boxToSegmentLength(b: Box, s: Segment): number {
  if (segmentHitsBox(s, b)) return 0;
  const right = b.x + b.w;
  const bottom = b.y + b.h;
  const dx = s.x1 - s.x0;
  const dy = s.y1 - s.y0;
  const l2 = dx * dx + dy * dy;
  // The box's corners to the segment, then the segment's ends to the box.
  const corners = Math.min(pointToSegment(s, dx, dy, l2, b.x, b.y), pointToSegment(s, dx, dy, l2, right, b.y), pointToSegment(s, dx, dy, l2, b.x, bottom), pointToSegment(s, dx, dy, l2, right, bottom));
  const ends = Math.min(Math.hypot(Math.max(b.x, Math.min(right, s.x0)) - s.x0, Math.max(b.y, Math.min(bottom, s.y0)) - s.y0), Math.hypot(Math.max(b.x, Math.min(right, s.x1)) - s.x1, Math.max(b.y, Math.min(bottom, s.y1)) - s.y1));
  return Math.min(corners, ends);
}

/** The distance from (x, y) to its nearest point on segment s of extent (dx, dy) and squared length l2 (nearestOnSegment), with the same arithmetic. */
function pointToSegment(s: Segment, dx: number, dy: number, l2: number, x: number, y: number): number {
  const f = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((x - s.x0) * dx + (y - s.y0) * dy) / l2));
  return Math.hypot(s.x0 + dx * f - x, s.y0 + dy * f - y);
}

/**
 * The shortest line from a box to a segment. Both ends are one point, and
 * the length 0, when the segment passes through the box.
 */
export function boxToSegment(b: Box, s: Segment): Gap {
  if (segmentHitsBox(s, b)) {
    const c = nearestOnSegment(s, b.x + b.w / 2, b.y + b.h / 2);
    return { from: c, to: c, length: 0 };
  }
  // The nearest pair has a corner of the box or an end of the segment as one of its ends.
  let best: Gap = { from: { x: 0, y: 0 }, to: { x: 0, y: 0 }, length: Infinity };
  for (const c of [
    { x: b.x, y: b.y },
    { x: b.x + b.w, y: b.y },
    { x: b.x, y: b.y + b.h },
    { x: b.x + b.w, y: b.y + b.h },
  ]) {
    const to = nearestOnSegment(s, c.x, c.y);
    const length = Math.hypot(to.x - c.x, to.y - c.y);
    if (length < best.length) best = { from: c, to, length };
  }
  for (const e of [
    { x: s.x0, y: s.y0 },
    { x: s.x1, y: s.y1 },
  ]) {
    const from = nearestOnBox(b, e.x, e.y);
    const length = Math.hypot(from.x - e.x, from.y - e.y);
    if (length < best.length) best = { from, to: e, length };
  }
  return best;
}

/** Whether two segments cross or touch. */
export function segmentsCross(a: Segment, b: Segment): boolean {
  const side = (s: Segment, x: number, y: number) => (s.x1 - s.x0) * (y - s.y0) - (s.y1 - s.y0) * (x - s.x0);
  const d1 = side(b, a.x0, a.y0);
  const d2 = side(b, a.x1, a.y1);
  const d3 = side(a, b.x0, b.y0);
  const d4 = side(a, b.x1, b.y1);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;
  const within = (s: Segment, x: number, y: number) => x >= Math.min(s.x0, s.x1) && x <= Math.max(s.x0, s.x1) && y >= Math.min(s.y0, s.y1) && y <= Math.max(s.y0, s.y1);
  return (d1 === 0 && within(b, a.x0, a.y0)) || (d2 === 0 && within(b, a.x1, a.y1)) || (d3 === 0 && within(a, b.x0, b.y0)) || (d4 === 0 && within(a, b.x1, b.y1));
}
