import { useState } from "react";
import { AccountKind } from "../../gen/constants.ts";
import type { LoadedRun } from "../../engine/session/recorderSession.ts";
import { conservation, ledgerRows, paymentLedger, type AccountRole } from "../../engine/state/ledgerView.ts";
import type { ReplayState } from "../../engine/state/replay.ts";
import { invariantName } from "../../engine/model/describe.ts";
import { afterText, type StoryStep } from "../../engine/narration/position.ts";
import { formatDelta, formatPaise } from "../../engine/model/units.ts";
import { Button, Card, Status, type Tone } from "../components/index.ts";
import { conservationNote, customersFirst, DRIFT_LINE, GAP_LINE, inFlightText, mergeByAccount, otherAccountsLabel, rolesText, withMinus } from "./ledgerDisplay.ts";
import { ConservationMeter } from "./ConservationMeter.tsx";

export interface LedgerTabProps {
  readonly run: LoadedRun;
  readonly state: ReplayState;
  readonly seq: number;
  readonly selectedTxn: bigint | null;
  /** The payment's story step at seq, named in the heading with the event; null without one. */
  readonly step?: StoryStep | null;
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
 * stays one word wide instead of wrapping; in a narrow panel the role goes
 * under the account.
 */
const roleText: Record<AccountRole, string> = {
  payer: "payer",
  payee: "payee",
  holds: "holds",
  payable: "settlement",
  receivable: "settlement",
};

/** The roles a narrow panel names beside an account: payer and payee, which the account's label does not say. */
function customerRoles(roles: readonly AccountRole[]): string {
  return rolesText(roles.filter((r) => r === "payer" || r === "payee"), roleText);
}

export function LedgerTab({ run, state, seq, selectedTxn, step = null }: LedgerTabProps) {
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
        // The Role column needs about 390 px with the 16 px padding kept on the right; in a narrower panel (beside
        // the timeline, on a phone) the payer's and the payee's roles follow their accounts on one line, and the
        // other rows' labels say their role, so each row is one line and a capped panel shows the payer, the payee,
        // and the other accounts' button (design review 10, J8; review 11, K6).
        <div className="@container">
          <table className="num w-full text-sm" data-testid="payment-ledger">
            <caption className="mb-1 text-left font-sans text-sm font-semibold">
              Accounts of txn {selectedTxn.toString()} {afterText(seq, step)}
            </caption>
            <thead>
              <tr className="text-left text-xs text-muted">
                <th scope="col" className="py-1 font-semibold">Account</th>
                <th scope="col" className="hidden py-1 font-semibold @md:table-cell">Role</th>
                <th scope="col" className="py-1 text-right font-semibold">Balance</th>
                <th scope="col" className="py-1 pr-2 pl-3 text-right font-semibold" title="Moved by this payment so far">Change</th>
              </tr>
            </thead>
            <tbody>
              {customersFirst(mergeByAccount(payment)).map((r) => (
                <tr key={r.account.toString()} className={r.touched ? "bg-accent-bg" : ""} aria-current={r.touched ? "true" : undefined}>
                  <th scope="row" className="py-0.5 pr-2 text-left font-normal">
                    {r.label}
                    {customerRoles(r.roles) !== "" && <span className="ml-2 font-sans text-xs text-muted @md:hidden">{customerRoles(r.roles)}</span>}
                  </th>
                  <td className="hidden py-0.5 pr-2 font-sans whitespace-nowrap text-muted @md:table-cell">{rolesText(r.roles, roleText)}</td>
                  <td className="py-0.5 text-right">{withMinus(formatPaise(r.balance))}</td>
                  <td className="py-0.5 pr-2 pl-3 text-right">{withMinus(formatDelta(r.change))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div>
        {toggle !== null && (
          <Button size="sm" variant="ghost" icon={showAll ? "chevron-up" : "chevron-down"} aria-expanded={showAll} aria-controls="other-accounts" onClick={() => { setShowAll(!showAll); }}>
            {toggle}
          </Button>
        )}
        {expanded && rest.length > 0 && (
          <table id="other-accounts" className="num mt-1 w-full text-xs">
            <caption className="sr-only">Balances {afterText(seq, step)}, in INR</caption>
            <thead>
              <tr className="text-left text-muted">
                <th scope="col" className="py-1 font-semibold">Account</th>
                <th scope="col" className="py-1 text-right font-semibold">Balance</th>
                <th scope="col" className="py-1 pr-2 pl-3 text-right font-semibold">Change at this event</th>
              </tr>
            </thead>
            <tbody>
              {rest.map((r) => (
                <tr key={r.account.toString()} className={r.delta !== 0n ? "bg-surface-2" : ""}>
                  <th scope="row" className="py-0.5 text-left font-normal text-muted">
                    {r.label}
                    {r.kind !== AccountKind.KindCustomer && <span className="sr-only"> (internal)</span>}
                  </th>
                  <td className="py-0.5 text-right">{withMinus(formatPaise(r.balance))}</td>
                  <td className="py-0.5 pr-2 pl-3 text-right">{withMinus(formatDelta(r.delta))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

/** The conservation status and meter. An imbalance turns the whole block into a violation callout. */
function Conservation({ state, selectedTxn }: { readonly state: ReplayState; readonly selectedTxn: bigint | null }) {
  const c = conservation(state);
  const s = c.summary;
  const [tone, label] = meterText[c.status] ?? ["muted", c.status];
  const bad = c.status === "unbalanced";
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
      <ConservationMeter state={state} selectedTxn={selectedTxn} />
      <dl className="num mt-2 grid grid-cols-[1fr_auto] gap-x-4 gap-y-0.5 text-xs">
        <dt className="text-muted">Initial total</dt>
        <dd className="text-right">{formatPaise(s.initial)}</dd>
        {/* Short enough for one line beside a payment-sized change (design review 7, finding 21). */}
        <dt className="text-muted">{DRIFT_LINE}</dt>
        <dd className="text-right" style={{ color: bad && s.customerDrift !== 0n ? "var(--violation)" : undefined }}>{withMinus(formatDelta(s.customerDrift))}</dd>
        <dt className="text-muted">{GAP_LINE}</dt>
        <dd className="text-right" style={{ color: bad && s.settlementGap !== 0n ? "var(--violation)" : undefined }}>{withMinus(formatDelta(s.settlementGap))}</dd>
        <dt className="text-muted">Trial balance, all banks (I1)</dt>
        <dd className="text-right">{formatPaise(s.trialBalance)}</dd>
      </dl>
      <p className="mt-1 text-xs text-muted" data-testid="conservation-note">{conservationNote(s.customerDrift, s.settlementGap, c.openPayments)}</p>
    </>
  );
  return alarm ? (
    <Card as="div" pad="sm" elevation={2} edge="violation" data-testid="conservation-block" data-status={c.status}>{body}</Card>
  ) : (
    <div data-testid="conservation-block" data-status={c.status}>{body}</div>
  );
}
