import { useContainerWidth } from "../how/useContainerWidth.ts";

const MIN_W = 120;
const H = 32;

/**
 * A line of recent values, scaled to its own maximum, as wide as its
 * container. Decorative: the value it ends on is shown as text beside it.
 */
export function Sparkline({ values, slots, label }: { readonly values: readonly number[]; readonly slots: number; readonly label: string }) {
  const [box, width] = useContainerWidth<HTMLDivElement>();
  const w = Math.max(MIN_W, width);
  const h = H;
  const max = Math.max(1, ...values);
  const x = (i: number) => (slots <= 1 ? w - 3 : 3 + (i / (slots - 1)) * (w - 6));
  const y = (v: number) => h - 3 - (v / max) * (h - 6);
  const offset = slots - values.length;
  const points = values.map((v, i) => `${x(i + offset).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  const last = values.at(-1);
  return (
    <div ref={box} className="min-w-0">
      <svg viewBox={`0 0 ${String(w)} ${String(h)}`} width={w} height={h} role="img" aria-label={label} className="block max-w-full" data-testid="sparkline" data-samples={values.length}>
        <line x1="0" x2={w} y1={h - 1} y2={h - 1} stroke="var(--border)" strokeWidth="1" />
        {values.length > 1 && (
          <polyline points={points} fill="none" stroke="var(--accent)" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" />
        )}
        {last !== undefined && <circle cx={x(slots - 1)} cy={y(last)} r="2.5" fill="var(--accent)" />}
      </svg>
    </div>
  );
}
