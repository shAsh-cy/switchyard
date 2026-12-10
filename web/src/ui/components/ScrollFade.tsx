import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { Icon } from "./Icon.tsx";

export interface ScrollFadeProps {
  readonly children: ReactNode;
  /** Layout classes for the outer box (its height, flex sizing). */
  readonly className?: string;
  /** Receives the scrolling element, for callers that scroll it themselves. */
  readonly scrollRef?: RefObject<HTMLDivElement | null>;
  readonly "data-testid"?: string;
}

/** Whether a scrolling box has content below its visible part, with a pixel of slack for rounding. */
export function hasMoreBelow(el: { readonly scrollTop: number; readonly clientHeight: number; readonly scrollHeight: number }): boolean {
  return el.scrollTop + el.clientHeight < el.scrollHeight - 1;
}

/**
 * A scrolling box with a "More below" cue in a strip under it, never over it,
 * while there is content further down, so a cut-off line never looks like
 * the end and no row or control of the content is covered; it fades its top
 * edge while content is scrolled away above.
 * The fade and the strip match --fade-bg (the card surface by default).
 */
export function ScrollFade({ children, className, scrollRef, "data-testid": testId }: ScrollFadeProps) {
  const own = useRef<HTMLDivElement | null>(null);
  const [more, setMore] = useState(false);
  const [above, setAbove] = useState(false);

  useEffect(() => {
    const el = own.current;
    if (el === null) return;
    const check = () => {
      setMore(hasMoreBelow(el));
      setAbove(el.scrollTop > 1);
    };
    check();
    el.addEventListener("scroll", check, { passive: true });
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(check);
    ro?.observe(el);
    if (el.firstElementChild !== null) ro?.observe(el.firstElementChild);
    return () => {
      el.removeEventListener("scroll", check);
      ro?.disconnect();
    };
  }, []);

  return (
    <div className={["ui-scroll-fade", className ?? ""].join(" ")} data-testid={testId}>
      <div
        ref={(el) => {
          own.current = el;
          if (scrollRef !== undefined) scrollRef.current = el;
        }}
        className="ui-scroll-fade-body"
      >
        <div>{children}</div>
      </div>
      <div className="ui-scroll-fade-top" hidden={!above} aria-hidden="true" data-testid="more-above" />
      <div className="ui-scroll-fade-cue" hidden={!more} aria-hidden="true" data-testid="more-below">
        <Icon name="chevron-down" size={12} />
        More below
      </div>
    </div>
  );
}
