import type { Aspect } from "../../engine/payment/types.ts";

/**
 * The yard's signal colours (src/ui/tokens.css), the same for an outcome in
 * every view of the recorder: clear for a completed one, caution while in
 * progress, danger for a failed one, reversed for money put back. Text in an
 * aspect sits on the yard's panel or a nameplate, where contrast.test.ts
 * checks it; with no aspect it is plain text.
 */
export const ASPECT_TEXT: Readonly<Record<Aspect, string>> = {
  clear: "var(--yard-clear)",
  caution: "var(--yard-caution)",
  danger: "var(--yard-danger)",
  reversed: "var(--yard-reversed)",
  dark: "var(--text)",
};

/** A signal lamp's colour: its aspect, or unlit before the actor has a record. */
export const ASPECT_LAMP: Readonly<Record<Aspect, string>> = { ...ASPECT_TEXT, dark: "var(--yard-lamp-off)" };
