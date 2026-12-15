import { useId, useState } from "react";
import { AccountKind } from "../../gen/constants.ts";
import type { AccountRole, PaymentLedgerRow } from "../../engine/payment/ledger.ts";
import type { Inspection } from "../../engine/state/inspection.ts";
import { invariantName } from "../../engine/model/describe.ts";
import { afterText, type StoryStep } from "../../engine/narration/position.ts";
import { formatDelta, formatPaise } from "../../engine/model/units.ts";
import { Button, Card, Status, type Tone } from "../components/index.ts";
import { conservationNote, DRIFT_LINE, GAP_LINE, inFlightText, manifests, mergeByAccount, otherAccountsLabel, rolesText, withMinus } from "./ledgerDisplay.ts";
import { ConservationMeter } from "./ConservationMeter.tsx";
import "./boards.css";

export interface LedgerTabProps {
  /** The ledger after the event shown (RecorderSession.inspection). */
  readonly ledger: Inspection;
  /** The selected payment's accounts in its frame at the event shown (PaymentFrame.ledger); null without them. */
  readonly payment: readonly PaymentLedgerRow[] | null;
  readonly seq: number;
  readonly selectedTxn: bigint | null;
  /** The payment's story step at seq, named in the heading with the event; null without one. */
  readonly step?: StoryStep | null;
}

// Money a payment in flight holds is balanced, not an imbalance: one status for both, "Balanced", and the count
// of payments still in flight beside it.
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

/**
 * The ledger as the yard's banks keep it: the weighbridge over all the
 * money in the run, then a manifest for each bank the selected payment
 * touches (its accounts there, their balances, and what the payment has
 * moved so far), then the run's other accounts on request.
 */
export function LedgerTab({ ledger, payment, seq, selectedTxn, step = null }: LedgerTabProps) {
  const [showAll, setShowAll] = useState(false);
  const othersId = useId();
  const mine = new Set(payment?.map((r) => r.account) ?? []);
  const rest = ledger.rows.filter((r) => !mine.has(r.account));
  const expanded = payment === null || showAll;
  const toggle = payment === null ? null : otherAccountsLabel(rest.length, showAll);
  return (
    <div className="space-y-4">
      <Conservation ledger={ledger} />
      {payment !== null && selectedTxn !== null && (
        // The Role column needs about 390 px with the 16 px padding kept on the right; in a narrower panel (beside
        // the train graph, on a phone) the payer's and the payee's roles follow their accounts on one line, and the
        // other rows' labels say their role, so each row is one line and a capped panel shows the payer, the payee,
        // and the other accounts' button. Below 26rem (a phone, the inspector beside the timeline) each bank's
        // nameplate heads its rows instead of taking a column, in smaller type, so no account or amount is broken.
        <div className="board @container overflow-x-auto">
          <table className="board-ledger num w-full text-xs @min-[26rem]:text-sm" data-testid="payment-ledger">
            <caption className="board-caption">
              Manifests of txn {selectedTxn.toString()} {afterText(seq, step)}
            </caption>
            <thead>
              <tr className="text-left text-xs">
                <th scope="col" className="hidden @min-[26rem]:table-cell">Bank</th>
                <th scope="col">Account</th>
                <th scope="col" className="hidden @md:table-cell">Role</th>
                <th scope="col" className="text-right">Balance</th>
                <th scope="col" className="text-right" title="Moved by this payment so far">Change</th>
              </tr>
            </thead>
            {manifests(mergeByAccount(payment)).map((m) => (
              <tbody key={m.bank}>
                <tr className="@min-[26rem]:hidden">
                  <th scope="rowgroup" colSpan={4} className="board-plate">
                    {m.name} <span className="font-sans text-xs font-normal text-muted">{m.side}</span>
                  </th>
                </tr>
                {m.rows.map((r, i) => (
                  <tr key={r.account.toString()} aria-current={r.touched ? "true" : undefined}>
                    {i === 0 && (
                      <th scope="rowgroup" rowSpan={m.rows.length} className="board-plate hidden @min-[26rem]:table-cell">
                        {m.name}
                        <span className="block font-sans text-xs font-normal text-muted">{m.side}</span>
                      </th>
                    )}
                    <th scope="row" className="text-left font-normal">
                      {/* An account and an amount are never broken inside: the role moves under the account whole. */}
                      <span className="whitespace-nowrap">{r.label}</span>
                      {customerRoles(r.roles) !== "" && <span className="ml-2 inline-block font-sans text-xs text-muted @md:hidden">{customerRoles(r.roles)}</span>}
                    </th>
                    <td className="hidden font-sans whitespace-nowrap text-muted @md:table-cell">{rolesText(r.roles, roleText)}</td>
                    <td className="text-right whitespace-nowrap">{withMinus(formatPaise(r.balance))}</td>
                    <td className="text-right whitespace-nowrap">{withMinus(formatDelta(r.change))}</td>
                  </tr>
                ))}
              </tbody>
            ))}
          </table>
        </div>
      )}
      <div>
        {toggle !== null && (
          <Button size="sm" variant="ghost" icon={showAll ? "chevron-up" : "chevron-down"} aria-expanded={showAll} aria-controls={othersId} data-testid="other-accounts" onClick={() => { setShowAll(!showAll); }}>
            {toggle}
          </Button>
        )}
        {expanded && rest.length > 0 && (
          <table id={othersId} className="num mt-1 w-full text-xs">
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

/** The weighbridge and the totals it weighs. An imbalance turns the whole block into a violation callout. */
function Conservation({ ledger }: { readonly ledger: Inspection }) {
  const c = ledger.conservation;
  const s = c.summary;
  const [tone, label] = meterText[c.status] ?? ["muted", c.status];
  const bad = c.status === "unbalanced";
  const broken = ledger.broken;
  const alarm = bad || broken !== null;
  const body = (
    <>
      <h3 className="mb-1 flex flex-wrap items-baseline gap-x-2 text-sm font-semibold" data-testid="conservation">
        Conservation weighbridge
        <Status tone={tone}>{label}</Status>
        {c.openPayments > 0 && <span className="text-xs font-normal text-muted">{inFlightText(c.openPayments)}</span>}
      </h3>
      {broken !== null && (
        <p className="mt-1 text-sm font-semibold text-violation" data-testid="ledger-violation">
          The checker recorded {invariantName(broken.invariant)} broken at event <span className="num">{broken.seq}</span>
          {broken.amount !== 0n && <>: <span className="num whitespace-nowrap">{formatPaise(broken.amount)}{"\u00a0"}INR</span></>}.
        </p>
      )}
      <ConservationMeter ledger={ledger} />
      <dl className="num mt-2 grid grid-cols-[1fr_auto] gap-x-4 gap-y-0.5 text-xs">
        <dt className="text-muted">Initial total</dt>
        <dd className="text-right">{formatPaise(s.initial)}</dd>
        {/* Short enough for one line beside a payment-sized change. */}
        <dt className="text-muted">{DRIFT_LINE}</dt>
        <dd className="text-right" style={{ color: bad && s.customerDrift !== 0n ? "var(--violation)" : undefined }}>{withMinus(formatDelta(s.customerDrift))}</dd>
        <dt className="text-muted">{GAP_LINE}</dt>
        <dd className="text-right" style={{ color: bad && s.settlementGap !== 0n ? "var(--violation)" : undefined }}>{withMinus(formatDelta(s.settlementGap))}</dd>
        <dt className="text-muted">Trial balance, all banks (I1)</dt>
        <dd className="text-right">{formatPaise(s.trialBalance)}</dd>
      </dl>
      <p className="mt-1 text-xs text-muted" data-testid="conservation-note">{conservationNote(s.customerDrift, s.settlementGap, c.openPayments, broken?.invariant ?? null)}</p>
    </>
  );
  return alarm ? (
    <Card as="div" pad="sm" elevation={2} edge="violation" data-testid="conservation-block" data-status={c.status}>{body}</Card>
  ) : (
    <div data-testid="conservation-block" data-status={c.status}>{body}</div>
  );
}
