export type Action =
  | "toggle"
  | "step-back"
  | "step-forward"
  | "payment-back"
  | "payment-forward"
  | "focus-seed"
  | "help"
  | "zoom-in"
  | "zoom-out";

export interface KeyLike {
  readonly key: string;
  readonly shiftKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  readonly target: EventTarget | null;
}

export const SHORTCUTS: readonly { keys: string; does: string }[] = [
  { keys: "Space", does: "Play or pause" },
  { keys: "Left / Right", does: "Step one event" },
  { keys: "Shift + Left / Right", does: "Jump between events of the selected payment" },
  { keys: "+ / -", does: "Zoom the timeline" },
  { keys: "/", does: "Focus the seed field" },
  { keys: "?", does: "Show this sheet" },
];

function element(t: EventTarget | null): HTMLElement | null {
  return t !== null && typeof (t as Partial<HTMLElement>).tagName === "string" ? (t as HTMLElement) : null;
}

/** A range input: a slider, which moves on the arrow keys and does nothing on Space. */
function isRange(el: HTMLElement): boolean {
  return el.tagName === "INPUT" && el.getAttribute("type") === "range";
}

function takesText(el: HTMLElement | null): boolean {
  if (el === null) return false;
  const tag = el.tagName;
  return (tag === "INPUT" && !isRange(el)) || tag === "SELECT" || tag === "TEXTAREA" || el.isContentEditable;
}

// Buttons activate on Space; tabs also use the arrow keys. A slider moves on the arrow keys only, so Space on the
// playhead plays or pauses, as it does anywhere else.
function handlesKeys(el: HTMLElement | null, key: string): boolean {
  if (el === null) return false;
  const role = el.getAttribute("role");
  if (role === "slider" || isRange(el)) return key.startsWith("Arrow");
  if (role === "tab") return key === " " || key.startsWith("Arrow");
  return key === " " && (el.tagName === "BUTTON" || el.tagName === "SUMMARY" || el.tagName === "A");
}

/** Maps a key press to a recorder action, or null to leave it alone. */
export function shortcutFor(e: KeyLike): Action | null {
  if (e.ctrlKey || e.metaKey || e.altKey) return null;
  const el = element(e.target);
  if (takesText(el)) return null;
  if (e.key === "?") return "help";
  if (handlesKeys(el, e.key)) return null;
  switch (e.key) {
    case " ":
      return "toggle";
    case "ArrowLeft":
      return e.shiftKey ? "payment-back" : "step-back";
    case "ArrowRight":
      return e.shiftKey ? "payment-forward" : "step-forward";
    case "/":
      return "focus-seed";
    case "+":
    case "=":
      return "zoom-in";
    case "-":
      return "zoom-out";
    default:
      return null;
  }
}
