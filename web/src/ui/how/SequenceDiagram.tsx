import { ROLES, isNote, type Participant, type SequenceItem } from "../../engine/model/sequence.ts";
import { SEQ_FONT, SEQ_HEAD_FONT, SEQ_ROLE_FONT, monoWidth, sequenceLayout } from "../../engine/model/sequenceLayout.ts";
import { useContainerWidth } from "./useContainerWidth.ts";

/** Lane accents as in the recorder: each bank keeps its lane colour. */
const ACCENT: Readonly<Record<Participant, string>> = {
  client: "var(--text-muted)",
  psp: "var(--lane-psp)",
  switch: "var(--lane-switch)",
  bank1: "var(--lane-bank1)",
  bank2: "var(--lane-bank2)",
};

/**
 * A sequence diagram drawn from data: participants as lifelines, requests
 * solid, replies dashed. It is drawn at its natural size for the container,
 * so the text keeps its font size on a phone; a container narrower than the
 * diagram's minimum scrolls it sideways, with a note saying so. Each label
 * sits on a patch of the card colour, so no lifeline runs through its text.
 */
export function SequenceDiagram({ items, label }: { readonly items: readonly SequenceItem[]; readonly label: string }) {
  const [box, containerWidth] = useContainerWidth<HTMLDivElement>();
  const l = sequenceLayout(containerWidth, items);
  const scrolls = containerWidth > 0 && l.width > containerWidth;
  return (
    <div ref={box} className="min-w-0">
      {scrolls && (
        <p className="mb-1 text-xs text-muted" data-testid="sequence-scroll-note">
          Scroll sideways for the whole diagram.
        </p>
      )}
      {/* A scrolling region must be reachable by keyboard. */}
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex */}
      <div className="overflow-x-auto" tabIndex={scrolls ? 0 : undefined} aria-label={scrolls ? `${label}, scrolls sideways` : undefined} role={scrolls ? "region" : undefined}>
      <svg
        viewBox={`0 0 ${String(l.width)} ${String(l.height)}`}
        width={l.width}
        height={l.height}
        className="mx-auto block h-auto max-w-none"
        role="img"
        aria-label={label}
        data-testid="sequence-diagram"
      >
        <defs>
          <marker id="seq-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0 0 10 5 0 10z" fill="var(--text)" />
          </marker>
          <marker id="seq-arrow-hint" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0 0 10 5 0 10z" fill="var(--accent)" />
          </marker>
        </defs>
        {l.heads.map((h) => (
          <g key={h.p}>
            <line x1={h.x} x2={h.x} y1={h.y + l.headH} y2={l.height - 4} stroke="var(--border)" strokeWidth="1.5" strokeDasharray="3 4" />
            <rect x={h.x - h.w / 2} y={h.y} width={h.w} height={l.headH} rx="6" fill="var(--surface-2)" stroke={ACCENT[h.p]} strokeWidth="1.5" />
            {ROLES[h.p] === undefined ? (
              <text x={h.x} y={h.y + l.headH / 2} dy="0.35em" textAnchor="middle" fontSize={SEQ_HEAD_FONT} fontWeight="600" fill="var(--text)">{h.p}</text>
            ) : (
              <>
                <text x={h.x} y={h.y + l.headH / 2 - 7} dy="0.35em" textAnchor="middle" fontSize={SEQ_HEAD_FONT} fontWeight="600" fill="var(--text)">{h.p}</text>
                <text x={h.x} y={h.y + l.headH / 2 + 8} dy="0.35em" textAnchor="middle" fontSize={SEQ_ROLE_FONT} fill="var(--text-muted)">{ROLES[h.p]}</text>
              </>
            )}
          </g>
        ))}
        {l.rows.map(({ item, y, x1, x2, labelX }, i) => {
          if (isNote(item)) {
            const w = monoWidth(item.label) + 24;
            return (
              <g key={i}>
                <rect x={x1 - w / 2} y={y - 11} width={w} height="22" rx="4" fill="var(--ok-bg)" stroke="var(--ok)" />
                <text x={x1} y={y} dy="0.35em" textAnchor="middle" fontSize={SEQ_FONT} fontWeight="600" fontFamily="var(--font-code)" fill="var(--ok)">{item.label}</text>
              </g>
            );
          }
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
              <rect
                x={labelX - monoWidth(item.label) / 2 - 3}
                y={y - SEQ_FONT}
                width={monoWidth(item.label) + 6}
                height={SEQ_FONT + 4}
                rx="2"
                fill="var(--surface)"
              />
              <text
                x={labelX}
                y={y}
                textAnchor="middle"
                fontSize={SEQ_FONT}
                fontFamily="var(--font-code)"
                fill={colour}
                stroke="var(--surface)"
                strokeWidth="4"
                paintOrder="stroke"
                strokeLinejoin="round"
              >
                {item.label}
              </text>
            </g>
          );
        })}
      </svg>
      </div>
    </div>
  );
}
