import { useState } from "react";
import { AccountKind } from "../../gen/constants.ts";
import type { LoadedRun } from "../../engine/session/recorderSession.ts";
import { conservation, ledgerRows, paymentLedger, type AccountRole } from "../../engine/state/ledgerView.ts";
import type { ReplayState } from "../../engine/state/replay.ts";
import { invariantName } from "../../engine/model/describe.ts";
import { formatDelta, formatPaise } from "../../engine/model/units.ts";
import { Button, Card, Status, type Tone } from "../components/index.ts";

export interface LedgerTabProps {
  readonly run: LoadedRun;
  readonly state: ReplayState;
  readonly seq: number;
  readonly selectedTxn: bigint | null;
}

const meterText: Record<string, [Tone, string]> = {
  balanced: ["ok", "Balanced"],
  "in-flight": ["warning", "Payments in flight"],
  unbalanced: ["violation", "Money not conserved"],
};

const roleText: Record<AccountRole, string> = {
  payer: "payer",
  payee: "payee",
  holds: "holds",
  payable: "settlement payable",
  receivable: "settlement receivable",
};

function deltaColor(d: bigint): string | undefined {
  return d > 0n ? "var(--ok)" : d < 0n ? "var(--violation)" : undefined;
}

export function LedgerTab({ run, state, seq, selectedTxn }: LedgerTabProps) {
  const [showAll, setShowAll] = useState(false);
  const payment = selectedTxn === null ? null : paymentLedger(state, run.decoder, run.index.eventsOf(selectedTxn), seq, selectedTxn);
  const mine = new Set(payment?.map((r) => r.account) ?? []);
  const rest = ledgerRows(state, run.decoder, seq, selectedTxn).filter((r) => !mine.has(r.account));
  const expanded = payment === null || showAll;
  return (
    <div className="space-y-4">
      <Conservation state={state} />
      {payment !== null && selectedTxn !== null && (
        <table className="num w-full text-sm" data-testid="payment-ledger">
          <caption className="mb-1 text-left font-sans text-sm font-semibold">
            Accounts of txn {selectedTxn.toString()} after event {seq}
          </caption>
          <thead>
            <tr className="text-left text-xs text-muted">
              <th scope="col" className="py-1 font-semibold">Account</th>
              <th scope="col" className="hidden py-1 font-semibold sm:table-cell">Role</th>
              <th scope="col" className="py-1 text-right font-semibold">Balance</th>
              <th scope="col" className="py-1 text-right font-semibold" title="Moved by this payment so far">Change</th>
            </tr>
          </thead>
          <tbody>
            {payment.map((r) => (
              <tr key={r.role} className={r.touched ? "bg-accent-bg" : ""} aria-current={r.touched ? "true" : undefined}>
                <th scope="row" className="py-0.5 pr-2 text-left font-normal">{r.label}<span className="block font-sans text-xs text-muted sm:hidden">{roleText[r.role]}</span></th>
                <td className="hidden py-0.5 pr-2 font-sans text-muted sm:table-cell">{roleText[r.role]}</td>
                <td className="py-0.5 text-right">{formatPaise(r.balance)}</td>
                <td className="py-0.5 text-right" style={{ color: deltaColor(r.change) }}>{formatDelta(r.change)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div>
        {payment !== null && (
          <Button size="sm" variant="ghost" icon={showAll ? "chevron-up" : "chevron-down"} aria-expanded={showAll} aria-controls="other-accounts" onClick={() => { setShowAll(!showAll); }}>
            {showAll ? "Hide" : "Show"} the other {rest.length} accounts
          </Button>
        )}
        {expanded && (
          <table id="other-accounts" className="num mt-1 w-full text-xs">
            <caption className="sr-only">Balances after event {seq}, in INR</caption>
            <thead>
              <tr className="text-left text-muted">
                <th scope="col" className="py-1 font-semibold">Account</th>
                <th scope="col" className="py-1 text-right font-semibold">Balance</th>
                <th scope="col" className="py-1 text-right font-semibold">Change at this event</th>
              </tr>
            </thead>
            <tbody>
              {rest.map((r) => (
                <tr key={r.account.toString()} className={r.delta !== 0n ? "bg-surface-2" : ""}>
                  <th scope="row" className="py-0.5 text-left font-normal text-muted">
                    {r.label}
                    {r.kind !== AccountKind.KindCustomer && <span className="sr-only"> (internal)</span>}
                  </th>
                  <td className="py-0.5 text-right">{formatPaise(r.balance)}</td>
                  <td className="py-0.5 text-right" style={{ color: deltaColor(r.delta) }}>{formatDelta(r.delta)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

/** The conservation meter. An imbalance turns the whole block into a violation callout. */
function Conservation({ state }: { readonly state: ReplayState }) {
  const c = conservation(state);
  const s = c.summary;
  const [tone, label] = meterText[c.status] ?? ["muted", c.status];
  const bad = c.status === "unbalanced";
  // The meter spans plus or minus the largest payment amount seen, so one
  // payment's worth of drift fills half of it.
  let ref = 0n;
  for (const t of state.txns.values()) if (t.amount > ref) ref = t.amount;
  const scale = ref > 0n ? Math.max(-1, Math.min(1, Number((s.customerDrift * 1000n) / ref) / 1000)) : 0;
  const broken = state.violations.at(-1);
  const alarm = bad || broken !== undefined;
  const body = (
    <>
      <h3 className="mb-1 text-sm font-semibold">Conservation</h3>
      <p data-testid="conservation" className={bad ? "text-md" : ""}>
        <Status tone={tone}>{label}</Status>
        {bad && <span className="num ml-2 font-semibold text-violation">{formatDelta(s.customerDrift)} INR</span>}
        {c.openPayments > 0 && <span className="ml-2 text-muted">{c.openPayments} open</span>}
      </p>
      {broken !== undefined && (
        <p className="mt-1 text-sm font-semibold text-violation" data-testid="ledger-violation">
          The checker recorded {invariantName(broken.invariant)} broken at event <span className="num">{broken.seq}</span>
          {broken.amount !== 0n && <>: <span className="num">{formatPaise(broken.amount)}</span> INR</>}.
        </p>
      )}
      <div
        className={`relative mt-2 rounded bg-surface-2 ${bad ? "h-3" : "h-2"}`}
        role="meter"
        aria-label="Customer money plus holds compared with the initial total"
        aria-valuemin={-100}
        aria-valuemax={100}
        aria-valuenow={Math.round(scale * 100)}
        aria-valuetext={`${formatDelta(s.customerDrift)} INR`}
      >
        <div className="absolute inset-y-0 left-1/2 w-px bg-muted" />
        <div
          className="absolute inset-y-0 rounded"
          style={{
            background: `var(--${tone})`,
            left: s.customerDrift < 0n ? `${50 - Math.min(50, Math.abs(scale) * 50 + 1)}%` : "50%",
            width: `${Math.min(50, Math.abs(scale) * 50 + 1)}%`,
          }}
        />
      </div>
      <dl className="num mt-2 grid grid-cols-[1fr_auto] gap-x-4 gap-y-0.5 text-xs">
        <dt className="text-muted">Initial total</dt>
        <dd className="text-right">{formatPaise(s.initial)}</dd>
        <dt className="text-muted">Customer money + holds, minus initial</dt>
        <dd className="text-right" style={{ color: bad ? "var(--violation)" : undefined }}>{formatDelta(s.customerDrift)}</dd>
        <dt className="text-muted">Payables + receivables</dt>
        <dd className="text-right">{formatDelta(s.settlementGap)}</dd>
        <dt className="text-muted">Trial balance, all banks (I1)</dt>
        <dd className="text-right">{formatPaise(s.trialBalance)}</dd>
      </dl>
      <p className="mt-1 text-xs text-muted">Both differences return to zero once every payment is terminal (I7).</p>
    </>
  );
  return alarm ? (
    <Card as="div" pad="sm" elevation={2} edge="violation" data-testid="conservation-block" data-status={c.status}>{body}</Card>
  ) : (
    <div data-testid="conservation-block" data-status={c.status}>{body}</div>
  );
}
