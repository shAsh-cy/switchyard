import { Icon } from "../components/index.ts";
import { ChipKey } from "./ChipKey.tsx";

/**
 * How to read the mutation table: its columns, then its chips as framed
 * examples. Collapsed until asked for, so the key above the table is never
 * mistaken for a result.
 */
export function TableGuide({ searches }: { readonly searches: number }) {
  const columns: readonly (readonly [string, string])[] = [
    ["Bug", "the mutation, the actor whose code it changes, and the invariant it should break."],
    ["Detected", `in how many of the ${String(searches)} searches an invariant fired.`],
    ["Invariants fired", "which invariant fired first in each detecting search, with the number of searches."],
    ["Median seeds", "seeds a search ran before the first violation, the median over the detecting searches."],
    ["Median time", "wall time of a search to that violation, the same median."],
  ];
  return (
    <details className="group text-sm" data-testid="table-guide">
      <summary className="inline-flex cursor-pointer list-none items-center gap-1 rounded-sm font-medium text-accent [&::-webkit-details-marker]:hidden" data-testid="table-guide-toggle">
        <span className="inline-flex transition-transform group-open:rotate-180"><Icon name="chevron-down" /></span>
        How to read this table
      </summary>
      <div className="mt-3 grid gap-x-8 gap-y-4 lg:grid-cols-2">
        <div>
          <h2 className="ui-label">Columns</h2>
          <dl className="mt-1 space-y-1 text-xs text-muted">
            {columns.map(([name, text]) => (
              <div key={name}>
                <dt className="inline font-semibold text-text">{name}</dt>: <dd className="inline">{text}</dd>
              </div>
            ))}
          </dl>
        </div>
        <div>
          <h2 className="ui-label">Chips</h2>
          <div className="mt-1">
            <ChipKey variant="gallery" searches={searches} />
          </div>
        </div>
      </div>
    </details>
  );
}
