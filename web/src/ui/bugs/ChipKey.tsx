import { Chip } from "../components/index.ts";

/** The chip of a mutation that no measured search detected, the same wherever a mutation is listed. */
export function NotDetectedChip() {
  return (
    <span className="inline-flex" data-not-detected="true">
      <Chip tone="violation" shape title="No measured search detected this bug">Not detected</Chip>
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

/** An invariant that fired first in n searches, as the gallery shows it: "I8 ×20". */
export function firedText(code: string, n: number | string): string {
  return `${code} ×${String(n)}`;
}

/** A count of searches out of the total, as How it works shows it: "20/20". */
export function countText(n: number | string, searches: number | string): string {
  return `${String(n)}/${String(searches)}`;
}

/**
 * The key to the invariant chips of the bug gallery and How it works.
 * Accent chips are invariants the bug is expected to break; muted chips
 * (after "also" in the gallery) fired although the bug was not expected to
 * break them. An expected invariant that never fired first is the same
 * warning chip in both, "I2 never fired first". How it works also adds "Not
 * detected", a bug that no search detected.
 */
export function ChipKey({ variant, searches }: { readonly variant: "gallery" | "how"; readonly searches: number }) {
  const how = variant === "how";
  const layout = how ? "flex flex-col gap-2" : "flex flex-wrap items-center gap-x-6 gap-y-2";
  const item = "flex items-center gap-2";
  const chip = (code: string) => <span className="num">{how ? countText("n", searches) : firedText(code, "n")}</span>;
  return (
    <ul className={`${layout} text-xs text-muted`} aria-label="Chip key" data-testid="chip-key">
      <li className={item}>
        <span className="shrink-0"><Chip tone="accent">{chip("I8")}</Chip></span>
        <span><span className="font-semibold text-text">Expected</span> to break: fired first in n of {searches} searches.</span>
      </li>
      {how ? (
        <li className={item}>
          <span className="shrink-0"><Chip tone="muted">{chip("I1")}</Chip></span>
          <span><span className="font-semibold text-text">Not expected</span>: fired first in n of {searches} searches.</span>
        </li>
      ) : (
        // In the gallery these chips follow "also": the key reads the same way (design review 7, finding 28).
        <li className={item}>
          <span className="shrink-0"><span className="font-semibold text-text">Also fired</span> (not expected):</span>
          <span className="shrink-0"><Chip tone="muted">{chip("I1")}</Chip></span>
          <span>first in n of {searches} searches.</span>
        </li>
      )}
      <li className={item}>
        <span className="shrink-0"><NeverFiredChip code="I2" /></span>
        <span><span className="font-semibold text-text">Caught, but not by the expected invariant</span>: another one always fired first.</span>
      </li>
      {how && (
        <li className={item}>
          <span className="shrink-0"><NotDetectedChip /></span>
          <span>no search detected the bug, so nothing fired</span>
        </li>
      )}
    </ul>
  );
}
