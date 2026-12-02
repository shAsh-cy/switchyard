import { useRef, useState, type KeyboardEvent } from "react";
import type { LoadedRun, RecorderSession } from "../../engine/session/recorderSession.ts";
import { LedgerTab } from "./LedgerTab.tsx";
import { TransactionTab } from "./TransactionTab.tsx";
import { EventTab } from "./EventTab.tsx";
import { InvariantsTab } from "./InvariantsTab.tsx";

const TABS = ["Ledger", "Transaction", "Event", "Invariants"] as const;
type Tab = (typeof TABS)[number];

export interface InspectorProps {
  readonly session: RecorderSession;
  readonly run: LoadedRun;
  readonly seq: number;
  readonly selectedTxn: bigint | null;
  readonly chainOn: boolean;
}

/** Tabbed inspector (WAI-ARIA tabs pattern: arrow keys move between tabs). */
export function Inspector(props: InspectorProps) {
  const [tab, setTab] = useState<Tab>("Ledger");
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const state = props.session.stateAt(props.seq);

  const onKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    const i = TABS.indexOf(tab);
    let next = i;
    if (e.key === "ArrowRight") next = (i + 1) % TABS.length;
    else if (e.key === "ArrowLeft") next = (i + TABS.length - 1) % TABS.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = TABS.length - 1;
    else return;
    e.preventDefault();
    e.stopPropagation();
    const t = TABS[next];
    if (t !== undefined) setTab(t);
    refs.current[next]?.focus();
  };

  return (
    <section className="panel flex min-h-[360px] flex-col" aria-label="Inspector">
      <div role="tablist" aria-label="Inspector" className="flex overflow-x-auto border-b border-border">
        {TABS.map((t, i) => (
          <button
            key={t}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="tab"
            id={`tab-${t}`}
            aria-selected={tab === t}
            aria-controls={`panel-${t}`}
            tabIndex={tab === t ? 0 : -1}
            onKeyDown={onKey}
            className="tab"
            onClick={() => {
              setTab(t);
            }}
          >
            {t}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`} className="flex-1 overflow-auto p-3">
        {tab === "Ledger" && <LedgerTab run={props.run} state={state} seq={props.seq} selectedTxn={props.selectedTxn} />}
        {tab === "Transaction" && <TransactionTab run={props.run} state={state} txn={props.selectedTxn} />}
        {tab === "Event" && <EventTab session={props.session} run={props.run} seq={props.seq} chainOn={props.chainOn} />}
        {tab === "Invariants" && <InvariantsTab run={props.run} state={state} />}
      </div>
    </section>
  );
}
