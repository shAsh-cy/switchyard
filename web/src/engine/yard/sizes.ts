/**
 * The yard's widths, in CSS pixels, at the screens the recorder is checked
 * at: the yard card's inner width at 1366x768 and 1440x900, a 768 px
 * tablet, and a 390 px phone, as measured in Chromium. The geometry gives
 * the height. The layout tests draw every frame of every bundled story at
 * each of them.
 */
export const YARD_SIZES = [
  { name: "1366", width: 892 },
  { name: "1440", width: 966 },
  { name: "768", width: 710 },
  { name: "390", width: 340 },
] as const;
