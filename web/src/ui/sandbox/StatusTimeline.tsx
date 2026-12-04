import type { Payment, SwitchStateName } from "../../engine/api/sandbox.ts";
import { Shape, type Tone } from "../components/index.ts";

const tones: Readonly<Partial<Record<SwitchStateName, Tone>>> = {
  COMPLETED: "ok",
  FAILED: "warning",
  REVERSED: "warning",
  CREDIT_UNCERTAIN: "warning",
  REVERSAL_PENDING: "warning",
};

/** Milliseconds from the payment's creation, as "+12 ms" or "+1.24 s". */
function offset(created: string, at: string): string {
  const ms = Date.parse(at) - Date.parse(created);
  if (!Number.isFinite(ms)) return "";
  if (ms < 1) return "+0 ms";
  return ms < 1000 ? `+${String(Math.round(ms))} ms` : `+${(ms / 1000).toFixed(2)} s`;
}

/**
 * The switch transitions of one payment, left to right from 768 px and top
 * to bottom below, each with the time since the payment was created and what
 * caused it.
 */
export function StatusTimeline({ payment, pending }: { readonly payment: Payment; readonly pending: boolean }) {
  const steps = payment.transitions;
  return (
    <ol className="flex flex-col gap-0 md:flex-row md:flex-wrap md:gap-y-4" data-testid="status-timeline" aria-label={`Switch states of ${payment.id}`}>
      {steps.map((t, i) => {
        const last = i === steps.length - 1;
        const tone = tones[t.state] ?? "muted";
        return (
          <li key={i} className="relative flex min-w-0 gap-3 pb-4 md:flex-1 md:basis-36 md:flex-col md:gap-2 md:pr-4 md:pb-0" data-state={t.state}>
            {/* The connector to the next step: down on narrow screens, right on wide ones. */}
            {!last && <span aria-hidden="true" className="absolute top-5 bottom-0 left-[7px] w-px bg-border md:top-[7px] md:right-0 md:bottom-auto md:left-6 md:h-px md:w-auto" />}
            <span className="relative z-10 mt-1 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-surface md:mt-0">
              <Shape tone={tone} size={12} />
            </span>
            <span className="min-w-0">
              <span className="num block text-sm font-semibold" style={{ color: tone === "muted" ? undefined : `var(--${tone})` }}>{t.state}</span>
              <span className="num block text-xs text-muted">
                {offset(payment.created_at, t.at)}
                {t.cause !== undefined && t.cause !== "" && <> on {t.cause}</>}
              </span>
            </span>
          </li>
        );
      })}
      {pending && (
        <li className="flex min-w-0 gap-3 md:flex-1 md:basis-36 md:flex-col md:gap-2" data-state="waiting">
          <span className="mt-1 flex h-4 w-4 shrink-0 items-center justify-center md:mt-0"><Shape tone="muted" size={12} /></span>
          <span className="text-sm text-muted">waiting for the next state</span>
        </li>
      )}
    </ol>
  );
}
