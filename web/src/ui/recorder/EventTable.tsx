import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { EventKind } from "../../gen/constants.ts";
import type { LoadedRun, RecorderSession } from "../../engine/session/recorderSession.ts";
import { describeEvent, withoutNode } from "../../engine/model/describe.ts";
import { nodeName } from "../../engine/model/ids.ts";
import { formatAxisPoint } from "../../engine/timeline/axis.ts";
import { Button, TextButton } from "../components/index.ts";
import { RowHeights } from "./rowHeights.ts";

const ROW = 28;
const DEFAULT_HEIGHT = 260;
const OVERSCAN = 8;
/** Rows a phone shows at once, in the page's own flow. */
const PAGE = 12;
/** Rows kept above the playhead's row when a page follows it. */
const LEAD = 3;

export interface EventTableProps {
  readonly id: string;
  readonly session: RecorderSession;
  readonly run: LoadedRun;
  readonly seq: number;
  readonly selectedTxn: bigint | null;
  /** Height of the scrolling region in CSS pixels. */
  readonly height?: number;
  /**
   * For narrow screens: each row stacks time and node over the event, and
   * the table shows a page of rows in the page's flow, with buttons for the
   * pages before and after, instead of a box that scrolls inside the page.
   */
  readonly stacked?: boolean;
}

/** What a row shows: the event's node, its text without the node, and the full text. */
function rowText(run: LoadedRun, s: number): { node: string; text: string; full: string } {
  const d = run.decoder;
  const node = d.kind(s) === EventKind.EvPhase || d.kind(s) === EventKind.EvEnd ? "run" : nodeName(d.node(s));
  const full = describeEvent(d, s);
  // The node is in its own column (or before the text when stacked), so the line starts with the verb.
  return { node, text: withoutNode(full, node), full };
}

/** Classes and style of an event's row: the current event outlined, other payments muted, a violation in its colour. */
function rowLook(run: LoadedRun, s: number, seq: number, selectedTxn: bigint | null) {
  const d = run.decoder;
  const current = s === seq;
  const dim = selectedTxn !== null && d.txn(s) !== selectedTxn;
  return {
    current,
    className: `${current ? "bg-accent-bg outline-1 -outline-offset-1 outline-accent" : ""} ${dim ? "text-muted" : ""}`,
    color: d.kind(s) === EventKind.EvViolation ? "var(--violation)" : undefined,
  };
}

function GoTo({ run, session, s, cause = false }: { readonly run: LoadedRun; readonly session: RecorderSession; readonly s: number; readonly cause?: boolean }) {
  return (
    <TextButton
      aria-label={cause ? `Go to event ${s}, the cause` : `Go to event ${s}`}
      onClick={() => {
        run.controller.seek(s);
        session.setFocus(s);
      }}
    >
      {s}
    </TextButton>
  );
}

/**
 * Text alternative to the timeline: every event as a table row, its text
 * wrapped, never cut. Only the rows
 * in view are in the DOM, so a 100,000-event trace stays cheap.
 */
export function EventTable(props: EventTableProps) {
  return props.stacked === true ? <PagedEvents {...props} /> : <ScrolledEvents {...props} />;
}

function ScrolledEvents({ id, session, run, seq, selectedTxn, height: view = DEFAULT_HEIGHT }: EventTableProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLTableSectionElement>(null);
  const [top, setTop] = useState(0);
  const d = run.decoder;
  const total = d.length;
  // The event text wraps instead of being cut (design review 10, J8), so rows differ in height: each is ROW high
  // until it has been in the DOM, then its measured height. Only the rows in view are rendered, as before.
  const heights = useMemo(() => new RowHeights(total, ROW), [total]);
  const [, setMeasured] = useState(0);

  // The scroll offset as last reported by a scroll event. Reading scrollTop
  // after each playback step would force a layout; this copy does not.
  const scrolled = useRef(0);

  // The event the table keeps in view: the playhead's, until the reader scrolls the table themselves. Rows measured
  // after a jump can move it, so each measurement checks it again.
  const following = useRef(0);
  const keepInView = useCallback(
    (s: number) => {
      const el = scrollRef.current;
      if (el === null || s < 1) return;
      const y = heights.top(s);
      const at = scrolled.current;
      if (y < at || y + heights.height(s) > at + view) {
        const next = Math.max(0, y - view / 2);
        el.scrollTop = next;
        scrolled.current = next;
        setTop(next);
      }
    },
    [heights, view],
  );

  // Keep the current event in view as the playhead moves.
  useEffect(() => {
    following.current = seq;
    keepInView(seq);
  }, [seq, keepInView]);

  const first = Math.max(1, heights.rowAt(top) - OVERSCAN);
  const last = Math.min(total, heights.rowAt(top + view) + OVERSCAN);
  const rows: number[] = [];
  for (let s = first; s <= last; s++) rows.push(s);

  // Record the heights of the rows rendered, after each new range and when the table's width changes; when one
  // differs from what was assumed, render again with it. Measured heights do not change, so this settles.
  const measure = useCallback(() => {
    const body = bodyRef.current;
    if (body === null) return;
    let changed = false;
    for (const tr of body.querySelectorAll<HTMLTableRowElement>("tr[data-seq]")) {
      // A row not laid out (the table hidden) reads 0: keep the estimate rather than a height it will not have.
      if (tr.offsetHeight > 0) changed = heights.set(Number(tr.dataset.seq), tr.offsetHeight) || changed;
    }
    if (!changed) return;
    setMeasured((n) => n + 1);
    keepInView(following.current);
  }, [heights, keepInView]);
  // A reader scrolling the table themselves: stop pulling the playhead's row back into view.
  useEffect(() => {
    const el = scrollRef.current;
    if (el === null) return;
    const release = () => {
      following.current = 0;
    };
    const events = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
    for (const e of events) el.addEventListener(e, release, { passive: true });
    return () => {
      for (const e of events) el.removeEventListener(e, release);
    };
  }, []);
  useLayoutEffect(measure, [measure, first, last]);
  useEffect(() => {
    const el = scrollRef.current;
    if (el === null || typeof ResizeObserver === "undefined") return;
    let width = el.clientWidth;
    const ro = new ResizeObserver(() => {
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      measure();
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
    };
  }, [measure]);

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
        {/* Narrow number, time, node, payment, and cause columns: the event text is what needs the width, and takes
            the rest of it. The payment and the event that caused this one fill a wide screen's row with what the
            text does not say (design review 7, finding 12), before the text so the cause sits beside the row's own
            number, not across the width of the table (design review 8, finding 21); on a narrower table they are
            hidden. */}
        <colgroup>
          <col style={{ width: "4rem" }} />
          <col style={{ width: "5.75rem" }} />
          <col style={{ width: "4rem" }} />
          <col className="hidden xl:table-column" style={{ width: "5rem" }} />
          <col className="hidden xl:table-column" style={{ width: "6.5rem" }} />
          <col />
        </colgroup>
        <thead className="sticky top-0 z-10 border-b border-border bg-surface">
          <tr aria-rowindex={1} className="text-left text-muted" style={{ height: ROW }}>
            <th scope="col" className="px-2 font-semibold">#</th>
            <th scope="col" className="px-2 font-semibold">Time</th>
            <th scope="col" className="px-2 font-semibold">Node</th>
            <th scope="col" className="hidden px-2 font-semibold xl:table-cell">Payment</th>
            <th scope="col" className="hidden px-2 font-semibold xl:table-cell">Caused by</th>
            <th scope="col" className="px-2 font-semibold">Event</th>
          </tr>
        </thead>
        <tbody ref={bodyRef}>
          <tr aria-hidden="true" style={{ height: heights.top(first) }} />
          {rows.map((s) => {
            const look = rowLook(run, s, seq, selectedTxn);
            const { node, text } = rowText(run, s);
            // Cells align to the top, so a wrapped event's number, time, and node sit on its first line.
            return (
              <tr key={s} data-seq={s} aria-rowindex={s + 1} aria-current={look.current ? "true" : undefined} className={`align-top ${look.className}`} style={{ height: ROW, color: look.color }}>
                <td className="px-2 py-1.5">
                  <GoTo run={run} session={session} s={s} />
                </td>
                <td className="truncate px-2 py-1.5">{formatAxisPoint(d.timeNs(s), run.model.endNs)}</td>
                <td className="truncate px-2 py-1.5">{node}</td>
                <td className="hidden truncate px-2 py-1.5 xl:table-cell">{d.txn(s) === 0n ? "" : `txn ${d.txn(s).toString()}`}</td>
                <td className="hidden px-2 py-1.5 xl:table-cell">
                  {d.causeSeq(s) > 0 && d.causeSeq(s) < s ? <GoTo run={run} session={session} s={d.causeSeq(s)} cause /> : null}
                </td>
                {/* Wrapped, never cut: a state hash breaks anywhere rather than running out of the cell. */}
                <td className="px-2 py-1.5 [overflow-wrap:anywhere]">{text}</td>
              </tr>
            );
          })}
          <tr aria-hidden="true" style={{ height: heights.total() - heights.top(last + 1) }} />
        </tbody>
      </table>
    </div>
  );
}

/** The first row of the page that shows `seq`, a few rows below the page's top. */
function pageFor(seq: number, total: number): number {
  return Math.max(1, Math.min(Math.max(1, total - PAGE + 1), seq - LEAD));
}

/**
 * A phone's event table: a page of rows in the page's own flow, so nothing
 * scrolls inside the scrolling page. The page follows the playhead when it
 * moves off the page; the buttons show the pages before and after.
 */
function PagedEvents({ id, session, run, seq, selectedTxn }: EventTableProps) {
  const d = run.decoder;
  const total = d.length;
  const [start, setStart] = useState(() => pageFor(seq, total));
  useEffect(() => {
    setStart((s) => (seq >= s && seq < s + PAGE ? s : pageFor(seq, total)));
  }, [seq, total]);
  const end = Math.min(total, start + PAGE - 1);
  const rows: number[] = [];
  for (let s = start; s <= end; s++) rows.push(s);

  return (
    <div id={id} className="ui-card" role="region" aria-label="Event table">
      <table className="num w-full table-fixed text-xs" aria-rowcount={total + 1}>
        <caption className="sr-only">Every event of the run, {total} rows, {PAGE} at a time. The current event is marked.</caption>
        <colgroup>
          <col style={{ width: "3.5rem" }} />
          <col />
        </colgroup>
        <thead className="border-b border-border bg-surface-2">
          <tr aria-rowindex={1} className="text-left text-muted">
            <th scope="col" className="px-2 py-2 font-semibold">#</th>
            <th scope="col" className="px-2 py-2 font-semibold">Time, node, and event</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((s) => {
            const look = rowLook(run, s, seq, selectedTxn);
            const { node, text, full } = rowText(run, s);
            // Every row has the same parts and padding: the time and node on one line, the event under it.
            return (
              <tr key={s} aria-rowindex={s + 1} aria-current={look.current ? "true" : undefined} className={`border-b border-border last:border-b-0 ${look.className}`} style={{ color: look.color }}>
                <td className="px-2 py-1.5 align-top leading-5">
                  <GoTo run={run} session={session} s={s} />
                </td>
                <td className="px-2 py-1.5 align-top leading-5">
                  <span className="block truncate text-muted">{formatAxisPoint(d.timeNs(s), run.model.endNs)}, {node}</span>
                  <span className="block break-words" title={full}>{text}</span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="flex items-center justify-between gap-2 border-t border-border px-2 py-1.5">
        <Button size="sm" variant="ghost" icon="chevron-up" disabled={start <= 1} onClick={() => { setStart(Math.max(1, start - PAGE)); }}>
          Earlier
        </Button>
        <span className="num text-xs text-muted">
          {start} to {end} of {total}
        </span>
        <Button size="sm" variant="ghost" icon="chevron-down" disabled={end >= total} onClick={() => { setStart(Math.min(Math.max(1, total - PAGE + 1), start + PAGE)); }}>
          Later
        </Button>
      </div>
    </div>
  );
}
