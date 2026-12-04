/** An axis-aligned box in CSS pixels. */
export interface Box {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export function overlaps(a: Box, b: Box, gap = 0): boolean {
  return a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;
}

/**
 * Greedy label placement without overlaps. Callers offer candidate boxes in
 * order of preference; the first that fits inside the bounds and clear of
 * every box placed so far wins. Labels are placed in priority order, so the
 * most important ones claim space first.
 */
export class LabelPlacer {
  private readonly placed: Box[] = [];
  private readonly bounds: Box;
  private readonly gap: number;

  constructor(bounds: Box, gap = 2) {
    this.bounds = bounds;
    this.gap = gap;
  }

  /** Reserves a box that labels must avoid (a glyph, the playhead label), without a bounds check. */
  block(b: Box): void {
    this.placed.push(b);
  }

  fits(b: Box): boolean {
    const o = this.bounds;
    if (b.x < o.x || b.y < o.y || b.x + b.w > o.x + o.w || b.y + b.h > o.y + o.h) return false;
    for (const p of this.placed) {
      if (overlaps(b, p, this.gap)) return false;
    }
    return true;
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
        this.placed.push(c);
        return c;
      }
      fallback ??= c;
    }
    if (fallback !== null) this.placed.push(fallback);
    return fallback;
  }

  get count(): number {
    return this.placed.length;
  }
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

/** Whether a segment passes through a box (Liang-Barsky clipping). */
export function segmentHitsBox(s: Segment, b: Box): boolean {
  const dx = s.x1 - s.x0;
  const dy = s.y1 - s.y0;
  let t0 = 0;
  let t1 = 1;
  const edges: readonly [number, number][] = [
    [-dx, s.x0 - b.x],
    [dx, b.x + b.w - s.x0],
    [-dy, s.y0 - b.y],
    [dy, b.y + b.h - s.y0],
  ];
  for (const [p, q] of edges) {
    if (p === 0) {
      if (q < 0) return false;
      continue;
    }
    const r = q / p;
    if (p < 0) t0 = Math.max(t0, r);
    else t1 = Math.min(t1, r);
    if (t0 > t1) return false;
  }
  return true;
}

/** A numbered badge at a point. */
export interface Badge {
  readonly x: number;
  readonly y: number;
  readonly n: number;
}

/**
 * Places round badges of radius r at their points, in order, moving a badge
 * sideways along its lane (rightwards, then leftwards near the edge) until it
 * clears every badge placed before it and every obstacle, and stays inside
 * [minX, maxX]. Badges of events at the same instant then sit side by side.
 */
export function layoutBadges(points: readonly Badge[], r: number, obstacles: readonly Box[], minX: number, maxX: number): Badge[] {
  const out: Badge[] = [];
  const step = 2 * r + 2;
  const box = (x: number, y: number): Box => ({ x: x - r, y: y - r, w: 2 * r, h: 2 * r });
  const clear = (b: Box) => !obstacles.some((o) => overlaps(b, o)) && !out.some((p) => overlaps(b, box(p.x, p.y)));
  for (const p of points) {
    let placed: Badge | null = null;
    for (let k = 0; k < 24 && placed === null; k++) {
      // Rightwards first, so badges of one instant read in order; leftwards only at the right edge.
      const off = (k < 12 ? k : 11 - k) * step;
      const x = p.x + off;
      if (x - r < minX || x + r > maxX) continue;
      if (clear(box(x, p.y))) placed = { x, y: p.y, n: p.n };
    }
    out.push(placed ?? { x: Math.max(minX + r, Math.min(maxX - r, p.x)), y: p.y, n: p.n });
  }
  return out;
}
