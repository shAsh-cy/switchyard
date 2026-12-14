import { conservation } from "../../engine/state/ledgerView.ts";
import type { ReplayState } from "../../engine/state/replay.ts";
import { formatDelta } from "../../engine/model/units.ts";
import { beamTilt, meterFraction, weighbridgeText, withMinus } from "./ledgerDisplay.ts";
import "./boards.css";

export interface ConservationMeterProps {
  readonly state: ReplayState;
  readonly selectedTxn: bigint | null;
  /**
   * One row with its name and a small scale, for the freeze-frame card's
   * header, so the imbalance is on screen beside the steps.
   */
  readonly compact?: boolean;
}

/** The scale's drawing, in its own units: a deck, a pivot, and a beam with a pan at each end. */
const W = 120;
const H = 28;
const PIVOT_X = W / 2;
const PIVOT_Y = 12;
const ARM = 46;

/**
 * The weighbridge: the run's money weighed against what it started with,
 * customer money plus holds on one pan and the initial total on the other.
 * The beam stays level while money is conserved, in flight included, and
 * tips by the amount created or destroyed when it is not, scaled against one
 * payment's amount (the selected payment's, or else the largest seen), so a
 * payment's worth tips it fully. It is a meter for assistive technology.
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
  // Money in flight is held, not lost: the beam stays level and a load on the deck says so.
  const tilt = bad ? beamTilt(scale) : 0;
  const color = bad ? "var(--yard-danger)" : "var(--yard-clear)";
  const rad = (tilt * Math.PI) / 180;
  const dx = ARM * Math.cos(rad);
  const dy = ARM * Math.sin(rad);
  const pan = (x: number, y: number) => `M${String(x - 9)} ${String(y + 3)}h18l-3 4h-12Z`;
  const scaleSvg = (
    <svg viewBox={`0 0 ${String(W)} ${String(H)}`} className={compact ? "h-3.5 w-16 shrink-0" : "h-7 w-30 shrink-0"} aria-hidden="true">
      <rect x="0" y={H - 3} width={W} height="3" rx="1" fill="var(--yard-track-off)" />
      {flight && <rect x={PIVOT_X - 14} y={H - 9} width="28" height="6" rx="1" fill="var(--yard-caution)" />}
      <path d={`M${String(PIVOT_X)} ${String(PIVOT_Y)}L${String(PIVOT_X - 6)} ${String(H - 3)}H${String(PIVOT_X + 6)}Z`} fill="var(--yard-track-on)" />
      <line x1={PIVOT_X - dx} y1={PIVOT_Y - dy} x2={PIVOT_X + dx} y2={PIVOT_Y + dy} stroke={color} strokeWidth="3" strokeLinecap="round" />
      <path d={`${pan(PIVOT_X - dx, PIVOT_Y - dy)}${pan(PIVOT_X + dx, PIVOT_Y + dy)}`} fill={color} />
      <circle cx={PIVOT_X} cy={PIVOT_Y} r="2.5" fill="var(--yard-panel)" stroke="var(--yard-track-on)" />
    </svg>
  );
  const words = weighbridgeText(drift, c.status);
  const meter = (
    <div
      className={`board-weighbridge ${compact ? "flex min-w-0 flex-1 items-center gap-2" : "flex items-center gap-3"}`}
      role="meter"
      aria-label="Customer money plus holds compared with the initial total"
      aria-valuemin={-100}
      aria-valuemax={100}
      aria-valuenow={Math.round(scale * 100)}
      aria-valuetext={`${formatDelta(drift)} INR${flight ? ", in flight, not an imbalance" : ""}`}
      data-testid={compact ? "card-meter" : "conservation-meter"}
      data-fill={bad ? "imbalance" : flight ? "in-flight" : "none"}
      data-tilt={String(tilt)}
    >
      {scaleSvg}
      <span className={`num text-xs ${compact ? "truncate" : ""}`} style={{ color: bad ? "var(--yard-danger)" : undefined }}>
        {words}
      </span>
    </div>
  );
  if (compact) {
    return (
      <div className="flex items-center gap-2 text-xs leading-4" data-testid="card-conservation">
        <h3 className="ui-label mb-0 shrink-0">Conservation</h3>
        {meter}
      </div>
    );
  }
  return (
    <div className="mt-2">
      {meter}
      <p className="num mt-0.5 text-xs text-muted" aria-hidden="true">
        Tips fully at {span > 0n ? withMinus(formatDelta(span)) : "0"} INR either way
      </p>
      {flight && (
        <p className="mt-1 text-xs text-muted" data-testid="in-flight-key">
          The load on the deck is money in flight, not an imbalance.
        </p>
      )}
    </div>
  );
}
