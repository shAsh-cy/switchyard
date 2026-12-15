import type { ReactNode } from "react";

export interface StatProps {
  readonly label: ReactNode;
  readonly value: ReactNode;
  readonly unit?: string;
}

/**
 * One labelled number. Renders a dt and dd pair, so place stats inside a
 * <dl>; the label and value read as one phrase ("Seeds explored 42").
 */
export function Stat({ label, value, unit }: StatProps) {
  return (
    <div className="min-w-0">
      <dt className="ui-label">{label}</dt>
      <dd className="num">
        <span className="ui-stat-value">{value}</span>
        {unit !== undefined && <span className="ui-stat-unit">{unit}</span>}
      </dd>
    </div>
  );
}
