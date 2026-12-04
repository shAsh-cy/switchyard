/** Key to the timeline glyphs. Each status has its own shape as well as colour. */
export function Legend() {
  const item = (svg: React.ReactNode, label: string) => (
    <li className="flex items-center gap-1.5">
      <svg width="26" height="12" viewBox="0 0 26 12" aria-hidden="true">{svg}</svg>
      {label}
    </li>
  );
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted" aria-label="Timeline legend">
      {item(<><line x1="1" y1="6" x2="20" y2="6" stroke="var(--tl-delivered)" strokeWidth="1.5" /><path d="M25 6 18 2.5V9.5Z" fill="var(--tl-delivered)" /></>, "delivered")}
      {item(<><line x1="1" y1="6" x2="17" y2="6" stroke="var(--tl-dropped)" strokeWidth="1.5" /><path d="M14 2 22 10M22 2 14 10" stroke="var(--tl-dropped)" strokeWidth="2" /></>, "dropped")}
      {item(<><line x1="1" y1="6" x2="16" y2="6" stroke="var(--tl-duplicate)" strokeWidth="1.5" /><path d="M25 6 18 2.5V9.5ZM19 6 12 2.5V9.5Z" fill="var(--tl-duplicate)" /></>, "duplicated")}
      {item(<><line x1="1" y1="6" x2="17" y2="6" stroke="var(--tl-delayed)" strokeWidth="1.5" strokeDasharray="4 2" /><circle cx="21" cy="6" r="3.5" fill="none" stroke="var(--tl-delayed)" strokeWidth="1.5" /></>, "delayed")}
      {item(<rect x="9" y="2" width="8" height="8" fill="var(--text-muted)" />, "state change")}
      {item(<circle cx="13" cy="6" r="4.5" fill="var(--text-muted)" />, "posting")}
      {item(<circle cx="13" cy="6" r="4" fill="none" stroke="var(--text-muted)" strokeWidth="1.5" />, "timer")}
      {item(<path d="M13 0 19 6 13 12 7 6Z" fill="var(--tl-violation)" />, "violation")}
      {item(<rect x="1" y="1" width="24" height="10" fill="var(--tl-crash)" stroke="var(--tl-dropped)" strokeDasharray="2 2" />, "node down")}
      {item(<rect x="1" y="1" width="24" height="10" fill="var(--tl-partition)" stroke="var(--text-muted)" strokeDasharray="3 2" />, "partition")}
    </ul>
  );
}
