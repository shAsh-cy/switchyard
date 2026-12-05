import type { CSSProperties } from "react";
import type { AccountSummary, Payment, SwitchStateName } from "../../engine/api/sandbox.ts";
import { formatOffset, paymentSequence, timerWords, type Cause } from "../../engine/model/sandboxView.ts";

/** Terminal states get the recorder's heavier chip outline. */
const terminal: ReadonlySet<SwitchStateName> = new Set<SwitchStateName>(["COMPLETED", "FAILED", "REVERSED"]);

/** Lane accents by node, as in the recorder; a third bank shares the extra accent. */
function laneColor(lane: string): string {
  if (lane === "psp" || lane === "switch" || lane === "bank1" || lane === "bank2") return `var(--lane-${lane})`;
  return "var(--lane-bank-extra)";
}

/** The recorder's timer glyph: a clock in the lane's colour. */
function Clock({ color }: { readonly color: string }) {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" data-glyph="timer">
      <circle cx="6" cy="6" r="5" fill="none" stroke={color} strokeWidth="1.5" />
      <path d="M6 3.5V6l1.75 1.25" fill="none" stroke={color} strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

/** The width of the time column. */
const TIME_COL = "4.5rem";

/** Grid columns of lane i, counting the time column. */
const lane = (i: number) => `${String(i + 2)} / ${String(i + 3)}`;

/**
 * A span of lanes, from the centre of the first to the centre of the last:
 * the grid area of the lanes, less half a lane on each side (percentage
 * margins of a grid item resolve against its grid area).
 */
function span(a: number, b: number): CSSProperties {
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);
  const inset = `${String(50 / (hi - lo + 1))}%`;
  return { gridColumn: `${String(lo + 2)} / ${String(hi + 3)}`, gridRow: 1, marginLeft: inset, marginRight: inset };
}

/**
 * The message as a labelled arrow from its sender's lane to the switch's,
 * drawn as the recorder draws a delivered message: a 1.5 px line in the
 * timeline's message colour, dashed for a reply, starting at a dot in the
 * sender's lane colour. The label sits above, as wide as the arrow, wrapping
 * only when the arrow is narrower.
 */
function Arrow({ from, to, cause }: { readonly from: number; readonly to: number; readonly cause: Extract<Cause, { kind: "message" }> }) {
  const right = to > from;
  const reply = /Reply\b/.test(cause.label);
  return (
    <span className="relative flex min-w-0 flex-col self-end" style={span(from, to)} data-reply={reply ? "true" : undefined}>
      <span className="num relative w-max max-w-full self-center bg-surface px-1 text-center text-xs leading-4 font-semibold">{cause.label}</span>
      <span aria-hidden="true" className="relative mt-1 mb-1 block" style={{ color: "var(--tl-delivered)" }}>
        <span className="ui-seq-line block" data-reply={reply ? "true" : undefined} />
        <span className="ui-seq-dot absolute top-[-2.25px]" style={{ background: laneColor(cause.from), ...(right ? { left: -3 } : { right: -3 }) }} />
        <svg width="8" height="8" viewBox="0 0 8 8" className="absolute top-[-3.25px]" style={right ? { right: -1 } : { left: -1 }}>
          <path d={right ? "M0 0 8 4 0 8z" : "M8 0 0 4 8 8z"} fill="currentColor" />
        </svg>
      </span>
    </span>
  );
}

/**
 * One payment as a time-ordered sequence across the PSP, the switch, and the
 * banks: each row is a switch transition at its time since the payment was
 * created, with the message that caused it drawn as an arrow from its sender
 * to the switch (replies dashed), or the timer that fired. The API reports
 * what the switch received, not the requests it sent, so those are not drawn.
 */
export function PaymentSequence({ payment, accounts, pending }: { readonly payment: Payment; readonly accounts: readonly AccountSummary[]; readonly pending: boolean }) {
  const seq = paymentSequence(payment, accounts);
  const sw = seq.lanes.indexOf("switch");
  const columns: CSSProperties = { gridTemplateColumns: `${TIME_COL} repeat(${String(seq.lanes.length)}, minmax(0, 1fr))` };
  const lifelines = seq.lanes.map((l, j) => (
    <span key={l} aria-hidden="true" className="absolute inset-y-0 left-1/2 border-l border-dashed border-border" style={{ gridColumn: lane(j), gridRow: "1 / 3" }} />
  ));
  return (
    <div className="grid min-w-0" style={columns} data-testid="payment-sequence">
      <span className="ui-label self-end pb-1">Time</span>
      {seq.lanes.map((l) => (
        <span key={l} className="num truncate border-b-2 pb-1 text-center text-xs font-semibold" style={{ borderColor: laneColor(l) }}>{l}</span>
      ))}
      <ol className="col-span-full grid grid-cols-subgrid" data-testid="status-timeline" aria-label={`Switch states of ${payment.id}, in time order`}>
        {seq.rows.map((r, i) => {
          const c = r.cause;
          const from = c?.kind === "message" ? seq.lanes.indexOf(c.from) : -1;
          return (
            <li key={i} className="relative col-span-full grid grid-cols-subgrid gap-y-1 pt-2 pb-2" data-state={r.state}>
              {lifelines}
              <span className="num self-end text-xs text-muted" style={{ gridColumn: 1, gridRow: 1 }}>{formatOffset(r.ms)}</span>
              {c?.kind === "message" && from >= 0 && from !== sw ? (
                <Arrow from={from} to={sw} cause={c} />
              ) : (
                c !== null && (
                  <span className="num relative inline-flex items-center gap-1 justify-self-center self-end bg-surface px-1 text-xs whitespace-nowrap text-muted" style={{ gridColumn: lane(sw), gridRow: 1 }}>
                    {c.kind === "timer" && <Clock color={laneColor("switch")} />}
                    {c.kind === "timer" ? timerWords(c.label) : c.label}
                  </span>
                )
              )}
              <span className="relative justify-self-center whitespace-nowrap" style={{ gridColumn: lane(sw), gridRow: 2 }}>
                {/* The recorder's state chip: outlined and tinted in the lane's colour, heavier when terminal. */}
                <span className="ui-state-chip num" style={{ "--chip-lane": laneColor("switch") } as CSSProperties} data-terminal={terminal.has(r.state) ? "true" : undefined}>
                  {r.state}
                </span>
              </span>
            </li>
          );
        })}
        {pending && (
          <li className="relative col-span-full grid grid-cols-subgrid py-2" data-state="waiting">
            {lifelines}
            <span className="text-sm text-muted" style={{ gridColumn: `2 / -1`, gridRow: 1 }}>waiting for the next state (long poll)</span>
          </li>
        )}
      </ol>
    </div>
  );
}
