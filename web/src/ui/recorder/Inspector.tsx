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
  { id: "ledger", label: "Manifests" },
  { id: "transaction", label: "Transaction" },
  { id: "event", label: "Event" },
  { id: "invariants", label: "Invariants" },
];

export interface InspectorProps {
  readonly session: RecorderSession;
  readonly run: LoadedRun;
  readonly seq: number;
  readonly selectedTxn: bigint | null;
  readonly chainOn: boolean;
  /** Fill the height of its container instead of taking its own. */
  readonly fill?: boolean;
  /**
   * Under a freeze-frame's card: the inspector takes the height the card
   * leaves. Where that is too little to show its panel whole, it gives way to
   * a link to the inspector below the timeline (onBelow), so neither tabs
   * with nothing under them nor a meter cut at the box's foot show.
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
  const txn = props.selectedTxn;
  const ledger = props.session.inspection(props.seq, txn);
  const payment = props.run.models.of(txn);
  const frame = payment?.frameAt(props.seq) ?? null;
  const foldable = props.folded === true;
  // The box's height, and the height the card needs to show the ledger's panel whole (measured while it shows).
  const box = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const room = useRef(Infinity);
  const need = useRef(0);
  const [measured, setBelow] = useState(false);
  const below = foldable && measured;
  const onBelow = props.onBelow;
  // Each measure decides whether the folded card gives way, and tells the view, which then draws the one below.
  useEffect(() => {
    const el = box.current;
    if (!foldable || el === null || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      room.current = el.clientHeight;
      const b = room.current < need.current;
      setBelow(b);
      onBelow?.(b);
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
    };
  }, [foldable, onBelow]);
  useEffect(() => {
    const el = box.current;
    const panel = body.current;
    if (!foldable || below || el === null || panel === null || tab !== "ledger") return;
    // The card's height with its panel unscrolled: the ledger, whose meter, payer, payee and other accounts' button
    // must show whole, sets the measure.
    need.current = el.scrollHeight - panel.clientHeight + panel.scrollHeight;
    const b = room.current < need.current;
    setBelow(b);
    onBelow?.(b);
  }, [foldable, below, tab, props.seq, onBelow]);
  // Below the timeline the card is at least as tall as the departure board beside it and grows with its panel, so the
  // payer, the payee and the other accounts' button never fall under its foot; beside the
  // timeline it fills the column and scrolls under a fade.
  const size = props.fill !== true ? "min-h-[360px] lg:min-h-[32.75rem]" : "min-h-0 flex-1";

  const card = (
    <Card pad="none" id={props.id} className={`flex flex-col ${size}`} aria-label="Inspector">
      {/* Capped beside the timeline, the panel scrolls with its bottom edge faded and a "More below" cue, so rows
          past the edge never read as the end of the ledger. */}
      <Tabs label="Inspector" items={TABS} value={tab} onChange={setTab} panelClassName="flex min-h-0 flex-1 flex-col">
        {(t) => (
          <ScrollFade className="min-h-0 flex-1" data-testid="inspector-scroll" scrollRef={body}>
            <div className="p-4">
            {t === "ledger" && <LedgerTab ledger={ledger} payment={frame?.ledger ?? null} seq={props.seq} selectedTxn={txn} step={payment === null || payment.steps.length === 0 ? null : stepAt(payment.steps, props.seq)} />}
            {t === "transaction" && <TransactionTab run={props.run} payment={payment} seq={props.seq} />}
            {t === "event" && <EventTab session={props.session} run={props.run} seq={props.seq} chainOn={props.chainOn} />}
            {t === "invariants" && <InvariantsTab ledger={ledger} onSeek={(s) => { props.run.controller.seek(s); }} />}
            </div>
          </ScrollFade>
        )}
      </Tabs>
    </Card>
  );
  // Folded, the card sits in a box that takes the height the column has left. Where the ledger does not fit it
  // whole, the box holds a link to the inspector below the timeline instead: tabs with nothing under them read as a
  // ledger that failed to draw, a meter cut at the box's foot as a broken one.
  if (!foldable) return card;
  return (
    <div ref={box} className="flex min-h-0 flex-1 basis-0 flex-col" data-below={below ? "true" : undefined}>
      {below ? (
        <a href={`#${BELOW_ID}`} className="text-sm text-accent underline-offset-2 hover:underline" data-testid="inspector-below-link">
          Manifests and invariants below
        </a>
      ) : (
        card
      )}
    </div>
  );
}
