import { cloneElement, useEffect, useId, useLayoutEffect, useRef, useState, type FocusEvent, type PointerEvent, type ReactElement, type ReactNode } from "react";

/** The props Tooltip sets on its trigger; the trigger's own handlers still run. */
interface TriggerProps {
  "aria-describedby"?: string;
  onPointerEnter?: (e: PointerEvent<HTMLElement>) => void;
  onPointerLeave?: (e: PointerEvent<HTMLElement>) => void;
  onPointerDown?: (e: PointerEvent<HTMLElement>) => void;
  onFocus?: (e: FocusEvent<HTMLElement>) => void;
  onBlur?: (e: FocusEvent<HTMLElement>) => void;
}

export interface TooltipProps {
  /** What the tooltip says. */
  readonly content: ReactNode;
  /** One focusable element: the trigger. */
  readonly children: ReactElement<TriggerProps>;
  readonly placement?: "top" | "bottom";
  /**
   * Link the tooltip to the trigger with aria-describedby. Turn it off when
   * the tooltip only repeats the trigger's accessible name, as IconButton does.
   */
  readonly describe?: boolean;
  /** Hover delay in milliseconds before the tooltip shows; keyboard focus shows it at once. */
  readonly delay?: number;
}

const EDGE = 8;

/**
 * A tooltip for a control (WAI-ARIA tooltip pattern). It shows on hover
 * after a short delay and at once on keyboard focus, hides on pointer leave,
 * press, and blur, and Escape dismisses it without moving focus (WCAG
 * 1.4.13). The tooltip element stays in the DOM while hidden, so the
 * description is always available to assistive technology.
 */
export function Tooltip({ content, children, placement = "top", describe = true, delay = 400 }: TooltipProps) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [shift, setShift] = useState(0);
  const timer = useRef<number | null>(null);
  const tipRef = useRef<HTMLSpanElement>(null);

  const clear = () => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
  };
  const show = (wait: number) => {
    clear();
    if (wait <= 0) setOpen(true);
    else
      timer.current = window.setTimeout(() => {
        setOpen(true);
      }, wait);
  };
  const hide = () => {
    clear();
    setOpen(false);
  };

  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );

  // Escape dismisses a hover tooltip even when focus is elsewhere.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  // Keep the tooltip inside the viewport horizontally.
  useLayoutEffect(() => {
    const el = tipRef.current;
    if (!open || el === null) {
      setShift(0);
      return;
    }
    const r = el.getBoundingClientRect();
    const w = document.documentElement.clientWidth;
    if (r.left < EDGE) setShift(EDGE - r.left);
    else if (w > 0 && r.right > w - EDGE) setShift(w - EDGE - r.right);
  }, [open]);

  const own = children.props;
  const trigger = cloneElement(children, {
    "aria-describedby": describe ? id : own["aria-describedby"],
    onPointerEnter: (e: PointerEvent<HTMLElement>) => {
      own.onPointerEnter?.(e);
      if (e.pointerType !== "touch") show(delay);
    },
    onPointerLeave: (e: PointerEvent<HTMLElement>) => {
      own.onPointerLeave?.(e);
      hide();
    },
    onPointerDown: (e: PointerEvent<HTMLElement>) => {
      own.onPointerDown?.(e);
      hide();
    },
    onFocus: (e: FocusEvent<HTMLElement>) => {
      own.onFocus?.(e);
      if (focusVisible(e.currentTarget)) show(0);
    },
    onBlur: (e: FocusEvent<HTMLElement>) => {
      own.onBlur?.(e);
      hide();
    },
  });

  return (
    <span className="ui-tooltip-anchor">
      {trigger}
      <span
        ref={tipRef}
        id={id}
        role="tooltip"
        className="ui-tooltip"
        data-placement={placement}
        hidden={!open}
        style={shift === 0 ? undefined : { marginLeft: shift }}
      >
        {content}
      </span>
    </span>
  );
}

function focusVisible(el: Element): boolean {
  try {
    return el.matches(":focus-visible");
  } catch {
    return true;
  }
}
