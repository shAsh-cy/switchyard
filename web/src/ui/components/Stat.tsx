import type { ReactNode } from "react";
import type { Tone } from "./Status.tsx";

export interface StatProps {
  readonly label: ReactNode;
  readonly value: ReactNode;
  readonly unit?: string;
  /** A change since the last reading, such as "+12". */
  readonly delta?: string;
  readonly deltaTone?: Tone;
}

/**
 * One labelled number. Renders a dt and dd pair, so place stats inside a
 * <dl>; the label and value read as one phrase ("Seeds explored 42").
 */
export function Stat({ label, value, unit, delta, deltaTone = "muted" }: StatProps) {
  return (
    <div className="min-w-0">
      <dt className="ui-label">{label}</dt>
      <dd className="num">
        <span className="ui-stat-value">{value}</span>
        {unit !== undefined && <span className="ui-stat-unit">{unit}</span>}
        {delta !== undefined && (
          <span className="ui-stat-delta" style={{ color: `var(--${deltaTone})` }}>
            {delta}
          </span>
        )}
      </dd>
    </div>
  );
}
