import { memo, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from "react";
import { BoardFace, MESSAGE_CELLS, narrowWidths, wideWidths, type FaceRow } from "../../engine/board/boardFace.ts";
import type { FlapFace } from "../../engine/board/splitFlap.ts";
import type { DepartureBoard } from "../../engine/payment/board.ts";
import type { RecorderSession } from "../../engine/session/recorderSession.ts";
import { formatAxisPoint } from "../../engine/timeline/axis.ts";
import { TextButton } from "../components/index.ts";

/**
 * A face of the board: one fixed cell per character, on one line. Screen readers read the
 * words (the hidden text, or the button's name around it), never the cells. A text cut to
 * its column shows whole in a tooltip.
 * A flipping cell carries the old character's top half on a leaf that falls
 * away over the new one (boards.css); settled, it is the new character alone.
 */
function Face({ face, flipAt }: { readonly face: FlapFace; readonly flipAt: number }) {
  return (
    // Keyed by the event that flips it, a face that flips is a new element, so its animation runs once.
    <span key={flipAt} className="board-flap" title={face.cut ? face.text : undefined} data-flips={face.flips ? "true" : undefined} data-text={face.text}>
      <span className="sr-only">{face.text}</span>
      <span aria-hidden="true">
        {face.words.map((word, w) => (
          <span key={w} className="flap-word">
            {word.map((c, i) =>
              c.from === null ? (
                <span key={i} className="flap-cell">{c.ch}</span>
              ) : (
                <span key={i} className="flap-cell" data-flip="true" style={{ "--flap-delay": `${String(c.delayMs)}ms` } as CSSProperties}>
                  {c.ch}
                  <span className="flap-leaf">{c.from}</span>
                </span>
              ),
            )}
          </span>
        ))}
      </span>
    </span>
  );
}

/**
 * A face that moves the playhead to event `to`: framed as a key with a mark after it, the same in every state but
 * focus and hover, with "Go to event N" as its tooltip. Its name starts with the words it shows (WCAG 2.5.3), so a
 * voice command by them reaches it.
 */
function Go({ face, flipAt, to, name, onGo }: { readonly face: FlapFace; readonly flipAt: number; readonly to: number; readonly name: string; readonly onGo: () => void }) {
  return (
    <span className="board-go">
      <TextButton aria-label={`${face.text}: go to event ${String(to)}, ${name}`} title={`Go to event ${String(to)}`} onClick={onGo}>
        <Face face={face} flipAt={flipAt} />
      </TextButton>
    </span>
  );
}

export interface DepartureRowsProps {
  readonly board: DepartureBoard;
  readonly session: RecorderSession;
  readonly endNs: number;
  readonly last: number;
  readonly seq: number;
  readonly stacked: boolean;
}

/**
 * How many of the board's cells the column under `head` holds: the width of a cell (the hidden one in the header) and
 * its gap, into the column's width inside its padding. 0 until laid out.
 */
function cellsIn(head: HTMLElement, cell: HTMLElement): number {
  const pitch = cell.getBoundingClientRect().width + 1;
  const style = getComputedStyle(head);
  const inner = head.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  return pitch > 1 && inner > 0 ? Math.floor(inner / pitch) : 0;
}

/** The message column's cells, measured from its header as the board's width changes. */
function useMessageCells(head: RefObject<HTMLElement | null>, cell: RefObject<HTMLElement | null>): number {
  const [cells, setCells] = useState(MESSAGE_CELLS);
  useLayoutEffect(() => {
    const h = head.current;
    const c = cell.current;
    if (h === null || c === null || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const n = cellsIn(h, c);
      if (n > 0) setCells(n);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(h);
    return () => { ro.disconnect(); };
  }, [head, cell]);
  return cells;
}

/**
 * The departure board's table (EventTable.tsx): the rows of the payment's messages on a split-flap face, one line
 * each. The message column holds as many cells as its width has room for; a longer message ends on an ellipsis cell.
 */
export function DepartureRows({ board, session, endNs, last, seq, stacked }: DepartureRowsProps) {
  const head = useRef<HTMLTableCellElement>(null);
  const probe = useRef<HTMLSpanElement>(null);
  const cells = useMessageCells(head, probe);
  const face = useMemo(() => new BoardFace(board, (ns) => formatAxisPoint(ns, endNs), stacked ? narrowWidths(cells) : wideWidths(cells)), [board, endNs, stacked, cells]);
  const rows = face.rows(seq, last);
  const total = board.rows.length;
  return (
    <table className="board-departures num w-full table-fixed text-sm" data-stacked={stacked ? "true" : undefined} aria-rowcount={total + 1}>
      <caption className="board-caption">
        Departures of txn {board.model.txn.toString()}: {rows.length} of {total} messages sent, the latest first. A time or an outcome goes to its event.
      </caption>
      <colgroup>
        <col className="board-col-time" />
        {!stacked && <col className="board-col-station" />}
        {!stacked && <col className="board-col-station" />}
        <col />
        <col className={stacked ? "board-col-outcome-narrow" : "board-col-outcome"} />
      </colgroup>
      <thead>
        <tr aria-rowindex={1} className="text-left">
          <th scope="col">Time</th>
          {!stacked && <th scope="col">From</th>}
          {!stacked && <th scope="col">To</th>}
          <th scope="col" ref={head}>
            {stacked ? "Message, from and to" : "Message"}
            <span ref={probe} className="flap-cell board-probe" aria-hidden="true" />
          </th>
          <th scope="col">Outcome</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <Row key={r.id} row={r} session={session} stacked={stacked} />
        ))}
      </tbody>
    </table>
  );
}

/** A row re-renders only when one of its faces or its marks change: still faces keep their identity (SplitFlap). */
const Row = memo(function Row({ row: r, session, stacked }: { readonly row: FaceRow; readonly session: RecorderSession; readonly stacked: boolean }) {
  const message = r.message.text;
  return (
    <tr aria-rowindex={r.index + 2} aria-current={r.current ? "true" : undefined} className="align-top">
      <td>
        <Go face={r.time} flipAt={r.flipAt} to={r.send} name={`where ${r.from.text} sends ${message}`} onGo={() => { session.select(r.send); }} />
      </td>
      {!stacked && <td><Face face={r.from} flipAt={r.flipAt} /></td>}
      {!stacked && <td><Face face={r.to} flipAt={r.flipAt} /></td>}
      <td>
        <Face face={r.message} flipAt={r.flipAt} />
        {stacked && (
          <span className="board-route">
            <Face face={r.route} flipAt={r.flipAt} />
          </span>
        )}
      </td>
      <td>
        {r.ended ? (
          <Go face={r.outcome} flipAt={r.flipAt} to={r.end} name={`where ${message} ends`} onGo={() => { session.select(r.end); }} />
        ) : (
          <Face face={r.outcome} flipAt={r.flipAt} />
        )}
      </td>
    </tr>
  );
}, (a, b) => a.session === b.session && a.stacked === b.stacked && sameRow(a.row, b.row));

function sameRow(a: FaceRow, b: FaceRow): boolean {
  return a.id === b.id && a.flipAt === b.flipAt && a.ended === b.ended && a.current === b.current && a.outcome === b.outcome && a.message === b.message && a.route === b.route && a.time === b.time;
}
