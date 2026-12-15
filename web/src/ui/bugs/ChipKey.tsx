import type { ReactNode } from "react";
import { Chip } from "../components/index.ts";

/**
 * The chip of a mutation that no measured search detected, the same wherever
 * a mutation is listed. An equivalent mutation (byDesign) changes nothing
 * observable, so no invariant can detect it: its chip is neutral, not an
 * alarm.
 */
export function NotDetectedChip({ byDesign = false }: { readonly byDesign?: boolean }) {
  return (
    <span className="inline-flex" data-not-detected="true" data-by-design={byDesign ? "true" : undefined}>
      {byDesign ? (
        <Chip tone="muted" shape title="An equivalent mutation: it changes nothing observable, so no invariant can detect it">Not detectable</Chip>
      ) : (
        <Chip tone="violation" shape title="No measured search detected this bug">Not detected</Chip>
      )}
    </span>
  );
}

/**
 * An invariant the bug was expected to break that never fired first: another
 * one always caught the bug before it. The same chip and words in the bug
 * gallery and How it works.
 */
export function NeverFiredChip({ code, name }: { readonly code: string; readonly name?: string }) {
  return (
    <Chip tone="warning" shape title={`${name ?? code} was expected to catch this bug, but another invariant always fired first`}>
      <span className="num">{code}</span> never fired first
    </Chip>
  );
}

/** An invariant that fired first in n searches, as the gallery and How it works show it: "I8 ×20". */
export function firedText(code: string, n: number | string): string {
  return `${code} ×${String(n)}`;
}

/**
 * A chip shown as an example in the gallery's key: framed with a dashed
 * outline and labelled "example", so it does not read as one row's result.
 */
function Example({ children }: { readonly children: ReactNode }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-2 rounded-sm border border-dashed border-border px-2 py-1" data-example="true">
      <span className="text-muted">example</span>
      {children}
    </span>
  );
}

/**
 * The key to the invariant chips of the bug gallery and How it works.
 * Accent chips are invariants the bug is expected to break; muted chips
 * (after "also" in the gallery) fired although the bug was not expected to
 * break them. An expected invariant that never fired first is the same
 * warning chip in both, "I2 never fired first", "Not detected" is a bug
 * that no search detected, and "Not detectable" one that no search can. The gallery frames each chip as an example.
 */
export function ChipKey({ variant, searches }: { readonly variant: "gallery" | "how"; readonly searches: number }) {
  const how = variant === "how";
  const item = how ? "flex items-center gap-2" : "grid items-center gap-x-3 gap-y-1 sm:grid-cols-[14rem_minmax(0,1fr)]";
  const frame = (c: ReactNode) => (how ? <span className="shrink-0">{c}</span> : <span><Example>{c}</Example></span>);
  // One notation in both views, "I8 ×20", with an example count rather than "n", which
  // read as a template.
  const chip = (code: string, n: number) => <span className="num">{firedText(code, n)}</span>;
  return (
    <ul className="flex flex-col gap-2 text-xs text-muted" aria-label="Chip key" data-testid="chip-key">
      <li className={item}>
        {frame(<Chip tone="accent">{chip("I8", searches)}</Chip>)}
        <span><span className="font-semibold text-text">Expected</span> to break: fired first in {searches} of {searches} searches.</span>
      </li>
      <li className={item}>
        {frame(<Chip tone="muted">{chip("I1", 1)}</Chip>)}
        {how ? (
          <span><span className="font-semibold text-text">Not expected</span>: fired first in 1 of {searches} searches.</span>
        ) : (
          // In the gallery these chips follow "also": the key reads the same way.
          <span><span className="font-semibold text-text">Also fired</span>, not expected: first in 1 of {searches} searches.</span>
        )}
      </li>
      <li className={item}>
        {frame(<NeverFiredChip code="I2" />)}
        <span><span className="font-semibold text-text">Caught, but not by the expected invariant</span>: another one always fired first.</span>
      </li>
      <li className={item}>
        {frame(<NotDetectedChip />)}
        <span>no search detected the bug, so nothing fired</span>
      </li>
      <li className={item}>
        {frame(<NotDetectedChip byDesign />)}
        <span>an equivalent mutation: it changes nothing observable, so no invariant can detect it</span>
      </li>
    </ul>
  );
}
