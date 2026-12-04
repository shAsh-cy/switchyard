import { PARTICIPANTS, isNote, type Participant, type SequenceItem } from "../../engine/model/sequence.ts";

const COL = 128;
const HEAD_H = 30;
const STEP = 30;
const TOP = 12;
const SIDE = 64;

/** Lane accents by role: the remitter and beneficiary are the two banks of the recorder's lanes. */
const ACCENT: Readonly<Record<Participant, string>> = {
  client: "var(--text-muted)",
  psp: "var(--lane-psp)",
  switch: "var(--lane-switch)",
  remitter: "var(--lane-bank1)",
  beneficiary: "var(--lane-bank2)",
};

const x = (p: Participant) => SIDE + PARTICIPANTS.indexOf(p) * COL;

/** A sequence diagram drawn from data: participants as lifelines, requests solid, replies dashed. */
export function SequenceDiagram({ items, label }: { readonly items: readonly SequenceItem[]; readonly label: string }) {
  const width = SIDE * 2 + (PARTICIPANTS.length - 1) * COL;
  const bodyTop = TOP + HEAD_H + 16;
  const height = bodyTop + items.length * STEP + 8;
  return (
    <div className="overflow-x-auto">
      <svg viewBox={`0 0 ${String(width)} ${String(height)}`} className="block h-auto w-full min-w-[480px]" role="img" aria-label={label} data-testid="sequence-diagram">
        <defs>
          <marker id="seq-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0 0 10 5 0 10z" fill="var(--text)" />
          </marker>
          <marker id="seq-arrow-hint" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0 0 10 5 0 10z" fill="var(--accent)" />
          </marker>
        </defs>
        {PARTICIPANTS.map((p) => (
          <g key={p}>
            <line x1={x(p)} x2={x(p)} y1={TOP + HEAD_H} y2={height - 4} stroke="var(--border)" strokeWidth="1.5" strokeDasharray="3 4" />
            <rect x={x(p) - 54} y={TOP} width="108" height={HEAD_H} rx="6" fill="var(--surface-2)" stroke={ACCENT[p]} strokeWidth="1.5" />
            <text x={x(p)} y={TOP + HEAD_H / 2} dy="0.35em" textAnchor="middle" fontSize="12" fontWeight="600" fill="var(--text)">{p}</text>
          </g>
        ))}
        {items.map((item, i) => {
          const y = bodyTop + i * STEP + STEP / 2;
          if (isNote(item)) {
            return (
              <g key={i}>
                <rect x={x(item.over) - 56} y={y - 11} width="112" height="22" rx="4" fill="var(--ok-bg)" stroke="var(--ok)" />
                <text x={x(item.over)} y={y} dy="0.35em" textAnchor="middle" fontSize="11" fontWeight="600" fontFamily="var(--font-code)" fill="var(--ok)">{item.label}</text>
              </g>
            );
          }
          const x1 = x(item.from);
          const x2 = x(item.to);
          const dir = x2 > x1 ? 1 : -1;
          const colour = item.hint === true ? "var(--accent)" : "var(--text)";
          return (
            <g key={i} data-step={item.label}>
              <line
                x1={x1 + dir * 2}
                x2={x2 - dir * 3}
                y1={y + 6}
                y2={y + 6}
                stroke={colour}
                strokeWidth="1.5"
                strokeDasharray={item.reply ? "5 4" : undefined}
                markerEnd={item.hint === true ? "url(#seq-arrow-hint)" : "url(#seq-arrow)"}
              />
              <text x={(x1 + x2) / 2} y={y} textAnchor="middle" fontSize="11" fontFamily="var(--font-code)" fill={colour}>{item.label}</text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
