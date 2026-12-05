import { useEffect, useRef } from "react";
import type { Caption, CaptionTone } from "../../engine/narration/narrate.ts";
import { IconButton, ScrollFade, Shape, TextButton, type Tone } from "../components/index.ts";

const tones: Record<CaptionTone, Tone | null> = {
  info: null,
  fault: "warning",
  outcome: "ok",
  violation: "violation",
};

/** What each caption mark means, said to assistive technology and shown in the legend. */
export const MARK_MEANING: Record<CaptionTone, string | null> = {
  info: null,
  fault: "fault or retry",
  outcome: "outcome",
  violation: "violation",
};

function Mark({ tone }: { readonly tone: CaptionTone }) {
  const t = tones[tone];
  const meaning = MARK_MEANING[tone];
  if (t === null || meaning === null) return <span className="inline-block w-2.5 shrink-0" aria-hidden="true" />;
  return (
    <span className="inline-flex shrink-0" title={meaning}>
      <Shape tone={t} size={10} />
      <span className="sr-only">{meaning}: </span>
    </span>
  );
}

export interface CaptionBarProps {
  readonly captions: readonly Caption[];
  /** Index of the caption in effect at the playhead, -1 before the first. */
  readonly current: number;
  readonly onStep: (i: number) => void;
  readonly txn: bigint | null;
  /**
   * The event at the playhead; when playback has moved past the caption's own
   * event, the caption says it is the last step so far and names its event.
   */
  readonly seq?: number;
}

/**
 * The caption at the playhead, with buttons that step the playhead through
 * the payment's story. Between two steps (for example on another payment's
 * event, with all traffic drawn) the caption is the last step so far and
 * says so with its event number, so it never reads as the event the counter
 * shows. Every event number here is the same sequence number the counter,
 * the ledger, and the inspector show, written "event N".
 */
export function CaptionBar({ captions, current, onStep, txn, seq }: CaptionBarProps) {
  const c = captions[current];
  const n = captions.length;
  return (
    <div className="flex items-center gap-2 rounded-sm bg-surface-2 px-2 py-1.5" data-testid="caption-bar">
      <IconButton
        icon="chevron-left"
        label="Previous step of the story"
        disabled={current <= 0}
        onClick={() => { onStep(current - 1); }}
        data-testid="caption-prev"
      />
      <p className="flex min-h-10 min-w-0 flex-1 items-center gap-2 text-md" aria-live="polite" data-testid="caption">
        {txn === null ? (
          <span className="text-muted">Pick a payment to follow its story step by step.</span>
        ) : c === undefined ? (
          <span className="text-muted">{n > 0 ? `Press play or Next step: ${n} steps in this payment's story.` : "This payment has no recorded steps."}</span>
        ) : (
          <>
            <Mark tone={c.tone} />
            {seq !== undefined && seq !== c.seq && (
              <span className="num shrink-0 self-center text-xs text-muted" data-testid="caption-at">
                last step, event {c.seq}:
              </span>
            )}
            <span className="min-w-0">{c.text}</span>
          </>

        )}
      </p>
      <span className="num hidden text-xs text-muted sm:inline" data-testid="caption-count">
        {n > 0 ? `${Math.max(0, current + 1)} / ${n}` : ""}
      </span>
      <IconButton
        icon="chevron-right"
        label="Next step of the story"
        disabled={current >= n - 1}
        onClick={() => { onStep(current + 1); }}
        data-testid="caption-next"
      />
    </div>
  );
}

export interface NarrationListProps {
  readonly captions: readonly Caption[];
  readonly current: number;
  readonly onStep: (i: number) => void;
}

/** Every caption of the payment as an ordered list; each item moves the playhead to its event. */
export function NarrationList({ captions, current, onStep }: NarrationListProps) {
  const scrollRef = useRef<HTMLDivElement>(null);

  // Keep the current step in view inside the list, without scrolling the page.
  useEffect(() => {
    const box = scrollRef.current;
    const item = box?.querySelector<HTMLElement>("[aria-current='step']");
    if (box === null || item === null || item === undefined) return;
    const top = item.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
    if (top < box.scrollTop || top + item.offsetHeight > box.scrollTop + box.clientHeight) {
      // Scroll to the start of a whole step, so no half line sits under the summary.
      const want = top - box.clientHeight / 3;
      let snap = 0;
      for (const li of box.querySelectorAll<HTMLElement>("li")) {
        if (li.offsetTop > want) break;
        snap = li.offsetTop;
      }
      box.scrollTop = snap;
    }
  }, [current]);

  if (captions.length === 0) return <p className="text-sm text-muted">No payment selected.</p>;
  return (
    <ScrollFade className="flex-1" scrollRef={scrollRef}>
      <ol className="space-y-0.5 text-sm" data-testid="narration">
        {captions.map((c, i) => (
          <li
            key={c.seq}
            aria-current={i === current ? "step" : undefined}
            className={`flex gap-2 rounded-sm px-2 py-1 ${i === current ? "bg-accent-bg" : ""} ${i > current ? "text-muted" : ""}`}
          >
            <span className="num w-6 shrink-0 text-right text-xs leading-5 text-muted">{i + 1}</span>
            <span className="mt-1"><Mark tone={c.tone} /></span>
            <span className="min-w-0 flex-1">{c.text}</span>
            <TextButton aria-label={`Go to step ${i + 1}, event ${c.seq}`} onClick={() => { onStep(i); }}>
              <span className="num whitespace-nowrap text-xs">event {c.seq}</span>
            </TextButton>
          </li>
        ))}
      </ol>
    </ScrollFade>
  );

}
