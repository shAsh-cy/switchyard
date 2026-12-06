import { useState } from "react";
import { AccountKind } from "../../gen/constants.ts";
import type { LoadedRun } from "../../engine/session/recorderSession.ts";
import { conservation, ledgerRows, paymentLedger, type AccountRole } from "../../engine/state/ledgerView.ts";
import type { ReplayState } from "../../engine/state/replay.ts";
import { invariantName } from "../../engine/model/describe.ts";
import { formatDelta, formatPaise } from "../../engine/model/units.ts";
import { Button, Card, Status, type Tone } from "../components/index.ts";
import { inFlightText, mergeByAccount, meterFraction, otherAccountsLabel, rolesText } from "./ledgerDisplay.ts";

export interface LedgerTabProps {
  readonly run: LoadedRun;
  readonly state: ReplayState;
  readonly seq: number;
  readonly selectedTxn: bigint | null;
}

// Money a payment in flight holds is balanced, not an imbalance: one status for both, "Balanced", and the count
// of payments still in flight beside it (design review 7, finding 13).
const meterText: Record<string, [Tone, string]> = {
  balanced: ["ok", "Balanced"],
  "in-flight": ["ok", "Balanced"],
  unbalanced: ["violation", "Money not conserved"],
};

/**
 * The Role column. The account's label already says payable or receivable
 * ("bank1/payable"), so the role says only "settlement" and the column
 * stays one word wide instead of wrapping.
 */
const roleText: Record<AccountRole, string> = {
  payer: "payer",
  payee: "payee",
  holds: "holds",
  payable: "settlement",
  receivable: "settlement",
};

export function LedgerTab({ run, state, seq, selectedTxn }: LedgerTabProps) {
  const [showAll, setShowAll] = useState(false);
  const payment = selectedTxn === null ? null : paymentLedger(state, run.decoder, run.index.eventsOf(selectedTxn), seq, selectedTxn);
  const mine = new Set(payment?.map((r) => r.account) ?? []);
  const rest = ledgerRows(state, run.decoder, seq, selectedTxn).filter((r) => !mine.has(r.account));
  const expanded = payment === null || showAll;
  const toggle = payment === null ? null : otherAccountsLabel(rest.length, showAll);
  return (
    <div className="space-y-4">
      <Conservation state={state} selectedTxn={selectedTxn} />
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
              <th scope="col" className="py-1 pl-3 text-right font-semibold" title="Moved by this payment so far">Change</th>
            </tr>
          </thead>
          <tbody>
            {mergeByAccount(payment).map((r) => (
              <tr key={r.account.toString()} className={r.touched ? "bg-accent-bg" : ""} aria-current={r.touched ? "true" : undefined}>
                <th scope="row" className="py-0.5 pr-2 text-left font-normal">{r.label}<span className="block font-sans text-xs text-muted sm:hidden">{rolesText(r.roles, roleText)}</span></th>
                <td className="hidden py-0.5 pr-2 font-sans whitespace-nowrap text-muted sm:table-cell">{rolesText(r.roles, roleText)}</td>
                <td className="py-0.5 text-right">{formatPaise(r.balance)}</td>
                <td className="py-0.5 pl-3 text-right">{formatDelta(r.change)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div>
        {toggle !== null && (
          <Button size="sm" variant="ghost" icon={showAll ? "chevron-up" : "chevron-down"} aria-expanded={showAll} aria-controls="other-accounts" onClick={() => { setShowAll(!showAll); }}>
            {toggle}
          </Button>
        )}
        {expanded && rest.length > 0 && (
          <table id="other-accounts" className="num mt-1 w-full text-xs">
            <caption className="sr-only">Balances after event {seq}, in INR</caption>
            <thead>
              <tr className="text-left text-muted">
                <th scope="col" className="py-1 font-semibold">Account</th>
                <th scope="col" className="py-1 text-right font-semibold">Balance</th>
                <th scope="col" className="py-1 pl-3 text-right font-semibold">Change at this event</th>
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
                  <td className="py-0.5 pl-3 text-right">{formatDelta(r.delta)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

/**
 * Money a payment in flight holds outside customer accounts: a neutral
 * hatched fill, since it is expected and not an imbalance. Only an actual
 * imbalance fills the meter red.
 */
const FLIGHT_FILL = "repeating-linear-gradient(135deg, var(--muted) 0 3px, transparent 3px 6px)";

/** The conservation meter. An imbalance turns the whole block into a violation callout. */
function Conservation({ state, selectedTxn }: { readonly state: ReplayState; readonly selectedTxn: bigint | null }) {
  const c = conservation(state);
  const s = c.summary;
  const [tone, label] = meterText[c.status] ?? ["muted", c.status];
  const bad = c.status === "unbalanced";
  // The meter spans plus or minus one payment's amount: the selected
  // payment's, or else the largest seen. A drift of that payment's worth
  // fills one side.
  let ref = selectedTxn === null ? 0n : (state.txns.get(selectedTxn)?.amount ?? 0n);
  if (ref === 0n) for (const t of state.txns.values()) if (t.amount > ref) ref = t.amount;

  const scale = meterFraction(s.customerDrift, ref);
  const span = ref > 0n ? ref : s.customerDrift < 0n ? -s.customerDrift : s.customerDrift;
  const broken = state.violations.at(-1);
  const alarm = bad || broken !== undefined;
  const body = (
    <>
      <h3 className="mb-1 text-sm font-semibold">Conservation</h3>
      <p data-testid="conservation" className={bad ? "text-md" : ""}>
        <Status tone={tone}>{label}</Status>
        {bad && <span className="num ml-2 font-semibold text-violation">{formatDelta(s.customerDrift)}{"\u00a0"}INR</span>}
        {c.openPayments > 0 && <span className="ml-2 text-muted">{inFlightText(c.openPayments)}</span>}
      </p>
      {broken !== undefined && (
        <p className="mt-1 text-sm font-semibold text-violation" data-testid="ledger-violation">
          The checker recorded {invariantName(broken.invariant)} broken at event <span className="num">{broken.seq}</span>
          {broken.amount !== 0n && <>: <span className="num whitespace-nowrap">{formatPaise(broken.amount)}{"\u00a0"}INR</span></>}.
        </p>
      )}
      <div className="mt-2">
        <div
          className="relative h-4 rounded-sm border border-border bg-surface-2"
          role="meter"
          aria-label="Customer money plus holds compared with the initial total"
          aria-valuemin={-100}
          aria-valuemax={100}
          aria-valuenow={Math.round(scale * 100)}
          aria-valuetext={`${formatDelta(s.customerDrift)} INR${c.status === "in-flight" ? ", in flight" : ""}`}
          data-testid="conservation-meter"
        >
          <div
            className="absolute inset-y-0"
            style={{
              background: bad ? "var(--violation)" : FLIGHT_FILL,
              left: scale < 0 ? `${50 + scale * 50}%` : "50%",
              width: `${Math.abs(scale) * 50}%`,
            }}
          />
          <div className="absolute -inset-y-1 left-1/2 w-0.5 -translate-x-1/2 bg-text" />
        </div>
        <div className="num mt-0.5 grid grid-cols-3 text-xs text-muted" aria-hidden="true">
          <span>{span > 0n ? formatDelta(-span) : ""}</span>
          <span className="text-center">0</span>
          <span className="text-right">{span > 0n ? formatDelta(span) : ""}</span>
        </div>
      </div>

      <dl className="num mt-2 grid grid-cols-[1fr_auto] gap-x-4 gap-y-0.5 text-xs">
        <dt className="text-muted">Initial total</dt>
        <dd className="text-right">{formatPaise(s.initial)}</dd>
        {/* Short enough for one line beside a payment-sized change (design review 7, finding 21). */}
        <dt className="text-muted">Customer money + holds − initial</dt>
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
