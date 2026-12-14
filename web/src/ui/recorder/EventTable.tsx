import { useState } from "react";
import { DepartureBoards, type BoardStatus, type DepartureBoard } from "../../engine/payment/board.ts";
import type { PaymentModels } from "../../engine/payment/models.ts";
import type { Aspect } from "../../engine/payment/types.ts";
import type { LoadedRun, RecorderSession } from "../../engine/session/recorderSession.ts";
import { formatAxisPoint } from "../../engine/timeline/axis.ts";
import { TextButton } from "../components/index.ts";
import "./boards.css";

const DEFAULT_HEIGHT = 260;

export interface EventTableProps {
  readonly id: string;
  readonly session: RecorderSession;
  readonly run: LoadedRun;
  readonly seq: number;
  readonly selectedTxn: bigint | null;
  /** The run's payment models: the board lists the selected payment's cars from its shared model. */
  readonly payments: PaymentModels;
  /** Height of the scrolling region in CSS pixels. */
  readonly height?: number;
  /** For narrow screens: the stations go under the message, so a row needs three columns, not five. */
  readonly stacked?: boolean;
}

/** The text colour of an aspect on the board's plates: the yard's signal colours, plain text for no aspect. */
const ASPECT_TEXT: Readonly<Record<Aspect, string>> = {
  clear: "var(--yard-clear)",
  caution: "var(--yard-caution)",
  danger: "var(--yard-danger)",
  reversed: "var(--yard-reversed)",
  dark: "var(--text)",
};

/** Words on the board: monospace tiles, flapping once when their row changes at the playhead's event. */
function Flap({ text, changed, color }: { readonly text: string; readonly changed: boolean; readonly color?: string }) {
  // Keyed by its text, a word that changes is a new element, so its flap runs once, from CSS, and never again.
  return (
    <span key={text} className="board-flap" data-changed={changed ? "true" : undefined} style={{ color }}>
      {text}
    </span>
  );
}

function Status({ status, changed }: { readonly status: BoardStatus; readonly changed: boolean }) {
  return <Flap text={status.text} changed={changed} color={ASPECT_TEXT[status.aspect]} />;
}

/**
 * The departure board: the text alternative of the yard and the train graph.
 * One row per message of the selected payment that has left (a car of its
 * shared model), the latest first, with when it left, where from and to, the
 * message, and its outcome so far. The row of the playhead's move is marked;
 * each row's time and outcome move the playhead to the event that sent or
 * ended the message.
 */
export function EventTable({ id, session, run, seq, selectedTxn, payments, height = DEFAULT_HEIGHT, stacked = false }: EventTableProps) {
  const [boards] = useState(() => new DepartureBoards(payments));
  const board = boards.of(selectedTxn);
  if (board === null) {
    return (
      <div id={id} className="board p-4 text-sm text-muted" role="region" aria-label="Departure board">
        Select a payment to see the messages it sends.
      </div>
    );
  }
  return (
    <div id={id} className="board overflow-auto" style={stacked ? undefined : { maxHeight: height }} role="region" aria-label="Departure board">
      <Rows board={board} session={session} endNs={run.model.endNs} last={run.decoder.length} seq={seq} stacked={stacked} />
    </div>
  );
}

interface RowsProps {
  readonly board: DepartureBoard;
  readonly session: RecorderSession;
  readonly endNs: number;
  readonly last: number;
  readonly seq: number;
  readonly stacked: boolean;
}

function Rows({ board, session, endNs, last, seq, stacked }: RowsProps) {
  const shown = board.shown(seq);
  const current = board.current(seq);
  const total = board.rows.length;
  const order: number[] = [];
  for (let i = shown - 1; i >= 0; i--) order.push(i);
  return (
    <table className="num w-full table-fixed text-xs" aria-rowcount={total + 1}>
      <caption className="board-caption">
        Departures of txn {board.model.txn.toString()}: {shown} of {total} messages sent, the latest first.
      </caption>
      <colgroup>
        <col style={{ width: "6.5rem" }} />
        {!stacked && <col style={{ width: "4.5rem" }} />}
        {!stacked && <col style={{ width: "4.5rem" }} />}
        <col />
        <col />
      </colgroup>
      <thead>
        <tr aria-rowindex={1} className="text-left">
          <th scope="col">Time</th>
          {!stacked && <th scope="col">From</th>}
          {!stacked && <th scope="col">To</th>}
          <th scope="col">{stacked ? "Message, from and to" : "Message"}</th>
          <th scope="col">Outcome</th>
        </tr>
      </thead>
      <tbody>
        {order.map((i) => {
          const r = board.rows[i];
          if (r === undefined) return null;
          const changed = board.changed(i, seq);
          const status = board.status(i, seq);
          const ended = r.car.end <= Math.min(seq, last);
          const isCurrent = i === current;
          return (
            <tr key={r.car.id} aria-rowindex={i + 2} aria-current={isCurrent ? "true" : undefined} className="align-top">
              <td>
                <TextButton aria-label={`Go to event ${String(r.car.send)}, where ${r.from} sends ${r.message}`} onClick={() => { session.select(r.car.send); }}>
                  {formatAxisPoint(r.car.sendNs, endNs)}
                </TextButton>
              </td>
              {!stacked && <td><Flap text={r.from} changed={false} /></td>}
              {!stacked && <td><Flap text={r.to} changed={false} /></td>}
              <td>
                <Flap text={r.message} changed={changed && r.car.send === seq} />
                {stacked && <span className="block text-muted">{r.from} to {r.to}</span>}
              </td>
              <td>
                {ended ? (
                  <TextButton aria-label={`Go to event ${String(r.car.end)}, where ${r.message} ends: ${status.text}`} onClick={() => { session.select(r.car.end); }}>
                    <Status status={status} changed={changed} />
                  </TextButton>
                ) : (
                  <Status status={status} changed={changed} />
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
