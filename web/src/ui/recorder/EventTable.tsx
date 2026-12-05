import { useEffect, useRef, useState } from "react";
import { EventKind } from "../../gen/constants.ts";
import type { LoadedRun, RecorderSession } from "../../engine/session/recorderSession.ts";
import { describeEvent, withoutNode } from "../../engine/model/describe.ts";
import { nodeName } from "../../engine/model/ids.ts";
import { formatAxisPoint } from "../../engine/timeline/axis.ts";
import { TextButton } from "../components/index.ts";

const ROW = 28;
/** On phones each row stacks time and node over the event text, which may take two lines. */
const STACKED_ROW = 60;
const DEFAULT_HEIGHT = 260;
const OVERSCAN = 8;

export interface EventTableProps {
  readonly id: string;
  readonly session: RecorderSession;
  readonly run: LoadedRun;
  readonly seq: number;
  readonly selectedTxn: bigint | null;
  /** Height of the scrolling region in CSS pixels. */
  readonly height?: number;
  /** Stack each row (time and node over the event) for narrow screens. */
  readonly stacked?: boolean;
}

/**
 * Text alternative to the timeline: every event as a table row. Only the rows
 * in view are in the DOM, so a 100,000-event trace stays cheap.
 */
export function EventTable({ id, session, run, seq, selectedTxn, height: view = DEFAULT_HEIGHT, stacked = false }: EventTableProps) {
  const ROW_H = stacked ? STACKED_ROW : ROW;
  const scrollRef = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(0);
  const d = run.decoder;
  const total = d.length;

  // The scroll offset as last reported by a scroll event. Reading scrollTop
  // after each playback step would force a layout; this copy does not.
  const scrolled = useRef(0);

  // Keep the current event in view as the playhead moves.
  useEffect(() => {
    const el = scrollRef.current;
    if (el === null || seq < 1) return;
    const y = (seq - 1) * ROW_H;
    const at = scrolled.current;
    if (y < at || y + ROW_H > at + view) {
      const next = Math.max(0, y - view / 2);
      el.scrollTop = next;
      scrolled.current = next;
      setTop(next);
    }
  }, [seq, view, ROW_H]);

  const first = Math.max(1, Math.floor(top / ROW_H) + 1 - OVERSCAN);
  const last = Math.min(total, Math.ceil((top + view) / ROW_H) + OVERSCAN);
  const rows: number[] = [];
  for (let s = first; s <= last; s++) rows.push(s);

  return (
    <div
      id={id}
      ref={scrollRef}
      className="ui-card overflow-auto"
      style={{ height: view }}
      onScroll={(e) => {
        scrolled.current = e.currentTarget.scrollTop;
        setTop(scrolled.current);
      }}
      role="region"
      aria-label="Event table"
    >
      <table className="num w-full table-fixed text-xs" aria-rowcount={total + 1}>
        <caption className="sr-only">Every event of the run, {total} rows. The current event is marked.</caption>
        {stacked ? (
          <colgroup>
            <col style={{ width: "3.5rem" }} />
            <col />
          </colgroup>
        ) : (
          // Narrow number, time, and node columns: the event text is what needs the width.
          <colgroup>
            <col style={{ width: "4rem" }} />
            <col style={{ width: "5.75rem" }} />
            <col style={{ width: "4rem" }} />
            <col />
          </colgroup>
        )}
        <thead className="sticky top-0 z-10 border-b border-border bg-surface">
          <tr aria-rowindex={1} className="text-left text-muted" style={{ height: ROW }}>
            <th scope="col" className="px-2 font-semibold">#</th>
            {stacked ? (
              <th scope="col" className="px-2 font-semibold">Time, node, and event</th>
            ) : (
              <>
                <th scope="col" className="px-2 font-semibold">Time</th>
                <th scope="col" className="px-2 font-semibold">Node</th>
                <th scope="col" className="px-2 font-semibold">Event</th>
              </>
            )}
          </tr>
        </thead>
        <tbody>
          <tr aria-hidden="true" style={{ height: (first - 1) * ROW_H }} />
          {rows.map((s) => {
            const current = s === seq;
            const violation = d.kind(s) === EventKind.EvViolation;
            const dim = selectedTxn !== null && d.txn(s) !== selectedTxn;
            const node = d.kind(s) === EventKind.EvPhase || d.kind(s) === EventKind.EvEnd ? "run" : nodeName(d.node(s));
            const full = describeEvent(d, s);
            // The node is in its own column (or before the text when stacked), so the line starts with the verb.
            const text = withoutNode(full, node);
            return (
              <tr
                key={s}
                aria-rowindex={s + 1}
                aria-current={current ? "true" : undefined}
                className={`${current ? "bg-accent-bg outline-1 -outline-offset-1 outline-accent" : ""} ${dim ? "text-muted" : ""}`}
                style={{ height: ROW_H, color: violation ? "var(--violation)" : undefined }}
              >
                {/* Stacked rows run to two or three lines; the number sits on the first. */}
                <td className={stacked ? "px-2 py-1 align-top" : "px-2"}>
                  <TextButton
                    aria-label={`Go to event ${s}`}
                    onClick={() => {
                      run.controller.seek(s);
                      session.setFocus(s);
                    }}
                  >
                    {s}
                  </TextButton>
                </td>
                {stacked ? (
                  <td className="px-2 py-1 align-top">
                    <span className="block truncate text-muted">{formatAxisPoint(d.timeNs(s), run.model.endNs)}, {node}</span>
                    <span className="line-clamp-2 break-words" title={full}>{text}</span>
                  </td>
                ) : (
                  <>
                    <td className="truncate px-2">{formatAxisPoint(d.timeNs(s), run.model.endNs)}</td>
                    <td className="truncate px-2">{node}</td>
                    <td className="truncate px-2" title={full}>{text}</td>
                  </>
                )}
              </tr>
            );
          })}
          <tr aria-hidden="true" style={{ height: (total - last) * ROW_H }} />

        </tbody>
      </table>
    </div>
  );
}
