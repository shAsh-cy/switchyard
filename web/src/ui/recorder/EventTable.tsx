import { useEffect, useRef, useState } from "react";
import { EventKind } from "../../gen/constants.ts";
import type { LoadedRun, RecorderSession } from "../../engine/session/recorderSession.ts";
import { describeEvent } from "../../engine/model/describe.ts";
import { nodeName } from "../../engine/model/ids.ts";
import { formatTimeNs } from "../../engine/model/units.ts";
import { TextButton } from "../components/index.ts";

const ROW = 28;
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
}

/**
 * Text alternative to the timeline: every event as a table row. Only the rows
 * in view are in the DOM, so a 100,000-event trace stays cheap.
 */
export function EventTable({ id, session, run, seq, selectedTxn, height: view = DEFAULT_HEIGHT }: EventTableProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(0);
  const d = run.decoder;
  const total = d.length;

  // Keep the current event in view as the playhead moves.
  useEffect(() => {
    const el = scrollRef.current;
    if (el === null || seq < 1) return;
    const y = (seq - 1) * ROW;
    if (y < el.scrollTop || y + ROW > el.scrollTop + view) {
      el.scrollTop = Math.max(0, y - view / 2);
      setTop(el.scrollTop);
    }
  }, [seq, view]);

  const first = Math.max(1, Math.floor(top / ROW) + 1 - OVERSCAN);
  const last = Math.min(total, Math.ceil((top + view) / ROW) + OVERSCAN);
  const rows: number[] = [];
  for (let s = first; s <= last; s++) rows.push(s);

  return (
    <div
      id={id}
      ref={scrollRef}
      className="ui-card overflow-auto"
      style={{ height: view }}
      onScroll={(e) => {
        setTop(e.currentTarget.scrollTop);
      }}
      role="region"
      aria-label="Event table"
    >
      <table className="num w-full table-fixed text-xs" aria-rowcount={total + 1}>
        <caption className="sr-only">Every event of the run, {total} rows. The current event is marked.</caption>
        <colgroup>
          <col style={{ width: "5.5rem" }} />
          <col style={{ width: "7rem" }} />
          <col style={{ width: "5rem" }} />
          <col />
        </colgroup>
        <thead className="sticky top-0 z-10 border-b border-border bg-surface">
          <tr aria-rowindex={1} className="text-left text-muted" style={{ height: ROW }}>
            <th scope="col" className="px-2 font-semibold">#</th>
            <th scope="col" className="px-2 font-semibold">Time</th>
            <th scope="col" className="px-2 font-semibold">Node</th>
            <th scope="col" className="px-2 font-semibold">Event</th>
          </tr>
        </thead>
        <tbody>
          <tr aria-hidden="true" style={{ height: (first - 1) * ROW }} />
          {rows.map((s) => {
            const current = s === seq;
            const violation = d.kind(s) === EventKind.EvViolation;
            const dim = selectedTxn !== null && d.txn(s) !== selectedTxn;
            return (
              <tr
                key={s}
                aria-rowindex={s + 1}
                aria-current={current ? "true" : undefined}
                className={`${current ? "bg-accent-bg outline-1 -outline-offset-1 outline-accent" : ""} ${dim ? "text-muted" : ""}`}
                style={{ height: ROW, color: violation ? "var(--violation)" : undefined }}
              >
                <td className="px-2">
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
                <td className="truncate px-2">{formatTimeNs(d.timeNs(s))}</td>
                <td className="truncate px-2">{d.kind(s) === EventKind.EvPhase || d.kind(s) === EventKind.EvEnd ? "run" : nodeName(d.node(s))}</td>
                <td className="truncate px-2" title={describeEvent(d, s)}>
                  {violation ? "VIOLATION: " : ""}
                  {describeEvent(d, s)}
                </td>
              </tr>
            );
          })}
          <tr aria-hidden="true" style={{ height: (total - last) * ROW }} />
        </tbody>
      </table>
    </div>
  );
}
