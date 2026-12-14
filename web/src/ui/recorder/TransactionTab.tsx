import type { LoadedRun } from "../../engine/session/recorderSession.ts";
import type { ReplayState } from "../../engine/state/replay.ts";
import { diagramEdges, diagramNodes } from "../../engine/model/stateDiagram.ts";
import { stateName } from "../../engine/model/describe.ts";
import { accountLabel, nodeName } from "../../engine/model/ids.ts";
import { formatPaise } from "../../engine/model/units.ts";
import { aspectOf } from "../../engine/payment/parts.ts";
import { formatAxisPoint } from "../../engine/timeline/axis.ts";
import { TextButton } from "../components/index.ts";
import { ASPECT_LAMP, ASPECT_TEXT } from "./signals.ts";
import "./boards.css";

export interface TransactionTabProps {
  readonly run: LoadedRun;
  readonly state: ReplayState;
  readonly txn: bigint | null;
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
function Signal({ name, state, testId }: { readonly name: string; readonly state: number; readonly testId?: string }) {
  const aspect = aspectOf(state);
  return (
    <li className="flex items-center gap-2">
      <span className="board-plate min-w-0 flex-1 truncate rounded-sm px-2 py-0.5 font-sans text-xs">{name}</span>
      <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" className="shrink-0">
        <circle cx="5" cy="5" r="4" fill={ASPECT_LAMP[aspect]} />
      </svg>
      <span className="w-40 shrink-0" style={{ color: ASPECT_TEXT[aspect] }} data-testid={testId}>
        {stateName(state)}
      </span>
    </li>
  );
}

/**
 * The selected payment's signals and the switch's route, as the yard shows
 * them: each actor's state on a nameplate in its signal colour, and the
 * switch's state machine with the transitions taken lit and its current
 * state outlined in its aspect.
 */
export function TransactionTab({ run, state, txn }: TransactionTabProps) {
  if (txn === null) {
    return <p className="text-muted">Select a payment in the transport bar to see its state machine.</p>;
  }
  const t = state.txns.get(txn);
  if (t === undefined) {
    return <p className="text-muted">Txn {txn.toString()} has not appeared yet at this point in the run.</p>;
  }
  const d = run.decoder;
  const visited = new Set(t.transitions.map((s) => d.stateTo(s)));
  const taken = new Set(t.transitions.map((s) => `${d.stateFrom(s)}>${d.stateTo(s)}`));
  const current = ASPECT_LAMP[aspectOf(t.switchState)];
  return (
    <div className="space-y-3">
      <dl className="num grid grid-cols-[auto_1fr] gap-x-4 gap-y-0.5 text-xs">
        <dt className="text-muted">Txn</dt>
        <dd>{txn.toString()}</dd>
        <dt className="text-muted">Amount</dt>
        <dd className="whitespace-nowrap">{formatPaise(t.amount)}{"\u00a0"}INR</dd>
        <dt className="text-muted">Payer</dt>
        <dd>{t.payer === 0n ? "unknown" : accountLabel(t.payer)}</dd>
        <dt className="text-muted">Payee</dt>
        <dd>{t.payee === 0n ? "unknown" : accountLabel(t.payee)}</dd>
      </dl>
      <ul className="board num space-y-1 p-2 text-xs" aria-label="Signals of the payment">
        <Signal name="switch" state={t.switchState} testId="switch-state" />
        <Signal name={`${t.remitter === 0 ? "payer bank" : nodeName(t.remitter)}, debit side`} state={t.debitState} />
        <Signal name={`${t.beneficiary === 0 ? "payee bank" : nodeName(t.beneficiary)}, credit side`} state={t.creditState} />
        <Signal name="psp" state={t.pspState} />
      </ul>
      <div className="board overflow-x-auto">
        <svg
          viewBox={`0 0 ${8 * 2 + GX * 3 + W} ${8 * 2 + GY * 2 + H}`}
          className="w-full min-w-[520px]"
          role="img"
          aria-label={`Switch state machine. Current state ${stateName(t.switchState)}. Visited: ${[...visited].map(stateName).join(", ") || "none"}.`}
        >
          <defs>
            <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0 0 10 5 0 10Z" fill="var(--yard-track-off)" />
            </marker>
            <marker id="arrow-on" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0 0 10 5 0 10Z" fill="var(--yard-track-on)" />
            </marker>
          </defs>
          {diagramEdges.map((e) => {
            const a = pos(e.from);
            const b = pos(e.to);
            const on = taken.has(`${e.from}>${e.to}`);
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
                markerEnd={on ? "url(#arrow-on)" : "url(#arrow)"}
              >
                <title>{e.label}</title>
              </line>
            );
          })}
          {diagramNodes.map((n) => {
            const p = pos(n.state);
            const here = t.switchState === n.state;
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
        {t.transitions.map((s) => (
          <li key={s}>
            <TextButton
              onClick={() => {
                run.controller.seek(s);
              }}
            >
              event {s}
            </TextButton>{" "}
            <span className="text-muted">{formatAxisPoint(d.timeNs(s), run.model.endNs)}</span> {stateName(d.stateFrom(s))} to {stateName(d.stateTo(s))}
          </li>
        ))}
      </ol>
    </div>
  );
}
