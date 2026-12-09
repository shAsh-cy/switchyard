import { useEffect, useRef, useState } from "react";
import type { LoadedRun, RecorderSession } from "../../engine/session/recorderSession.ts";
import { stepAt } from "../../engine/narration/position.ts";
import { Card, ScrollFade, Tabs, type TabItem } from "../components/index.ts";
import { LedgerTab } from "./LedgerTab.tsx";
import { TransactionTab } from "./TransactionTab.tsx";
import { EventTab } from "./EventTab.tsx";
import { InvariantsTab } from "./InvariantsTab.tsx";

type Tab = "ledger" | "transaction" | "event" | "invariants";

const TABS: readonly TabItem<Tab>[] = [
  { id: "ledger", label: "Ledger" },
  { id: "transaction", label: "Transaction" },
  { id: "event", label: "Event" },
  { id: "invariants", label: "Invariants" },
];

export interface InspectorProps {
  readonly session: RecorderSession;
  readonly run: LoadedRun;
  readonly seq: number;
  readonly selectedTxn: bigint | null;
  /** The events of the selected payment's story steps, so the ledger's heading names the step with the event. */
  readonly storySteps?: readonly number[];
  readonly chainOn: boolean;
  /** Fill the height of its container instead of taking its own. */
  readonly fill?: boolean;
  /**
   * Under a freeze-frame's card: the inspector takes the height the card
   * leaves. Where that is too little to show its panel whole, it gives way to
   * a link to the inspector below the timeline (onBelow), so neither tabs
   * with nothing under them nor a meter cut at the box's foot show (design
   * review 9, H8).
   */
  readonly folded?: boolean;
  /** Told whether the folded inspector has given way: the view then draws one below, with BELOW_ID. */
  readonly onBelow?: (below: boolean) => void;
  /** The element id of this inspector, for the link to it. */
  readonly id?: string;
}

/** The id of the inspector below the timeline that a folded one links to. */
export const BELOW_ID = "inspector-below";

/** Tabbed inspector of the state at one event. */
export function Inspector(props: InspectorProps) {
  const [tab, setTab] = useState<Tab>("ledger");
  const state = props.session.stateAt(props.seq);
  const foldable = props.folded === true;
  // The box's height, and the height the card needs to show the ledger's panel whole (measured while it shows).
  const box = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState(Infinity);
  const [need, setNeed] = useState(0);
  useEffect(() => {
    const el = box.current;
    if (!foldable || el === null || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      setRoom(el.clientHeight);
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
    };
  }, [foldable]);
  const below = foldable && room < need;
  useEffect(() => {
    const el = box.current;
    if (!foldable || below || el === null) return;
    const body = el.querySelector<HTMLElement>("[role='tabpanel'] .ui-scroll-fade-body");
    // The card's height with its panel unscrolled: the ledger, whose meter, payer, payee and other accounts' button
    // must show whole (design review 9, H8; review 11, K6), sets the measure.
    if (body !== null && tab === "ledger") setNeed(el.scrollHeight - body.clientHeight + body.scrollHeight);
  }, [foldable, below, tab, room, props.seq]);
  const onBelow = props.onBelow;
  useEffect(() => {
    onBelow?.(below);
  }, [below, onBelow]);
  // Below the timeline the card is at least as tall as the event table beside it and grows with its panel, so the
  // payer, the payee and the other accounts' button never fall under its foot (design review 11, K6); beside the
  // timeline it fills the column and scrolls under a fade.
  const size = props.fill !== true ? "min-h-[360px] lg:min-h-[32.75rem]" : "min-h-0 flex-1";

  const card = (
    <Card pad="none" id={props.id} className={`flex flex-col ${size}`} aria-label="Inspector">
      {/* Capped beside the timeline, the panel scrolls with its bottom edge faded and a "More below" cue, so rows
          past the edge never read as the end of the ledger (design review 11, K6). */}
      <Tabs label="Inspector" items={TABS} value={tab} onChange={setTab} panelClassName="flex min-h-0 flex-1 flex-col">
        {(t) => (
          <ScrollFade className="min-h-0 flex-1" data-testid="inspector-scroll">
            <div className="p-4">
            {t === "ledger" && <LedgerTab run={props.run} state={state} seq={props.seq} selectedTxn={props.selectedTxn} step={props.storySteps === undefined || props.storySteps.length === 0 ? null : stepAt(props.storySteps, props.seq)} />}
            {t === "transaction" && <TransactionTab run={props.run} state={state} txn={props.selectedTxn} />}
            {t === "event" && <EventTab session={props.session} run={props.run} seq={props.seq} chainOn={props.chainOn} />}
            {t === "invariants" && <InvariantsTab run={props.run} state={state} />}
            </div>
          </ScrollFade>
        )}
      </Tabs>
    </Card>
  );
  // Folded, the card sits in a box that takes the height the column has left. Where the ledger does not fit it
  // whole, the box holds a link to the inspector below the timeline instead: tabs with nothing under them read as a
  // ledger that failed to draw (design review 8, finding 1), a meter cut at the box's foot as a broken one (review 9).
  if (!foldable) return card;
  return (
    <div ref={box} className="flex min-h-0 flex-1 basis-0 flex-col" data-below={below ? "true" : undefined}>
      {below ? (
        <a href={`#${BELOW_ID}`} className="text-sm text-accent underline-offset-2 hover:underline" data-testid="inspector-below-link">
          Ledger and invariants below
        </a>
      ) : (
        card
      )}
    </div>
  );
}
