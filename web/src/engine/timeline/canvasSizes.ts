/**
 * The timeline canvas sizes, in CSS pixels, the recorder lays out at the screens the design reviews capture: at
 * 1366x768 and 1440x900 after the first visit, and on a first visit, when the stories' introduction pushes the
 * timeline down; and at 390x844, where the canvas is a compact overview under the payment's ordered step list and
 * labels the narrated step alone. The timeline's height follows the screen only, not the story, the traffic mode,
 * the freeze-frame, or the legend (RecorderView), so these are every size a reviewer meets there. The layout tests
 * draw every story at each of them, and the e2e captures check that each canvas they show is one of them.
 */
export const CANVAS_SIZES = [
  { name: "1366", screen: { width: 1366, height: 768 }, firstVisit: false, width: 890, height: 302 },
  { name: "1366 first visit", screen: { width: 1366, height: 768 }, firstVisit: true, width: 890, height: 270 },
  { name: "390", screen: { width: 390, height: 844 }, firstVisit: false, width: 338, height: 278 },
  { name: "1440", screen: { width: 1440, height: 900 }, firstVisit: false, width: 964, height: 374 },
  { name: "1440 first visit", screen: { width: 1440, height: 900 }, firstVisit: true, width: 964, height: 342 },
] as const;

export type CanvasSize = (typeof CANVAS_SIZES)[number];
