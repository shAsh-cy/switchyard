import { conservation } from "../../engine/state/ledgerView.ts";
import type { ReplayState } from "../../engine/state/replay.ts";
import { formatDelta } from "../../engine/model/units.ts";
import { meterFraction, withMinus } from "./ledgerDisplay.ts";

/**
 * Money a payment in flight holds outside customer accounts: a neutral
 * hatched fill with its own key, since it is expected and not an imbalance
 * (design review 8, finding 9). Only an actual imbalance fills the meter red.
 */
const FLIGHT_FILL = "repeating-linear-gradient(135deg, var(--muted) 0 2px, transparent 2px 5px)";

export interface ConservationMeterProps {
  readonly state: ReplayState;
  readonly selectedTxn: bigint | null;
  /**
   * One row with its name and no scale, for the freeze-frame card's header,
   * so the imbalance is on screen beside the steps (design review 8, G4).
   */
  readonly compact?: boolean;
}

/**
 * The conservation meter: customer money plus holds against the initial
 * total, from minus to plus one payment's amount (the selected payment's, or
 * else the largest seen), so a drift of that payment's worth fills one side.
 */
export function ConservationMeter({ state, selectedTxn, compact = false }: ConservationMeterProps) {
  const c = conservation(state);
  const drift = c.summary.customerDrift;
  const bad = c.status === "unbalanced";
  const flight = c.status === "in-flight" && drift !== 0n;
  let ref = selectedTxn === null ? 0n : (state.txns.get(selectedTxn)?.amount ?? 0n);
  if (ref === 0n) for (const t of state.txns.values()) if (t.amount > ref) ref = t.amount;
  const scale = meterFraction(drift, ref);
  const span = ref > 0n ? ref : drift < 0n ? -drift : drift;
  const bar = (
    <div
      className={`relative rounded-sm border border-border bg-surface-2 ${compact ? "h-2.5 min-w-0 flex-1" : "h-4"}`}
      role="meter"
      aria-label="Customer money plus holds compared with the initial total"
      aria-valuemin={-100}
      aria-valuemax={100}
      aria-valuenow={Math.round(scale * 100)}
      aria-valuetext={`${formatDelta(drift)} INR${flight ? ", in flight, not an imbalance" : ""}`}
      data-testid={compact ? "card-meter" : "conservation-meter"}
      data-fill={bad ? "imbalance" : flight ? "in-flight" : "none"}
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
  );
  if (compact) {
    return (
      <div className="flex items-center gap-2 text-xs leading-4" data-testid="card-conservation">
        <h3 className="ui-label mb-0 shrink-0">Conservation</h3>
        {bar}
      </div>
    );
  }
  return (
    <div className="mt-2">
      {bar}
      <div className="num mt-0.5 grid grid-cols-3 text-xs text-muted" aria-hidden="true">
        <span>{span > 0n ? withMinus(formatDelta(-span)) : ""}</span>
        <span className="text-center">0</span>
        <span className="text-right">{span > 0n ? formatDelta(span) : ""}</span>
      </div>
      {flight && (
        <p className="mt-1 flex items-center gap-2 text-xs text-muted" data-testid="in-flight-key">
          <span className="inline-block h-2.5 w-5 shrink-0 rounded-sm border border-border" style={{ background: FLIGHT_FILL }} aria-hidden="true" />
          in flight, not an imbalance
        </p>
      )}
    </div>
  );
}
