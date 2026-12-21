import { lazy, Suspense } from "react";
import type { DepartureBoards } from "../../engine/payment/board.ts";
import type { LoadedRun, RecorderSession } from "../../engine/session/recorderSession.ts";
import "./boards.css";

// The rows load on demand: the board sits below the yard and the train graph, so its face stays out of the first
// load's JavaScript.
const DepartureRows = lazy(() => import("./DepartureRows.tsx").then((m) => ({ default: m.DepartureRows })));

const DEFAULT_HEIGHT = 260;

export interface EventTableProps {
  readonly id: string;
  readonly session: RecorderSession;
  readonly run: LoadedRun;
  readonly seq: number;
  readonly selectedTxn: bigint | null;
  /** The run's departure boards (LoadedRun.boards): the board lists the selected payment's cars from its shared model. */
  readonly boards: DepartureBoards;
  /** Height of the board in CSS pixels: its caption, then a scroll box of whole rows. */
  readonly height?: number;
  /** For narrow screens: the stations go under the message, so a row needs three columns, not five. */
  readonly stacked?: boolean;
}

/**
 * The departure board: the text alternative of the yard and the train graph.
 * One row per message of the selected payment that has left (a car of its
 * shared model), the latest first, with when it left, where from and to, the
 * message, and its outcome so far, on a split-flap face. The row of the
 * playhead's move is marked; each row's time and outcome move the playhead to
 * the event that sent or ended the message.
 */
export function EventTable({ id, session, run, seq, selectedTxn, boards, height = DEFAULT_HEIGHT, stacked = false }: EventTableProps) {
  const board = boards.of(selectedTxn);
  if (board === null) {
    return (
      <div id={id} className="board p-4 text-sm text-muted" role="region" aria-label="Departure board">
        Select a payment to see the messages it sends.
      </div>
    );
  }
  return (
    <div id={id} className="board" role="region" aria-label="Departure board">
      <Suspense fallback={<p className="p-4 text-sm text-muted">Loading the departures.</p>}>
        <DepartureRows board={board} session={session} endNs={run.model.endNs} last={run.decoder.length} seq={seq} stacked={stacked} height={stacked ? null : height} />
      </Suspense>
    </div>
  );
}

