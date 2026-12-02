export type Tone = "ok" | "warn" | "bad" | "neutral";

const color: Record<Tone, string> = {
  ok: "var(--ok)",
  warn: "var(--warn)",
  bad: "var(--bad)",
  neutral: "var(--text-dim)",
};

/** A status shape: circle for ok, triangle for warning, diamond for failure, square for neutral. */
export function Shape({ tone, size = 10 }: { readonly tone: Tone; readonly size?: number }) {
  const c = color[tone];
  return (
    <svg width={size} height={size} viewBox="0 0 10 10" aria-hidden="true" className="inline-block shrink-0">
      {tone === "ok" && <circle cx="5" cy="5" r="4.5" fill={c} />}
      {tone === "warn" && <path d="M5 0.5 9.5 9.5H0.5Z" fill={c} />}
      {tone === "bad" && <path d="M5 0 10 5 5 10 0 5Z" fill={c} />}
      {tone === "neutral" && <rect x="1" y="1" width="8" height="8" fill="none" stroke={c} strokeWidth="1.5" />}
    </svg>
  );
}

/** Shape and text together, so status never depends on colour alone. */
export function Status({ tone, children }: { readonly tone: Tone; readonly children: React.ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5 font-semibold" style={{ color: color[tone] }}>
      <Shape tone={tone} />
      <span>{children}</span>
    </span>
  );
}
