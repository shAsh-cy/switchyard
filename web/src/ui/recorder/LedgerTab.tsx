import { AccountKind } from "../../gen/constants.ts";
import type { LoadedRun } from "../../engine/session/recorderSession.ts";
import { conservation, ledgerRows } from "../../engine/state/ledgerView.ts";
import type { ReplayState } from "../../engine/state/replay.ts";
import { formatDelta, formatPaise } from "../../engine/model/units.ts";
import { Status, type Tone } from "../common/Status.tsx";

export interface LedgerTabProps {
  readonly run: LoadedRun;
  readonly state: ReplayState;
  readonly seq: number;
  readonly selectedTxn: bigint | null;
}

const meterText: Record<string, [Tone, string]> = {
  balanced: ["ok", "Balanced"],
  "in-flight": ["warn", "Payments in flight"],
  unbalanced: ["bad", "Money not conserved"],
};

export function LedgerTab({ run, state, seq, selectedTxn }: LedgerTabProps) {
  const rows = ledgerRows(state, run.decoder, seq, selectedTxn);
  const c = conservation(state);
  const s = c.summary;
  const [tone, label] = meterText[c.status] ?? ["neutral", c.status];
  // The meter spans plus or minus the largest payment amount seen, so one
  // payment's worth of drift fills half of it.
  let ref = 0n;
  for (const t of state.txns.values()) if (t.amount > ref) ref = t.amount;
  const scale = ref > 0n ? Math.max(-1, Math.min(1, Number((s.customerDrift * 1000n) / ref) / 1000)) : 0;
  return (
    <div className="space-y-4">
      <div>
        <h3 className="mb-1 text-sm font-semibold">Conservation</h3>
        <p data-testid="conservation">
          <Status tone={tone}>{label}</Status>
          {c.openPayments > 0 && <span className="ml-2 text-dim">{c.openPayments} open</span>}
        </p>
        <div
          className="relative mt-2 h-2 rounded bg-surface-2"
          role="meter"
          aria-label="Customer money plus holds compared with the initial total"
          aria-valuemin={-100}
          aria-valuemax={100}
          aria-valuenow={Math.round(scale * 100)}
          aria-valuetext={`${formatDelta(s.customerDrift)} INR`}
        >
          <div className="absolute inset-y-0 left-1/2 w-px bg-[var(--text-dim)]" />
          <div
            className="absolute inset-y-0 rounded"
            style={{
              background: tone === "bad" ? "var(--bad)" : tone === "warn" ? "var(--warn)" : "var(--ok)",
              left: s.customerDrift < 0n ? `${50 - Math.min(50, Math.abs(scale) * 50 + 1)}%` : "50%",
              width: `${Math.min(50, Math.abs(scale) * 50 + 1)}%`,
            }}
          />
        </div>
        <dl className="num mt-2 grid grid-cols-[1fr_auto] gap-x-4 gap-y-0.5 text-xs">
          <dt className="text-dim">Initial total</dt>
          <dd className="text-right">{formatPaise(s.initial)}</dd>
          <dt className="text-dim">Customer money + holds, minus initial</dt>
          <dd className="text-right">{formatDelta(s.customerDrift)}</dd>
          <dt className="text-dim">Payables + receivables</dt>
          <dd className="text-right">{formatDelta(s.settlementGap)}</dd>
          <dt className="text-dim">Trial balance, all banks (I1)</dt>
          <dd className="text-right">{formatPaise(s.trialBalance)}</dd>
        </dl>
        <p className="mt-1 text-xs text-dim">Both differences return to zero once every payment is terminal (I7).</p>
      </div>
      <table className="num w-full text-xs">
        <caption className="sr-only">Balances after event {seq}, in INR</caption>
        <thead>
          <tr className="text-left text-dim">
            <th scope="col" className="py-1 font-semibold">Account</th>
            <th scope="col" className="py-1 text-right font-semibold">Balance</th>
            <th scope="col" className="py-1 text-right font-semibold">Change</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.account.toString()} className={r.delta !== 0n ? "bg-surface-2" : ""}>
              <th scope="row" className={`py-0.5 text-left font-normal ${r.inTxn ? "text-text" : "text-dim"}`}>
                {r.label}
                {r.kind !== AccountKind.KindCustomer && <span className="sr-only"> (internal)</span>}
              </th>
              <td className="py-0.5 text-right">{formatPaise(r.balance)}</td>
              <td className="py-0.5 text-right" style={{ color: r.delta > 0n ? "var(--ok)" : r.delta < 0n ? "var(--bad)" : undefined }}>
                {r.delta === 0n ? "" : formatDelta(r.delta)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
