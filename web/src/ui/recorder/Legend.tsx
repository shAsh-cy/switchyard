import { compactEntries, legendEntries, type LegendKey } from "../../engine/model/legend.ts";

export interface LegendProps {
  readonly id?: string;
  /** One line, a prefix of the full key's entries, shown while the full key is closed. */
  readonly compact?: boolean;
  /** The entries the current view draws (legendKeys); every entry when absent. */
  readonly present?: ReadonlySet<LegendKey>;
  /** What faint arrows mean in the current view (faintMeaning). */
  readonly faint?: string;
}

/**
 * Key to the train graph glyphs. Each status has its own shape as well as
 * colour. Both forms list only the glyphs the current view draws, in one
 * order (legendEntries); the one-line key is a prefix of the full one, and
 * an entry that does not fit its line wraps out of sight whole rather than
 * showing cut.
 */
export function Legend({ id, compact = false, present, faint = "not reached yet or another payment" }: LegendProps) {
  // What the full key adds after an entry's name.
  const more: Partial<Record<LegendKey, string>> = {
    faint: faint,
    "state chip": "in its signal colour: green completed, amber in progress, red failed, blue money put back",
    reply: "dashed; a delivered reply in the signal colour of its outcome",
    "axis break": "time cut out; the note under it says how much",
    crash: "the node went down",
    restart: "the node came back",
    "N labels hidden": "no room for them here; zoom in, or see the departure board",
    overview: "payment's events, faults",
  };
  const glyphs: Record<LegendKey, React.ReactNode> = {
    "request": <><line x1="1" y1="7" x2="21" y2="7" stroke="var(--tl-delivered)" strokeWidth="1.5" /><path d="M27 7 19 3V11Z" fill="var(--tl-delivered)" /></>,
    "reply": <><line x1="1" y1="7" x2="25" y2="7" stroke="var(--tl-delivered)" strokeWidth="1.5" strokeDasharray="5 3" /><path d="M20 3 26 7 20 11" fill="none" stroke="var(--tl-delivered)" strokeWidth="1.5" /></>,
    "lost": <><line x1="1" y1="7" x2="15" y2="7" stroke="var(--tl-dropped)" strokeWidth="1.5" /><path d="M14 3 22 11M22 3 14 11" stroke="var(--tl-dropped)" strokeWidth="2.5" /></>,
    "duplicated": <><line x1="1" y1="7" x2="17" y2="7" stroke="var(--tl-duplicate)" strokeWidth="1.5" /><path d="M27 7 20 3V11ZM20 7 13 3V11Z" fill="var(--tl-duplicate)" /></>,
    "delayed": <><line x1="1" y1="7" x2="21" y2="7" stroke="var(--tl-delayed)" strokeWidth="1.5" /><circle cx="11" cy="7" r="4.5" fill="var(--tl-bg)" stroke="var(--tl-delayed)" strokeWidth="1.5" /><path d="M11 7V4M11 7h2.5" stroke="var(--tl-delayed)" strokeWidth="1.5" /><path d="M27 7 20 3V11Z" fill="var(--tl-delayed)" /></>,
    "in flight": <><circle cx="14" cy="7" r="4.5" fill="var(--tl-delivered)" stroke="var(--tl-bg)" strokeWidth="2" /></>,
    "state chip": <><rect x="2" y="1.5" width="24" height="11" rx="3" fill="var(--tl-bg)" stroke="var(--yard-clear)" strokeWidth="1" /><rect x="6" y="5" width="4" height="4" fill="var(--yard-caution)" /><rect x="12" y="5" width="4" height="4" fill="var(--yard-danger)" /><rect x="18" y="5" width="4" height="4" fill="var(--yard-reversed)" /></>,
    "posting": <circle cx="14" cy="7" r="5" fill="var(--text-muted)" />,
    "timer": <><circle cx="14" cy="7" r="5" fill="none" stroke="var(--text-muted)" strokeWidth="1.5" /><path d="M14 7V3.5M14 7h3" stroke="var(--text-muted)" strokeWidth="1.5" /></>,
    "violation": <path d="M14 0 21 7 14 14 7 7Z" fill="var(--tl-violation)" />,
    "freeze-frame step": <><circle cx="14" cy="7" r="6.5" fill="var(--tl-highlight)" stroke="var(--tl-halo)" strokeWidth="1" /><text x="14" y="10.5" textAnchor="middle" fontSize="9" fontWeight="700" fill="var(--tl-on-highlight)">1</text></>,
    "causal chain": <><line x1="1" y1="7" x2="21" y2="7" stroke="var(--tl-halo)" strokeWidth="5" /><line x1="1" y1="7" x2="21" y2="7" stroke="var(--tl-highlight)" strokeWidth="2.5" /><path d="M27 7 19 2.5V11.5Z" fill="var(--tl-highlight)" stroke="var(--tl-halo)" strokeWidth="1" /></>,
    "node down, partition": <><rect x="1" y="2" width="26" height="10" fill="var(--tl-grid)" /><line x1="1" y1="2.5" x2="27" y2="2.5" stroke="var(--text-muted)" strokeOpacity="0.4" /></>,
    "crash": <><rect x="13" y="1" width="2" height="13" fill="var(--tl-dropped)" /><path d="M10.5 1.5 17.5 8.5M17.5 1.5 10.5 8.5" stroke="var(--tl-dropped)" strokeWidth="1.5" /></>,
    "restart": <><rect x="13" y="1" width="2" height="13" fill="var(--text)" /><path d="M14 1 18.5 8H9.5Z" fill="var(--text)" /></>,
    "faint": <><line x1="1" y1="7" x2="21" y2="7" stroke="var(--tl-delivered)" strokeOpacity="0.35" strokeWidth="1" /><path d="M27 7 20 3.5V10.5Z" fill="var(--tl-delivered)" fillOpacity="0.35" /></>,
    "axis break": <path d="M9 0 12 3.5 9 7 12 10.5 9 14M17 0 20 3.5 17 7 20 10.5 17 14" fill="none" stroke="var(--text-muted)" strokeWidth="1.5" />,
    "N labels hidden": <rect x="1.5" y="2" width="25" height="10" rx="2" fill="none" stroke="var(--text-muted)" />,
    "story step: fault or retry": <path d="M14 2.5 19 11.5H9Z" fill="var(--warning)" />,
    "story step: outcome": <circle cx="14" cy="7" r="4.5" fill="var(--ok)" />,
    "overview": <><rect x="6" y="4" width="3" height="10" fill="var(--lane-switch)" /><rect x="12" y="7" width="3" height="7" fill="var(--lane-switch)" /><rect x="18" y="0" width="3" height="3" fill="var(--tl-dropped)" /></>,
  };
  const shown = compact ? compactEntries(present) : legendEntries(present);
  return (
    <ul
      id={id}
      className={`flex gap-x-4 gap-y-1 text-xs text-muted flex-wrap ${compact ? "h-4 overflow-hidden" : ""}`}
      aria-label={compact ? "Train graph key" : "Train graph legend"}
      data-testid={compact ? "legend-compact" : "legend"}
    >
      {shown.map((key) => (
        <li key={key} className="flex shrink-0 items-center gap-1.5">
          <svg width="28" height="14" viewBox="0 0 28 14" aria-hidden="true">{glyphs[key]}</svg>
          {compact || more[key] === undefined ? key : `${key}: ${more[key] ?? ""}`}
        </li>
      ))}
    </ul>
  );
}
