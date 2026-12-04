/**
 * Wall-clock dates and durations as the UI shows them: ISO order in UTC, so
 * no reader has to guess whether 05/12 is May or December, and durations in
 * minutes and seconds rather than a raw count of seconds.
 */

const pad = (n: number) => String(n).padStart(2, "0");

/** "2026-12-05 21:46 UTC", or the input unchanged when it is not a date. */
export function formatUtc(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${String(d.getUTCFullYear())}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`;
}

/** "2026-12-05", the UTC day, or the input unchanged when it is not a date. */
export function formatUtcDay(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${String(d.getUTCFullYear())}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

/** "45 s", "5 min 6 s", "2 min", "1 h 5 min" for a whole number of seconds. */
export function formatSeconds(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${String(s)} s`;
  if (s < 3600) {
    const m = Math.floor(s / 60);
    const rest = s % 60;
    return rest === 0 ? `${String(m)} min` : `${String(m)} min ${String(rest)} s`;
  }
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return m === 0 ? `${String(h)} h` : `${String(h)} h ${String(m)} min`;
}

/** "in 23 h 59 min" until a time, from now; "expired" once it has passed. */
export function formatUntil(iso: string, now: number): string {
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return "";
  const s = Math.floor((t - now) / 1000);
  if (s <= 0) return "expired";
  return `in ${formatSeconds(s >= 3600 ? s - (s % 60) : s)}`;
}
