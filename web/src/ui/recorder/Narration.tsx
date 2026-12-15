import { useEffect, useRef, useState } from "react";
import type { Caption, CaptionTone } from "../../engine/payment/captions.ts";
import { flowWindow, FLOW_STEPS, stepAt, stepCounter } from "../../engine/narration/position.ts";
import { Button, IconButton, ScrollFade, Shape, TextButton, type Tone } from "../components/index.ts";


/** Each caption's mark: its shape's tone and what it means, said to assistive technology; plain progress has none. */
const MARKS: Readonly<Record<CaptionTone, { readonly tone: Tone; readonly meaning: string } | null>> = {
  info: null,
  fault: { tone: "warning", meaning: "fault or retry" },
  outcome: { tone: "ok", meaning: "outcome" },
  violation: { tone: "violation", meaning: "violation" },
};

function Mark({ tone }: { readonly tone: CaptionTone }) {
  const m = MARKS[tone];
  if (m === null) return <span className="inline-block w-2.5 shrink-0" aria-hidden="true" />;
  return (
    <span className="inline-flex shrink-0" title={m.meaning}>
      <Shape tone={m.tone} size={10} />
      <span className="sr-only">{m.meaning}: </span>
    </span>
  );
}

export interface CaptionBarProps {
  readonly captions: readonly Caption[];
  /** Index of the caption in effect at the playhead, -1 before the first. */
  readonly current: number;
  readonly onStep: (i: number) => void;
  readonly txn: bigint | null;
  /** The event at the playhead; past the caption's own event, the caption is muted. */
  readonly seq?: number;
  /** A phone's caption, between the step list and the transport: smaller text, so most captions take two lines. */
  readonly small?: boolean;
  /**
   * Opens or closes the payment's ordered step list, shown as a button beside the caption ("All steps"), so the list
   * is reachable from the caption on every screen; absent where the list is on screen already (a phone's).
   */
  readonly onAllSteps?: () => void;
  /** Whether that list is open, and its element id. */
  readonly allStepsOpen?: boolean;
  readonly allStepsId?: string;
}

/**
 * The caption at the playhead in body type, with the story step's counter
 * ("step 2 of 30", in the numbering of the position readout under the
 * timeline) and the buttons that step the playhead through the payment's
 * story beside it. The caption names no event. Between two story steps it
 * shows the last step in the muted text colour, so it reads as the story so
 * far rather than as the event at the playhead. It is not a live region:
 * the recorder's session says a step when playback pauses on it or the
 * reader steps to it, so playing does not talk over itself.
 */
export function CaptionBar({ captions, current, onStep, txn, seq, small = false, onAllSteps, allStepsOpen = false, allStepsId }: CaptionBarProps) {
  const c = captions[current];
  const n = captions.length;
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-sm bg-surface-2 px-2 py-1.5" data-testid="caption-bar">
      <p className={`flex min-h-10 min-w-0 flex-1 basis-64 items-center gap-2 ${small ? "text-sm" : "text-base"}`} data-testid="caption">
        {txn === null ? (
          <span className="text-muted">Pick a payment to follow its story step by step.</span>
        ) : c === undefined ? (
          <span className="text-muted">{n > 0 ? `Press play or Next story step: ${n} story steps in this payment.` : "This payment has no recorded story steps."}</span>
        ) : (
          <>
            <Mark tone={c.tone} />
            <span className={`min-w-0 ${seq !== undefined && seq !== c.seq ? "text-muted" : ""}`} data-lagging={seq !== undefined && seq !== c.seq ? "true" : undefined}>
              {c.text}
            </span>
          </>
        )}
      </p>
      <div className="flex shrink-0 items-center gap-1">
        {txn !== null && n > 0 && (
          <span className="num mr-1 text-xs whitespace-nowrap text-muted" data-testid="caption-counter">
            {stepCounter(stepAt(captions.map((x) => x.seq), seq ?? c?.seq ?? 0))}
          </span>
        )}
        <IconButton
          icon="chevron-left"
          label="Previous story step"
          disabled={current <= 0}
          onClick={() => { onStep(current - 1); }}
          data-testid="caption-prev"
        />
        <IconButton
          icon="chevron-right"
          label="Next story step"
          disabled={current >= n - 1}
          onClick={() => { onStep(current + 1); }}
          data-testid="caption-next"
        />
        {onAllSteps !== undefined && n > 0 && (
          <Button size="sm" variant="ghost" icon={allStepsOpen ? "chevron-up" : "chevron-down"} aria-expanded={allStepsOpen} aria-controls={allStepsId} onClick={onAllSteps} data-testid="all-steps">
            All steps
          </Button>
        )}
      </div>
    </div>
  );
}

export interface NarrationListProps {
  /** The payment the steps tell, or null without one. */
  readonly txn: bigint | null;
  readonly captions: readonly Caption[];
  readonly current: number;
  readonly onStep: (i: number) => void;
  /**
   * For phones: the list flows in the page instead of scrolling inside it,
   * showing the steps around the current one until the reader asks for all.
   */
  readonly flow?: boolean;
}

/** Every caption of the payment as an ordered list; each item moves the playhead to its event. */
export function NarrationList({ txn, captions, current, onStep, flow = false }: NarrationListProps) {
  const [all, setAll] = useState(false);
  if (flow) {
    const [from, to] = all ? [0, captions.length] : flowWindow(current, captions.length);
    const hidden = captions.length - (to - from);
    return (
      <div className="space-y-1">
        <Steps txn={txn} captions={captions} current={current} onStep={onStep} from={from} to={to} />
        {(hidden > 0 || all) && captions.length > FLOW_STEPS && (
          <TextButton onClick={() => { setAll(!all); }} data-testid="narration-all">
            {all ? "Show the steps around the playhead" : `Show all ${String(captions.length)} steps`}
          </TextButton>
        )}
      </div>
    );
  }
  return <ScrolledSteps txn={txn} captions={captions} current={current} onStep={onStep} />;
}

function Steps({ txn, captions, current, onStep, from = 0, to = captions.length }: NarrationListProps & { readonly from?: number; readonly to?: number }) {
  if (captions.length === 0) return <p className="text-sm text-muted">{txn === null ? "No payment selected." : "This payment has no recorded story steps."}</p>;
  return (
    <ol className="space-y-0.5 text-sm" data-testid="narration" start={from + 1}>
      {captions.slice(from, to).map((c, k) => {
        const i = from + k;
        return (
          <li key={c.seq} aria-current={i === current ? "step" : undefined} className={`rounded-sm ${i === current ? "bg-accent-bg" : ""} ${i > current ? "text-muted" : ""}`}>
            {/* The whole step is the target: a tap anywhere on it moves the playhead to its event. */}
            <TextButton variant="row" onClick={() => { onStep(i); }} data-testid={`narration-step-${String(i + 1)}`}>
              <span className="num w-6 shrink-0 text-right text-xs leading-5 text-muted">{i + 1}</span>
              <span className="mt-1"><Mark tone={c.tone} /></span>
              <span className="min-w-0 flex-1">{c.text}</span>
              <span className="num text-xs leading-5 whitespace-nowrap text-accent">event {c.seq}</span>
            </TextButton>
          </li>
        );
      })}
    </ol>
  );
}

function ScrolledSteps({ txn, captions, current, onStep }: NarrationListProps) {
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

  return (
    <ScrollFade className="flex-1" scrollRef={scrollRef}>
      <Steps txn={txn} captions={captions} current={current} onStep={onStep} />
    </ScrollFade>
  );
}
