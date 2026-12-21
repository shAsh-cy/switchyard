/**
 * The train graph's horizontal geometry: the lane-label gutter and the time plot beside it, for a canvas width. The
 * view fits its window to the plot with these; the renderer (renderer.ts), loaded once the graph first draws, lays out
 * with the same.
 */

/** Room right of the plot. */
export const RIGHT_PAD = 12;
/** Below this canvas width (a phone) the graph is a compact overview. */
export const NARROW = 560;
/** The gutter of a desktop canvas: lane names and roles. */
const GUTTER = 116;
/** The gutter of a narrow canvas: the accent bar, and a name and a role of six characters each at 11 px. */
const NARROW_GUTTER = 56;

/**
 * Width of the lane-label gutter for a canvas width. On a narrow canvas (a
 * phone) the gutter holds an accent bar, the node's name, and its role in
 * six characters under it, so the plot keeps at least 270 of a 338 px canvas.
 */
export function gutterFor(width: number): number {
  return width < NARROW ? NARROW_GUTTER : GUTTER;
}

/** Width of the time plot for a canvas width: what a viewport must span. */
export function plotWidthFor(width: number): number {
  return Math.max(1, width - gutterFor(width) - RIGHT_PAD);
}
