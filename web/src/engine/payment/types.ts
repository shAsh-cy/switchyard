import type { ConservationStatus } from "../state/ledgerView.ts";
import type { PaymentLedgerRow } from "./ledger.ts";

/**
 * The shared model of one payment, built once per run and payment from the
 * recorded trace (PaymentModel). Every view of the payment reads it: the
 * yard, the train graph, the step list, and the departure board. It only
 * folds recorded events; the simulator has made every decision already.
 */

/** An actor the payment involves, or the client that started it. */
export interface Station {
  readonly node: number;
  /** "psp", "switch", "bank2", "client". */
  readonly name: string;
  /** Its part in the payment: "payer PSP", "payer bank", "payee bank", "payer and payee bank"; empty when the name says it. */
  readonly role: string;
}

/**
 * The two sections between two stations, one per direction. Requests run
 * from `up`, the station nearer the client, to `down`; replies run back.
 */
export interface Link {
  readonly id: number;
  readonly up: number;
  readonly down: number;
}

export type CarKind = "request" | "reply";

/** One copy of one message on the network: a flight of the timeline model, from its send to its delivery or loss. */
export interface Car {
  /** Index in PaymentModel.cars, in send order. */
  readonly id: number;
  /** Index of the same flight in the run's TimelineModel. */
  readonly flight: number;
  readonly send: number;
  /** The delivery or drop; past the end of the trace when neither was recorded. */
  readonly end: number;
  readonly sendNs: number;
  readonly endNs: number | null;
  readonly from: number;
  readonly to: number;
  readonly link: number;
  readonly kind: CarKind;
  readonly msg: number;
  readonly msgId: bigint;
  /** "CreditReply". */
  readonly name: string;
  /** "CREDITED", "PENDING", or null for a request. */
  readonly outcome: string | null;
  /** "INSUFFICIENT_FUNDS" on a refusal, else null. */
  readonly reason: string | null;
  /** "CreditReply CREDITED": the name and the outcome. */
  readonly label: string;
  /** 1 for the first send of the message, 2 for its first re-send, and so on. */
  readonly trip: number;
  /** For a reply, the trip of the request it answers (SendTrips.answers); 0 for a request or a reply to none. */
  readonly answers: number;
  /** The payment's amount on a request that moves money (reserve, credit, commit, void), else null. */
  readonly load: bigint | null;
  readonly lost: boolean;
  /**
   * A copy the network made of one send: the delivery it flags as a duplicate, or, where no delivery is flagged
   * (every copy lost), each copy after the first.
   */
  readonly duplicate: boolean;
  readonly delayed: boolean;
  readonly reordered: boolean;
  /** Sent again from the outbox by a restarted station. */
  readonly redispatched: boolean;
  /** Delivered and ignored by the receiver: fenced, or a duplicate. */
  readonly ignored: boolean;
  /**
   * The last event at which the car stands in the yard: its end, or, for a car its receiver ignores, the event that
   * ignores it, so the step that says so shows the car at its station.
   */
  readonly until: number;
  /** Refused by a tombstone: answered with reason TOMBSTONED. */
  readonly refused: boolean;
  /** The switch's unsolicited terminal StatusReply (ADR 0016). */
  readonly notification: boolean;
}

/** Where a car is at a frame: on its section, held for a later delivery, at its destination, or lost on the way. */
export type CarPhase = "running" | "held" | "arrived" | "lost";

export interface CarAt {
  readonly car: Car;
  readonly phase: CarPhase;
}

/**
 * The aspect of a state's signal, the same for every actor: clear for a
 * completed outcome, danger for a failed one, reversed for money put back
 * (and tombstones), caution while the payment is in progress, dark before
 * the actor has a record.
 */
export type Aspect = "clear" | "caution" | "danger" | "reversed" | "dark";

/** Which of the actor's state machines a signal shows; a bank shows its debit side, its credit side, or both. */
export type SignalSide = "psp" | "switch" | "debit" | "credit";

export interface Signal {
  readonly side: SignalSide;
  readonly state: number;
  /** The state's name from the generated constants: "DEBIT_RESERVED", "NONE" before a record. */
  readonly name: string;
  readonly aspect: Aspect;
}

export interface StationAt {
  readonly station: Station;
  readonly signals: readonly Signal[];
  /** Crashed and not yet restarted. */
  readonly down: boolean;
  /** The frame's event is this station's restart. */
  readonly restarted: boolean;
  /** The frame's event belongs to the step in which this station committed state: the lock is closed before any car leaves. */
  readonly committing: boolean;
  /** A tombstone stands here for the payment (DEBIT_TOMBSTONE or CREDIT_CANCELLED). */
  readonly tombstone: boolean;
  /**
   * This station has answered a CreditCancel with CANCELLED and keeps no credit record of the payment: no
   * tombstone stands to refuse a late Credit (docs/PROTOCOL.md, tombstones).
   */
  readonly cancelledWithoutTombstone: boolean;
  /** How far this station's clock jumped at the frame's event, in ns, else 0. */
  readonly clockJumpNs: number;
}

/** One transition of the switch: its event and the states it went from and to. */
export interface RouteStep {
  readonly seq: number;
  readonly from: number;
  readonly to: number;
}

/** The switch's route through its states (docs/PROTOCOL.md section 4). */
export interface RouteAt {
  readonly state: number;
  /** Indices into diagramEdges (model/stateDiagram.ts) of the transitions taken so far, in order. */
  readonly taken: readonly number[];
  /** The transitions taken so far, in order. */
  readonly transitions: readonly RouteStep[];
}

/** A deadline the trace shows firing: armed by one event, fired by a timer event. */
export interface Deadline {
  /** The timer event that fires it. */
  readonly seq: number;
  /** The event that armed it (the timer's cause). */
  readonly armed: number;
  readonly node: number;
  readonly timer: number;
  /** "credit deadline". */
  readonly name: string;
  readonly dueNs: number;
  /** The link the deadline guards, or -1. */
  readonly link: number;
  /** Ignored when it fired: the payment had moved on. */
  readonly stale: boolean;
  /**
   * For a stale deadline, the event from which it is stale: its station's last change of state before it fires, after
   * which the station no longer waits on it. 0 for a deadline that is not stale.
   */
  readonly staleFrom: number;
}

export interface DeadlineAt {
  readonly deadline: Deadline;
  /** The frame's event is the deadline firing. */
  readonly fired: boolean;
  /** Still armed, but its station has moved on and will ignore it (Deadline.staleFrom). */
  readonly stale: boolean;
}

/** A partitioned link: no car crosses from `from` to `to` (and back, unless one-way). */
export interface Blockage {
  readonly link: number;
  readonly from: number;
  readonly to: number;
  readonly oneWay: boolean;
}

export interface Violation {
  readonly seq: number;
  readonly invariant: number;
  /** "I3 atomicity". */
  readonly name: string;
  readonly node: number;
  /** The car whose delivery led to the violation, when its causal chain has one. */
  readonly car: Car | null;
}

/**
 * What one event changes in the payment's picture. Every event kind maps to
 * one (EVENT_PARTS), so a view that draws every part draws every kind.
 */
export type PaymentPart = "none" | "signal" | "ledger" | "fence" | "car" | "timer" | "power" | "block" | "clock" | "phase" | "alarm" | "end" | "prune";

/** The payment after one event: what every view draws at that playhead. */
export interface PaymentFrame {
  /** The event; 0 before the payment. */
  readonly seq: number;
  readonly timeNs: number;
  readonly part: PaymentPart;
  /** Index into PaymentModel.captions of the story step in effect, -1 before the first. */
  readonly step: number;
  /** The simulator phase (gen Phase), 0 before the first. */
  readonly phase: number;
  readonly cars: readonly CarAt[];
  /** In the order of PaymentModel.stations. */
  readonly stations: readonly StationAt[];
  readonly route: RouteAt;
  /** Deadlines armed and not yet fired, and the one firing at this event. */
  readonly deadlines: readonly DeadlineAt[];
  readonly blocked: readonly Blockage[];
  /** The payment's accounts (ledger.ts), null before its Pay is sent. */
  readonly ledger: readonly PaymentLedgerRow[] | null;
  /** The run's conservation status after this event (ledgerView.conservation). */
  readonly conservation: ConservationStatus;
  /** Customer money plus holds less the initial total, over the run, after this event. */
  readonly drift: bigint;
  readonly violation: Violation | null;
}
