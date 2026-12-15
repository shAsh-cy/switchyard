import type { LoadedRun } from "../../engine/session/recorderSession.ts";
import { stateName } from "../../engine/model/describe.ts";
import { transitionKey } from "../../engine/model/transitionStories.ts";
import { accountLabel } from "../../engine/model/ids.ts";
import { formatPaise } from "../../engine/model/units.ts";
import type { PaymentModel } from "../../engine/payment/model.ts";
import type { Signal as SignalAt, StationAt } from "../../engine/payment/types.ts";
import { formatAxisPoint } from "../../engine/timeline/axis.ts";
import { TextButton } from "../components/index.ts";
import { StateDiagram } from "../how/StateDiagram.tsx";
import { ASPECT_LAMP, ASPECT_TEXT } from "./signals.ts";
import "./boards.css";

export interface TransactionTabProps {
  readonly run: LoadedRun;
  /** The selected payment's shared model, or null without one. */
  readonly payment: PaymentModel | null;
  /** The event shown: the tab draws the payment's frame in effect there. */
  readonly seq: number;
}

/** One actor's nameplate: its name, its signal lamp, and its state in the lamp's colour. */
function Signal({ name, signal }: { readonly name: string; readonly signal: SignalAt }) {
  const aspect = signal.aspect;
  return (
    <li className="flex items-center gap-2">
      <span className="board-plate min-w-0 flex-1 truncate rounded-sm px-2 py-0.5 font-sans text-xs">{name}</span>
      <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" className="shrink-0">
        <circle cx="5" cy="5" r="4" fill={ASPECT_LAMP[aspect]} />
      </svg>
      <span className="w-40 shrink-0" style={{ color: ASPECT_TEXT[aspect] }} data-testid={signal.side === "switch" ? "switch-state" : undefined}>
        {signal.name}
      </span>
    </li>
  );
}

/** "switch", "bank1, debit side": the actor a signal belongs to, and its side at a bank. */
function signalName(st: StationAt, sig: SignalAt): string {
  return sig.side === "debit" || sig.side === "credit" ? `${st.station.name}, ${sig.side} side` : st.station.name;
}

/**
 * The selected payment's signals and the switch's route, as the yard shows
 * them, from the payment's frame in effect at the event shown: each actor's
 * state on a nameplate in its signal colour, and the switch's state machine
 * (the one drawing of it, StateDiagram) with the transitions taken lit, the
 * states visited drawn whole, and the current state outlined.
 */
export function TransactionTab({ run, payment, seq }: TransactionTabProps) {
  if (payment === null) {
    return <p className="text-muted">Select a payment in the transport bar to see its state machine.</p>;
  }
  const frame = payment.frameAt(seq);
  const f = payment.facts;
  if (frame.seq === 0 || f === null) {
    return <p className="text-muted">Txn {payment.txn.toString()} has not appeared yet at this point in the run.</p>;
  }
  const route = frame.route;
  const visited = new Set([route.state, ...route.transitions.flatMap((t) => [t.from, t.to])]);
  const lit = new Set(route.transitions.map((t) => transitionKey(t.from, t.to)));
  const signals = frame.stations.flatMap((st) => st.signals.map((sig) => ({ key: `${String(st.station.node)}-${sig.side}`, name: signalName(st, sig), sig })));
  return (
    <div className="space-y-3">
      <dl className="num grid grid-cols-[auto_1fr] gap-x-4 gap-y-0.5 text-xs">
        <dt className="text-muted">Txn</dt>
        <dd>{payment.txn.toString()}</dd>
        <dt className="text-muted">Amount</dt>
        <dd className="whitespace-nowrap">{formatPaise(f.amount)}{"\u00a0"}INR</dd>
        <dt className="text-muted">Payer</dt>
        <dd>{accountLabel(f.payer)}</dd>
        <dt className="text-muted">Payee</dt>
        <dd>{accountLabel(f.payee)}</dd>
      </dl>
      <ul className="board num space-y-1 p-2 text-xs" aria-label="Signals of the payment">
        {signals.map((x) => <Signal key={x.key} name={x.name} signal={x.sig} />)}
      </ul>
      <div className="board p-2">
        <StateDiagram
          label={`Switch state machine of txn ${payment.txn.toString()}. Current state ${stateName(route.state)}. Visited: ${[...visited].map(stateName).join(", ")}.`}
          testId="payment-state-machine"
          lit={lit}
          current={route.state}
          visited={visited}
        />
      </div>
      <ol className="num space-y-0.5 text-xs">
        {route.transitions.map((t) => (
          <li key={t.seq}>
            <TextButton
              onClick={() => {
                run.controller.seek(t.seq);
              }}
            >
              event {t.seq}
            </TextButton>{" "}
            <span className="text-muted">{formatAxisPoint(run.decoder.timeNs(t.seq), run.model.endNs)}</span> {stateName(t.from)} to {stateName(t.to)}
          </li>
        ))}
      </ol>
    </div>
  );
}
