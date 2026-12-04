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
    for (const c of candidates) {
      if (this.fits(c)) {
        this.placed.push(c);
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
 * Moves a box of width w so it lies inside [min, max], keeping it as close to
 * x as possible. A box wider than the range starts at min.
 */
export function clampInto(x: number, w: number, min: number, max: number): number {
  if (w >= max - min) return min;
  return Math.max(min, Math.min(x, max - w));
}
