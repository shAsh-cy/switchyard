/** Key to the timeline glyphs. Each status has its own shape as well as colour. */
export function Legend({ id }: { readonly id?: string }) {
  const item = (svg: React.ReactNode, label: string) => (
    <li className="flex items-center gap-1.5">
      <svg width="28" height="14" viewBox="0 0 28 14" aria-hidden="true">{svg}</svg>
      {label}
    </li>
  );
  return (
    <ul id={id} className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted" aria-label="Timeline legend" data-testid="legend">
      {item(<><line x1="1" y1="7" x2="21" y2="7" stroke="var(--tl-delivered)" strokeWidth="1.5" /><path d="M27 7 19 3V11Z" fill="var(--tl-delivered)" /></>, "request")}
      {item(<><line x1="1" y1="7" x2="25" y2="7" stroke="var(--tl-delivered)" strokeWidth="1.5" strokeDasharray="5 3" /><path d="M20 3 26 7 20 11" fill="none" stroke="var(--tl-delivered)" strokeWidth="1.5" /></>, "reply")}
      {item(<><line x1="1" y1="7" x2="15" y2="7" stroke="var(--tl-dropped)" strokeWidth="1.5" /><path d="M14 3 22 11M22 3 14 11" stroke="var(--tl-dropped)" strokeWidth="2.5" /></>, "lost")}
      {item(<><line x1="1" y1="7" x2="17" y2="7" stroke="var(--tl-duplicate)" strokeWidth="1.5" /><path d="M27 7 20 3V11ZM20 7 13 3V11Z" fill="var(--tl-duplicate)" /></>, "duplicated")}
      {item(<><line x1="1" y1="7" x2="21" y2="7" stroke="var(--tl-delayed)" strokeWidth="1.5" /><circle cx="11" cy="7" r="4.5" fill="var(--tl-bg)" stroke="var(--tl-delayed)" strokeWidth="1.5" /><path d="M11 7V4M11 7h2.5" stroke="var(--tl-delayed)" strokeWidth="1.5" /><path d="M27 7 20 3V11Z" fill="var(--tl-delayed)" /></>, "delayed")}
      {item(<><circle cx="14" cy="7" r="4.5" fill="var(--tl-delivered)" stroke="var(--tl-bg)" strokeWidth="2" /></>, "in flight")}
      {item(<rect x="2" y="1.5" width="24" height="11" rx="3" fill="var(--tl-bg)" stroke="var(--lane-switch)" strokeWidth="1.5" />, "state chip")}
      {item(<circle cx="14" cy="7" r="5" fill="var(--text-muted)" />, "posting")}
      {item(<><circle cx="14" cy="7" r="5" fill="none" stroke="var(--text-muted)" strokeWidth="1.5" /><path d="M14 7V3.5M14 7h3" stroke="var(--text-muted)" strokeWidth="1.5" /></>, "timer")}
      {item(<path d="M14 0 21 7 14 14 7 7Z" fill="var(--tl-violation)" />, "violation")}
      {item(<><circle cx="14" cy="7" r="6.5" fill="var(--tl-highlight)" /><text x="14" y="10.5" textAnchor="middle" fontSize="9" fontWeight="700" fill="var(--tl-bg)">1</text></>, "freeze-frame step")}
      {item(<rect x="1" y="2" width="26" height="10" fill="var(--tl-grid)" stroke="var(--text-muted)" strokeDasharray="3 3" />, "node down, partition")}
      {item(<path d="M14 2.5 19 11.5H9Z" fill="var(--warning)" />, "story step: fault or retry")}
      {item(<circle cx="14" cy="7" r="4.5" fill="var(--ok)" />, "story step: outcome")}
      {item(<><rect x="6" y="4" width="3" height="10" fill="var(--lane-switch)" /><rect x="12" y="7" width="3" height="7" fill="var(--lane-switch)" /><rect x="18" y="0" width="3" height="3" fill="var(--tl-dropped)" /></>, "overview: payment's events, faults")}

    </ul>
  );
}
