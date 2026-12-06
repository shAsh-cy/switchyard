import { useContainerWidth } from "../how/useContainerWidth.ts";

const MIN_W = 120;
const H = 40;
/** Room at the left for the scale labels. */
const SCALE_W = 48;
/** On the type scale: no text under 11 px (design review 8, finding 27). */
const LABEL_FONT = 11;
/** Fewer samples than this draw no line: one or two points read as a broken chart. */
export const MIN_SAMPLES = 3;

export interface SparklineProps {
  readonly values: readonly number[];
  readonly label: string;
  /** Unit after the scale labels, for example "/s". */
  readonly unit: string;
  /** The series is final: with too few samples nothing is drawn, rather than a note that more are coming. */
  readonly done: boolean;
  /**
   * How long the finished hunt ran, in seconds as the Elapsed stat shows it
   * ("0.32"); null before a hunt. A hunt too short to chart says so with it.
   */
  readonly finishedIn?: string | null;
}

/** What stands in the chart's place while it has too few samples to draw. */
export function sparklineNote(done: boolean, finishedIn: string | null): string {
  if (!done) return "The rate chart starts after three samples.";
  // After a hunt, its real duration (design review 10, J9): never the note shown before any hunt.
  if (finishedIn !== null) return `Hunt finished in ${finishedIn} s, too short to chart.`;
  return "A rate chart appears here during a hunt.";
}

/**
 * A line of recent values across the whole width of its container, scaled
 * from zero to its own maximum, with both ends of the scale labelled at the
 * left. Until there are MIN_SAMPLES values it draws an empty frame with a
 * note in it: the chart appears during a hunt, it starts after three
 * samples, or the hunt was too short for one. So the space never stands
 * empty and nothing moves when the line appears.
 */
export function Sparkline({ values, label, unit, done, finishedIn = null }: SparklineProps) {
  const [box, width] = useContainerWidth<HTMLDivElement>();
  const w = Math.max(MIN_W, width);
  const h = H;
  const max = Math.max(...values, 0);
  const top = max > 0 ? max : 1;
  const n = values.length;
  const x = (i: number) => SCALE_W + (n <= 1 ? 1 : i / (n - 1)) * (w - SCALE_W - 4);
  const y = (v: number) => h - 3 - (v / top) * (h - 10);
  const points = values.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  const last = values.at(-1);
  const enough = n >= MIN_SAMPLES;
  return (
    <div ref={box} className="min-w-0" data-testid="sparkline" data-samples={n}>
      {enough ? (
        <svg viewBox={`0 0 ${String(w)} ${String(h)}`} width={w} height={h} role="img" aria-label={label} className="block max-w-full">
          <line x1={SCALE_W} x2={w} y1={y(0)} y2={y(0)} stroke="var(--border)" strokeWidth="1" />
          <line x1={SCALE_W} x2={w} y1={y(top)} y2={y(top)} stroke="var(--border)" strokeWidth="1" strokeDasharray="2 3" />
          <text x={SCALE_W - 6} y={y(top)} dy="0.35em" textAnchor="end" fontSize={LABEL_FONT} fontFamily="var(--font-code)" fill="var(--text-muted)" data-testid="sparkline-max">
            {top.toFixed(1)}{unit}
          </text>
          <text x={SCALE_W - 6} y={y(0)} dy="0.1em" textAnchor="end" fontSize={LABEL_FONT} fontFamily="var(--font-code)" fill="var(--text-muted)">
            0
          </text>
          <polyline points={points} fill="none" stroke="var(--accent)" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" />
          {/* After the hunt the line stays with a point at every sample (design review 10, J9); while it runs, the latest. */}
          {done
            ? values.map((v, i) => <circle key={i} cx={x(i)} cy={y(v)} r="2" fill="var(--accent)" data-testid="sparkline-point" />)
            : last !== undefined && <circle cx={x(n - 1)} cy={y(last)} r="2.5" fill="var(--accent)" />}
        </svg>
      ) : (
        // A note in the chart's place, not an empty frame (design review 7, finding 24).
        <p className="flex items-center text-xs text-muted" style={{ height: h }} data-testid="sparkline-empty">
          {sparklineNote(done, finishedIn)}
        </p>
      )}
    </div>
  );
}
