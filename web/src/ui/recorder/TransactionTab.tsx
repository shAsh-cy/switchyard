import { useId } from "react";
import type { LoadedRun } from "../../engine/session/recorderSession.ts";
import { diagramEdges, diagramNodes } from "../../engine/model/stateDiagram.ts";
import { stateName } from "../../engine/model/describe.ts";
import { accountLabel } from "../../engine/model/ids.ts";
import { formatPaise } from "../../engine/model/units.ts";
import type { PaymentModel } from "../../engine/payment/model.ts";
import { aspectOf } from "../../engine/payment/parts.ts";
import type { Signal as SignalAt, StationAt } from "../../engine/payment/types.ts";
import { formatAxisPoint } from "../../engine/timeline/axis.ts";
import { TextButton } from "../components/index.ts";
import { ASPECT_LAMP, ASPECT_TEXT } from "./signals.ts";
import "./boards.css";

export interface TransactionTabProps {
  readonly run: LoadedRun;
  /** The selected payment's shared model, or null without one. */
  readonly payment: PaymentModel | null;
  /** The event shown: the tab draws the payment's frame in effect there. */
  readonly seq: number;
}

const W = 132;
const H = 30;
const GX = 150;
const GY = 62;

function pos(state: number): { x: number; y: number } {
  const n = diagramNodes.find((d) => d.state === state);
  return { x: 8 + (n?.col ?? 0) * GX, y: 8 + (n?.row ?? 0) * GY };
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
 * with the transitions taken lit and its current state outlined in its
 * aspect.
 */
export function TransactionTab({ run, payment, seq }: TransactionTabProps) {
  const ids = useId();
  if (payment === null) {
    return <p className="text-muted">Select a payment in the transport bar to see its state machine.</p>;
  }
  const frame = payment.frameAt(seq);
  const f = payment.facts;
  if (frame.seq === 0 || f === null) {
    return <p className="text-muted">Txn {payment.txn.toString()} has not appeared yet at this point in the run.</p>;
  }
  const route = frame.route;
  const visited = new Set(route.transitions.map((t) => t.to));
  const taken = new Set(route.taken);
  const current = ASPECT_LAMP[aspectOf(route.state)];
  const arrow = `${ids}-arrow`;
  const arrowOn = `${ids}-arrow-on`;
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
      <div className="board overflow-x-auto">
        <svg
          viewBox={`0 0 ${8 * 2 + GX * 3 + W} ${8 * 2 + GY * 2 + H}`}
          className="w-full min-w-[520px]"
          role="img"
          aria-label={`Switch state machine. Current state ${stateName(route.state)}. Visited: ${[...visited].map(stateName).join(", ") || "none"}.`}
        >
          <defs>
            <marker id={arrow} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0 0 10 5 0 10Z" fill="var(--yard-track-off)" />
            </marker>
            <marker id={arrowOn} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0 0 10 5 0 10Z" fill="var(--yard-track-on)" />
            </marker>
          </defs>
          {diagramEdges.map((e, i) => {
            const a = pos(e.from);
            const b = pos(e.to);
            const on = taken.has(i);
            const x1 = a.x + W / 2;
            const y1 = a.y + H / 2;
            const x2 = b.x + W / 2;
            const y2 = b.y + H / 2;
            // Stop the line at the target box edge.
            const dx = x2 - x1;
            const dy = y2 - y1;
            const k = Math.min(Math.abs(dx) > 0 ? (W / 2) / Math.abs(dx) : Infinity, Math.abs(dy) > 0 ? (H / 2) / Math.abs(dy) : Infinity);
            return (
              <line
                key={`${e.from}-${e.to}`}
                x1={x1 + dx * k}
                y1={y1 + dy * k}
                x2={x2 - dx * k}
                y2={y2 - dy * k}
                stroke={on ? "var(--yard-track-on)" : "var(--yard-track-off)"}
                strokeWidth={on ? 2.5 : 1.5}
                markerEnd={`url(#${on ? arrowOn : arrow})`}
              >
                <title>{e.label}</title>
              </line>
            );
          })}
          {diagramNodes.map((n) => {
            const p = pos(n.state);
            const here = route.state === n.state;
            const seen = visited.has(n.state);
            return (
              <g key={n.state}>
                <rect
                  x={p.x}
                  y={p.y}
                  width={W}
                  height={H}
                  rx={4}
                  fill="var(--yard-plate)"
                  stroke={here ? current : seen ? "var(--yard-track-on)" : "var(--yard-track-off)"}
                  strokeWidth={here ? 3 : seen ? 2 : 1}
                  strokeDasharray={seen || here ? undefined : "4 3"}
                />
                <text
                  x={p.x + W / 2}
                  y={p.y + H / 2 + 4}
                  textAnchor="middle"
                  fontSize="11"
                  fontFamily="var(--font-code)"
                  fontWeight={here ? 700 : 500}
                  fill={here ? ASPECT_TEXT[aspectOf(n.state)] : seen ? "var(--text)" : "var(--text-muted)"}
                >
                  {stateName(n.state)}
                </text>
              </g>
            );
          })}
        </svg>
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
