import { useEffect, useRef } from "react";
import type { StoryInfo } from "../../fixtures/catalog.ts";
import { Button, IconButton } from "../components/index.ts";

export interface StoryPickerProps {
  readonly stories: readonly StoryInfo[];
  readonly firstRun: boolean;
  readonly current: string | null;
  readonly onPick: (s: StoryInfo) => void;
  readonly onDismiss: () => void;
}

/** Where the stories scroll in one row (below Tailwind's sm breakpoint). */
const PHONE_ROW = "(max-width: 639.98px)";
/** Room left of the current story when the row scrolls to it, so the previous one peeks in. */
const STRIP_LEAD = 24;

/**
 * A compact strip of the bundled stories, one button each, built from the
 * fixture catalogue so it works for any number of stories. The current
 * story's summary is shown beside its narration.
 */
export function StoryPicker({ stories, firstRun, current, onPick, onDismiss }: StoryPickerProps) {
  const listRef = useRef<HTMLOListElement>(null);
  // On a phone the row scrolls sideways: bring the current story's button into view on load and when it changes, by
  // scrolling the row alone, so the page neither scrolls nor shifts (design review 8, finding 12). After paint, and
  // only on a phone, so a desktop's first frame does no extra layout.
  useEffect(() => {
    const list = listRef.current;
    if (list === null || current === null || !window.matchMedia(PHONE_ROW).matches) return;
    const i = stories.findIndex((s) => s.id === current);
    const item = list.children[i];
    if (!(item instanceof HTMLElement)) return;
    const left = item.getBoundingClientRect().left - list.getBoundingClientRect().left + list.scrollLeft;
    const right = left + item.offsetWidth;
    if (left < list.scrollLeft || right > list.scrollLeft + list.clientWidth) list.scrollLeft = Math.max(0, left - STRIP_LEAD);
  }, [current, stories]);
  return (
    <nav aria-label="Recorded stories" className="min-w-0 max-w-full space-y-1" data-testid="stories">
      {/* On phones the stories scroll sideways in one row, so the timeline stays near the top. */}
      <div className="flex min-w-0 items-center gap-2 sm:flex-wrap">
        <span className="ui-label mb-0 shrink-0">Stories</span>
        <ol ref={listRef} className="ui-hscroll-sm flex min-w-0 flex-1 gap-2 pb-1 sm:flex-wrap sm:pb-0" data-testid="story-list">
          {stories.map((s, i) => (
            <li key={s.id} className="min-w-0 shrink-0 sm:shrink">

              <Button
                size="sm"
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
            list?.scrollBy({ left: list.clientWidth * 0.8, behavior: "smooth" });
          }}
          data-testid="stories-more"
        />
      </div>

      {firstRun ? (
        <p className="flex flex-wrap items-center gap-x-2 text-sm text-muted" data-testid="first-run">
          <span>
            Each story is a run recorded from the simulator and bundled with the page. Follow one payment between the
            PSP, the switch, and the banks, step by step.
          </span>
          <Button variant="ghost" size="sm" icon="close" onClick={onDismiss}>Dismiss</Button>
        </p>
      ) : null}
    </nav>
  );
}
