import { useEffect, useRef } from "react";
import type { StoryInfo } from "../../fixtures/catalog.ts";
import { Button, IconButton } from "../components/index.ts";

export interface StoryPickerProps {
  readonly stories: readonly StoryInfo[];
  /** Shows the first visit's note under the strip (FirstRunNote). */
  readonly firstRun: boolean;
  readonly current: string | null;
  readonly onPick: (s: StoryInfo) => void;
  readonly onDismiss: () => void;
  /** Under prefers-reduced-motion the row jumps to the next stories instead of scrolling smoothly. */
  readonly reduced: boolean;
}

/** A story with an injected bug and its run without the bug, one click apart. */
export interface StoryPair {
  /** Whether the run shown is the story's, with its bug. */
  readonly withBug: boolean;
  /** "M05, cancel without tombstone". */
  readonly bug: string;
  readonly onSwitch: () => void;
  /** Why the other run cannot be shown now (the simulator failed to load), or null. */
  readonly unavailable: string | null;
}

/** How much of the row "More stories" scrolls on, so the next story's start shows at the left. */
const MORE_SHARE = 0.8;
/** Where the stories scroll in one row (below Tailwind's sm breakpoint). */
const PHONE_ROW = "(max-width: 639.98px)";

/**
 * A compact strip of the bundled stories, one button each, built from the
 * fixture catalogue so it works for any number of stories. The current
 * story's summary is shown beside its narration.
 */
export function StoryPicker({ stories, firstRun, current, onPick, onDismiss, reduced }: StoryPickerProps) {
  const listRef = useRef<HTMLOListElement>(null);
  // On a phone the row scrolls sideways: bring the current story's button into view on load and when it changes, by
  // scrolling the row alone, so the page neither scrolls nor shifts. After paint, and
  // only on a phone, so a desktop's first frame does no extra layout.
  useEffect(() => {
    const list = listRef.current;
    if (list === null || typeof window.matchMedia !== "function") return;
    const phone = window.matchMedia(PHONE_ROW);
    // Room after the last story (--strip-end, read only below 640 px), so every story, the last included, can snap to
    // the left edge: the strip never stops with a story cut there ("mmit and send").
    // Measured again when the strip or the last story changes size, as when the web fonts arrive.
    const room = () => {
      const last = list.lastElementChild;
      if (!phone.matches || !(last instanceof HTMLElement)) return;
      const gap = parseFloat(getComputedStyle(list).columnGap) || 0;
      list.style.setProperty("--strip-end", `${String(Math.max(0, list.clientWidth - last.offsetWidth - gap))}px`);
    };
    // Every position is read before --strip-end is written, so placing the strip lays the page out once, not twice.
    const place = () => {
      if (!phone.matches) return;
      const item = current === null ? undefined : list.children[stories.findIndex((s) => s.id === current)];
      let scrollTo: number | null = null;
      if (item instanceof HTMLElement) {
        const left = item.getBoundingClientRect().left - list.getBoundingClientRect().left + list.scrollLeft;
        const right = left + item.offsetWidth;
        if (left < list.scrollLeft || right > list.scrollLeft + list.clientWidth) scrollTo = Math.max(0, left);
      }
      room();
      if (scrollTo !== null) list.scrollLeft = scrollTo;
    };
    place();
    phone.addEventListener("change", place);
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(room);
    ro?.observe(list);
    if (list.lastElementChild !== null) ro?.observe(list.lastElementChild);
    return () => {
      phone.removeEventListener("change", place);
      ro?.disconnect();
    };
  }, [current, stories]);
  return (
    <nav aria-label="Recorded stories" className="min-w-0 max-w-full space-y-1" data-testid="stories">
      {/* On phones the stories scroll sideways in one row, so the timeline stays near the top. */}
      <div className="flex min-w-0 items-center gap-2 sm:flex-wrap">
        {/* On a phone the strip takes the row whole, so the longest title fits a 390 px screen;
            the nav names the strip for assistive technology. */}
        <span className="ui-label mb-0 shrink-0 max-sm:hidden">Stories</span>
        <ol ref={listRef} className="ui-hscroll-sm flex min-w-0 flex-1 gap-2 pb-1 sm:flex-wrap sm:pb-0" data-testid="story-list">
          {stories.map((s, i) => (
            <li key={s.id} className="max-w-full min-w-0 shrink-0 sm:shrink">

              <Button
                size="sm"
                className="max-w-full"
                aria-pressed={current === s.id}
                title={s.summary}
                onClick={() => {
                  onPick(s);
                }}
              >
                <span className="num text-muted">{i + 1}</span>
                <span className="truncate">{s.title}</span>
              </Button>
            </li>
          ))}
        </ol>
        {/* On a phone the row is cut at the right edge; this says there are more and shows the next one. */}
        <IconButton
          size="sm"
          icon="chevron-right"
          label="More stories"
          className="shrink-0 sm:hidden"
          onClick={() => {
            const list = listRef.current;
            list?.scrollBy({ left: list.clientWidth * MORE_SHARE, behavior: reduced ? "auto" : "smooth" });
          }}
          data-testid="stories-more"
        />
      </div>

      {firstRun ? <FirstRunNote onDismiss={onDismiss} /> : null}
    </nav>
  );
}

/** What the stories are, on a first visit, until dismissed: under the strip, or on a phone under the yard. */
export function FirstRunNote({ onDismiss }: { readonly onDismiss: () => void }) {
  return (
    <p className="flex flex-wrap items-center gap-x-2 text-sm text-muted" data-testid="first-run">
      <span>
        Each story is a run recorded from the simulator and bundled with the page. Follow one payment between the
        PSP, the switch, and the banks, step by step.
      </span>
      <Button variant="ghost" size="sm" icon="close" onClick={onDismiss}>Dismiss</Button>
    </p>
  );
}

/**
 * The run shown and the same run with its bug turned the other way, one
 * click apart: on the caught bug's story, the run without the bug; on that
 * run, the way back.
 */
export function StoryPairLine({ pair }: { readonly pair: StoryPair }) {
  return (
    <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted" data-testid="story-pair">
      <span>{pair.withBug ? `This run injects ${pair.bug}.` : `The caught bug's seed, faults, and workload, with no bug injected (${pair.bug} off).`}</span>
      <Button size="sm" icon={pair.withBug ? "play" : "step-back"} disabled={pair.unavailable !== null} onClick={pair.onSwitch} data-testid="story-pair-switch">
        {pair.withBug ? "Same run without the bug" : "Back to the bug"}
      </Button>
      {pair.unavailable !== null && <span>{pair.unavailable}</span>}
    </p>
  );
}
