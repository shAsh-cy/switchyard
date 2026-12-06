/**
 * Heights of a virtual list's rows, numbered 1 to count: each row is
 * `estimate` pixels high until it is measured. A Fenwick tree keeps the
 * offsets, so finding a row's top or the row at a scroll offset takes
 * O(log n) even after any number of rows have been measured. The event
 * table uses it to wrap its text instead of cutting it, with only the
 * rows in view in the DOM (design review 10, J8).
 */
export class RowHeights {
  readonly count: number;
  private readonly heights: Float64Array;
  private readonly tree: Float64Array;

  constructor(count: number, estimate: number) {
    this.count = Math.max(0, count);
    this.heights = new Float64Array(this.count + 1).fill(estimate);
    this.heights[0] = 0;
    this.tree = new Float64Array(this.count + 1);
    for (let i = 1; i <= this.count; i++) {
      this.tree[i] = (this.tree[i] ?? 0) + estimate;
      const parent = i + (i & -i);
      if (parent <= this.count) this.tree[parent] = (this.tree[parent] ?? 0) + (this.tree[i] ?? 0);
    }
  }

  /** The height of row i. */
  height(i: number): number {
    return this.heights[i] ?? 0;
  }

  /** Records row i's measured height; reports whether it changed. */
  set(i: number, px: number): boolean {
    if (i < 1 || i > this.count) return false;
    const delta = px - (this.heights[i] ?? 0);
    if (delta === 0) return false;
    this.heights[i] = px;
    for (let j = i; j <= this.count; j += j & -j) this.tree[j] = (this.tree[j] ?? 0) + delta;
    return true;
  }

  /** The offset of row i's top: the heights of rows 1 to i - 1. Row count + 1's top is the total height. */
  top(i: number): number {
    let sum = 0;
    for (let j = Math.min(this.count, i - 1); j > 0; j -= j & -j) sum += this.tree[j] ?? 0;
    return sum;
  }

  /** The height of every row. */
  total(): number {
    return this.top(this.count + 1);
  }

  /** The row at offset y: the first row whose bottom is below y, clamped to 1 to count. */
  rowAt(y: number): number {
    if (this.count === 0) return 1;
    let pos = 0;
    let rest = y;
    let step = 1;
    while (step * 2 <= this.count) step *= 2;
    for (; step > 0; step >>= 1) {
      const next = pos + step;
      const h = this.tree[next] ?? 0;
      if (next <= this.count && h <= rest) {
        pos = next;
        rest -= h;
      }
    }
    return Math.max(1, Math.min(this.count, pos + 1));
  }
}
