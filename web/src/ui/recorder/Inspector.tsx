import { useState } from "react";
import type { LoadedRun, RecorderSession } from "../../engine/session/recorderSession.ts";
import { Card, Tabs, type TabItem } from "../components/index.ts";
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
  readonly chainOn: boolean;
  /** Fill the height of its container instead of taking its own. */
  readonly fill?: boolean;
  /**
   * Under a freeze-frame's card: the inspector takes the height the card
   * leaves, and is its tabs alone when that is too little to read a panel
   * (.ui-fold), so the card keeps the height it needs.
   */
  readonly folded?: boolean;
}

/** Tabbed inspector of the state at one event. */
export function Inspector(props: InspectorProps) {
  const [tab, setTab] = useState<Tab>("ledger");
  const [unfolded, setUnfolded] = useState(false);
  const state = props.session.stateAt(props.seq);
  const foldable = props.folded === true;
  const folded = foldable && !unfolded;
  // Choosing a tab opens the panel even where the column has no room left for it; choosing it again folds it.
  const choose = (t: Tab) => {
    if (foldable) setUnfolded(t !== tab || !unfolded);
    setTab(t);
  };
  const size = props.fill !== true ? "min-h-[360px] lg:h-[32.75rem]" : !foldable ? "min-h-0 flex-1" : "ui-fold-card";

  const card = (
    <Card pad="none" className={`flex flex-col ${size}`} aria-label="Inspector" data-folded={folded ? "true" : undefined}>
      <Tabs label="Inspector" items={TABS} value={tab} onChange={choose} panelClassName="min-h-0 flex-1 overflow-auto p-4">
        {(t) => (
          <>
            {t === "ledger" && <LedgerTab run={props.run} state={state} seq={props.seq} selectedTxn={props.selectedTxn} />}
            {t === "transaction" && <TransactionTab run={props.run} state={state} txn={props.selectedTxn} />}
            {t === "event" && <EventTab session={props.session} run={props.run} seq={props.seq} chainOn={props.chainOn} />}
            {t === "invariants" && <InvariantsTab run={props.run} state={state} />}
          </>
        )}
      </Tabs>
    </Card>
  );
  // Folded, the card sits in a box that takes the height the column has left, and is as tall as its tabs when that
  // box is too short to read a panel in, so the card never stretches around a hidden panel: a bordered box with
  // tabs and nothing under them read as a ledger that failed to draw (design review 8, finding 1).
  if (!foldable) return card;
  return <div className={folded ? "ui-fold flex-1 basis-0" : "flex min-h-[12rem] flex-1 basis-0 flex-col"}>{card}</div>;
}
