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
}

/** Tabbed inspector of the state at one event. */
export function Inspector(props: InspectorProps) {
  const [tab, setTab] = useState<Tab>("ledger");
  const state = props.session.stateAt(props.seq);

  return (
    <Card pad="none" className={`flex flex-col ${props.fill === true ? "min-h-0 flex-1" : "min-h-[360px] lg:h-[32.75rem]"}`} aria-label="Inspector">
      <Tabs label="Inspector" items={TABS} value={tab} onChange={setTab} panelClassName="flex-1 overflow-auto p-4">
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
}
