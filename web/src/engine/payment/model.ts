import { EventKind, FlagAsymmetric, FlagDelayed, FlagDuplicate, FlagReordered, MsgKind, NodeID, Reason, Result, TimerKind } from "../../gen/constants.ts";
import { invariantName, isDeadline, isNotification, isReply, messageResult, msgName, stateName, timerName } from "../model/describe.ts";
import { postingStep } from "../model/ids.ts";
import { diagramEdges } from "../model/stateDiagram.ts";
import type { CheckpointIndex } from "../state/checkpoints.ts";
import { conservation } from "../state/ledgerView.ts";
import type { ReplayState, TxnView } from "../state/replay.ts";
import { lowerBound, upperBound, type TraceIndex } from "../state/traceIndex.ts";
import type { Band, TimelineModel } from "../timeline/model.ts";
import type { TraceDecoder } from "../trace/decoder.ts";
import { storyCaptions, type Caption } from "./captions.ts";
import { environmentOf, paymentFacts, paymentStations, type PaymentFacts } from "./facts.ts";
import { paymentLedger } from "./ledger.ts";
import { aspectOf, isTombstone, partAt } from "./parts.ts";
import { storyPace } from "./pace.ts";
import { SendTrips } from "./trips.ts";
import type { Pace } from "../playback/controller.ts";
import type {
  Blockage,
  Car,
  CarAt,
  Deadline,
  DeadlineAt,
  Link,
  PaymentFrame,
  RouteAt,
  RouteStep,
  Signal,
  SignalSide,
  Station,
  StationAt,
  Violation,
} from "./types.ts";

/** What a payment model is built from: the indexes a loaded run already holds (LoadedRun). */
export interface PaymentSources {
  readonly decoder: TraceDecoder;
  readonly index: TraceIndex;
  /** The run's timeline model: its flights, crash bands, partitions, and lanes. */
  readonly model: TimelineModel;
  readonly checkpoints: CheckpointIndex;
}

/**
 * The shared model of one payment (types.ts): its stations, links, cars,
 * deadlines, and story steps, and a frame after every event that changes
 * its picture. Built once per run and payment; `frameAt` answers any
 * playhead in O(log n) and allocates nothing.
 */
export class PaymentModel {
  readonly txn: bigint;
  readonly facts: PaymentFacts | null;
  /** Client, PSP, switch, then the payment's banks in bank order. */
  readonly stations: readonly Station[];
  /** client-psp, psp-switch, then switch to each bank in station order. */
  readonly links: readonly Link[];
  /** In send order; also the rows of a departure board. */
  readonly cars: readonly Car[];
  readonly deadlines: readonly Deadline[];
  /** The story steps (narration), one caption per step. */
  readonly captions: readonly Caption[];
  /** The event of each story step, in order. */
  readonly steps: readonly number[];
  /** How story playback walks the steps (storyPace): a stop at each, timed so the story fits its budget. */
  readonly pace: Pace;
  /** frames[0] is the picture before the payment (seq 0); then one per event that changes it, in order. */
  readonly frames: readonly PaymentFrame[];
  private readonly frameSeqs: Int32Array;
  /** The picture before the payment, frames[0]. */
  private readonly before: PaymentFrame;
  private readonly sendSeqs: Int32Array;

  constructor(src: PaymentSources, txn: bigint) {
    const b = new Builder(src, txn);
    this.txn = txn;
    this.facts = b.facts;
    this.stations = b.stations;
    this.links = b.links;
    this.cars = b.cars;
    this.deadlines = b.deadlines;
    this.captions = b.captions();
    this.steps = this.captions.map((c) => c.seq);
    this.pace = storyPace(this.captions);
    this.frames = b.frames(this.steps);
    this.before = this.frames[0] ?? b.frame(0, null, this.steps);
    this.frameSeqs = Int32Array.from(this.frames, (f) => f.seq);
    this.sendSeqs = Int32Array.from(this.cars, (c) => c.send);
  }

  /** The frame in effect at event `seq`: the last one at or before it. */
  frameAt(seq: number): PaymentFrame {
    return this.frames[Math.max(0, upperBound(this.frameSeqs, seq) - 1)] ?? this.before;
  }

  /** How many cars have left by event `seq`: the departure board shows cars[0, departed). */
  departed(seq: number): number {
    return upperBound(this.sendSeqs, seq);
  }

  /** The station of a node, or undefined when the payment does not involve it. */
  station(node: number): Station | undefined {
    return this.stations.find((s) => s.node === node);
  }
}

/** Time left on a deadline at virtual time `nowNs`, never below 0. */
export function remainingNs(d: Deadline, nowNs: number): number {
  return Math.max(0, d.dueNs - nowNs);
}

/** Collects the static parts of a payment, then walks its events once to build the frames. */
class Builder {
  readonly facts: PaymentFacts | null;
  readonly stations: Station[];
  readonly links: Link[];
  readonly cars: Car[];
  readonly deadlines: Deadline[];
  private readonly src: PaymentSources;
  private readonly d: TraceDecoder;
  private readonly txn: bigint;
  private readonly events: readonly number[];
  private readonly nodes: Set<number>;
  /** What happens to the stations while the payment is open (environmentOf): steps and frames both take it. */
  private readonly environment: readonly number[];
  private readonly trips: SendTrips;
  /** The first CancelReply CANCELLED each station sent for the payment, by node. */
  private readonly cancels = new Map<number, number>();

  constructor(src: PaymentSources, txn: bigint) {
    this.src = src;
    this.d = src.decoder;
    this.txn = txn;
    this.events = src.index.eventsOf(txn);
    this.facts = paymentFacts(this.d, this.events, txn);
    this.stations = paymentStations(this.facts, this.d.header.bankCount);
    this.nodes = new Set(this.stations.map((s) => s.node));
    this.trips = new SendTrips(this.d, this.events);
    // Each station after the client hangs off the one before it on the way from the client: the PSP off the
    // client, the switch off the PSP, every bank off the switch.
    this.links = this.stations.slice(1).map((s, id) => ({ id, up: upstream(s.node), down: s.node }));
    this.environment = environmentOf(this.d, this.events, this.nodes, this.links);
    this.cars = this.buildCars();
    this.deadlines = this.buildDeadlines();
    for (const s of this.events) {
      const n = this.d.node(s);
      if (this.cancels.has(n) || this.d.kind(s) !== EventKind.EvSend || this.d.msg(s) !== MsgKind.MsgCancelReply) continue;
      if (this.d.result(s) === Result.ResultCancelled) this.cancels.set(n, s);
    }
  }

  linkOf(a: number, b: number): number {
    return this.links.find((l) => (l.up === a && l.down === b) || (l.up === b && l.down === a))?.id ?? -1;
  }

  /** The send of the client request that started the payment: the cause of the cause of its first event. */
  private clientSend(): number {
    const d = this.d;
    const first = this.events[0] ?? 0;
    const deliver = first >= 1 ? d.causeSeq(first) : 0;
    if (deliver < 1 || d.kind(deliver) !== EventKind.EvDeliver || d.msg(deliver) !== MsgKind.MsgClientPay) return 0;
    return d.causeSeq(deliver);
  }

  private buildCars(): Car[] {
    const d = this.d;
    const tl = this.src.model;
    const flights = [...tl.flightsOf(this.txn)];
    const client = this.clientSend();
    if (client >= 1) {
      for (let i = lowerBound(tl.flightSend, client); tl.flightSend[i] === client; i++) flights.push(i);
    }
    flights.sort((a, b) => a - b);
    const trips = this.trips;
    /** The event that ignores each ignored delivery, by the delivery. */
    const fenced = new Map<number, number>();
    const tombstoned = new Set<number>();
    for (const s of this.events) {
      const k = d.kind(s);
      if (k === EventKind.EvIgnored && d.msg(s) !== MsgKind.MsgNone) fenced.set(d.causeSeq(s), s);
      if (k === EventKind.EvSend && isReply(d.msg(s)) && d.stateFrom(s) === Reason.ReasonTombstoned) tombstoned.add(d.causeSeq(s));
    }
    // A send the network copied has a flight per copy; where no delivery is flagged a duplicate, the later copies are.
    const copies = new Map<number, { seen: number; flagged: boolean }>();
    for (const flight of flights) {
      const send = tl.flightSend[flight] ?? 0;
      const end = tl.flightEnd[flight] ?? 0;
      const c = copies.get(send) ?? { seen: 0, flagged: false };
      c.flagged ||= end <= d.length && (d.flags(end) & FlagDuplicate) !== 0;
      copies.set(send, c);
    }
    const cars: Car[] = [];
    for (const flight of flights) {
      const send = tl.flightSend[flight] ?? 0;
      const end = tl.flightEnd[flight] ?? 0;
      const from = d.node(send);
      const to = d.peer(send);
      const link = this.linkOf(from, to);
      if (link < 0) continue;
      const msg = d.msg(send);
      const name = msgName(msg);
      const r = messageResult(d, send);
      const arrived = end <= d.length;
      const flags = arrived ? d.flags(end) : 0;
      const copy = copies.get(send) ?? { seen: 0, flagged: true };
      const later = copy.seen++ > 0;
      cars.push({
        id: cars.length,
        flight,
        send,
        end,
        sendNs: d.timeNs(send),
        endNs: arrived ? d.timeNs(end) : null,
        from,
        to,
        link,
        kind: isReply(msg) ? "reply" : "request",
        msg,
        msgId: d.msgId(send),
        name,
        outcome: r.outcome,
        reason: r.reason,
        label: r.outcome === null ? name : `${name} ${r.outcome}`,
        trip: trips.trip(send),
        answers: isReply(msg) ? trips.answers(send) : 0,
        load: postingStep(msg) !== "opening" && this.facts !== null ? this.facts.amount : null,
        lost: arrived && d.kind(end) === EventKind.EvDrop,
        duplicate: (flags & FlagDuplicate) !== 0 || (!copy.flagged && later),
        delayed: (flags & FlagDelayed) !== 0,
        reordered: (flags & FlagReordered) !== 0,
        redispatched: cause(d, send, EventKind.EvRestart),
        ignored: arrived && fenced.has(end),
        until: arrived ? Math.max(end, fenced.get(end) ?? end) : end,
        refused: arrived && tombstoned.has(end),
        notification: isNotification(d, send),
      });
    }
    return cars;
  }

  private buildDeadlines(): Deadline[] {
    const d = this.d;
    const out: Deadline[] = [];
    for (const s of this.events) {
      if (d.kind(s) !== EventKind.EvTimer || !isDeadline(d.result(s))) continue;
      const timer = d.result(s);
      const node = d.node(s);
      const next = s + 1;
      const stale = next <= d.length && d.kind(next) === EventKind.EvIgnored && d.causeSeq(next) === s;
      let staleFrom = 0;
      if (stale) {
        for (const e of this.events) {
          if (e <= d.causeSeq(s)) continue;
          if (e >= s) break;
          if (d.kind(e) === EventKind.EvTransition && d.node(e) === node) staleFrom = e;
        }
      }
      out.push({
        seq: s,
        armed: d.causeSeq(s),
        node,
        timer,
        name: timerName(timer),
        dueNs: d.timeNs(s),
        link: this.guarded(timer),
        stale,
        staleFrom,
      });
    }
    return out;
  }

  /** The link a deadline guards: the remitter's for the reserve deadline, the beneficiary's for the credit deadline, the client's for the client deadline. */
  private guarded(timer: number): number {
    const f = this.facts;
    if (timer === TimerKind.TimerClientDeadline) return this.linkOf(NodeID.NodeClient, NodeID.NodePSP);
    if (f === null) return -1;
    return this.linkOf(NodeID.NodeSwitch, timer === TimerKind.TimerReserveDeadline ? f.remitter : f.beneficiary);
  }

  /** The story's captions, told from the parts built here (captions.ts). */
  captions(): Caption[] {
    return storyCaptions({
      decoder: this.d,
      events: this.events,
      environment: this.environment,
      facts: this.facts,
      trips: this.trips,
      cars: this.cars,
      deadlines: this.deadlines,
    });
  }

  /**
   * Every event that changes the payment's picture: its own, its cars', its
   * environment's (the same events its story tells), and the run's phases
   * while it is open.
   */
  private frameSeqs(): number[] {
    const d = this.d;
    const seqs = new Set<number>(this.events);
    for (const s of this.environment) seqs.add(s);
    for (const c of this.cars) {
      seqs.add(c.send);
      if (c.end <= d.length) seqs.add(c.end);
      if (c.until <= d.length) seqs.add(c.until);
    }
    const first = this.events[0] ?? 1;
    const last = this.events.at(-1) ?? 0;
    for (let s = first; s <= last; s++) if (d.kind(s) === EventKind.EvPhase) seqs.add(s);
    return [...seqs].sort((a, b) => a - b);
  }

  /** The frames: frames[0] before the payment, then one per event of frameSeqs, in order. `steps` are the story's step events. */
  frames(steps: readonly number[]): PaymentFrame[] {
    const d = this.d;
    const seqs = this.frameSeqs();
    const out: PaymentFrame[] = [this.frame(0, null, steps)];
    if (seqs.length === 0) return out;
    const state = this.src.checkpoints.stateAt((seqs[0] ?? 1) - 1);
    for (const seq of seqs) {
      for (let s = state.seq + 1; s <= seq; s++) state.apply(d, s);
      out.push(this.frame(seq, state, steps));
    }
    return out;
  }

  frame(seq: number, state: ReplayState | null, steps: readonly number[]): PaymentFrame {
    const d = this.d;
    const t = state?.txns.get(this.txn);
    const c = state === null ? null : conservation(state);
    return {
      seq,
      timeNs: seq >= 1 ? d.timeNs(seq) : 0,
      part: seq >= 1 ? partAt(d, seq) : "none",
      step: upperBound(steps, seq) - 1,
      phase: state?.phase ?? 0,
      cars: this.carsAt(seq),
      stations: this.stations.map((s) => this.stationAt(s, seq, t)),
      route: routeOf(d, t),
      deadlines: this.deadlinesAt(seq),
      blocked: seq >= 1 ? this.blockedAt(seq) : [],
      ledger: state === null || this.facts === null ? null : paymentLedger(state, d, this.events, seq, this.facts),
      conservation: c?.status ?? "balanced",
      drift: c?.summary.customerDrift ?? 0n,
      violation: this.violationAt(seq),
    };
  }

  private carsAt(seq: number): CarAt[] {
    const out: CarAt[] = [];
    for (const car of this.cars) {
      if (car.send > seq || car.until < seq) continue;
      if (seq >= car.end) out.push({ car, phase: car.lost ? "lost" : "arrived" });
      else out.push({ car, phase: car.delayed || car.reordered ? "held" : "running" });
    }
    return out;
  }

  private stationAt(station: Station, seq: number, t: TxnView | undefined): StationAt {
    const d = this.d;
    const node = station.node;
    const here = seq >= 1 && d.node(seq) === node;
    const kind = seq >= 1 ? d.kind(seq) : EventKind.EvNone;
    const signals = this.signals(node, t);
    const answered = this.cancels.get(node);
    return {
      station,
      signals,
      down: this.src.model.crashes.some((b) => b.node === node && covers(b, seq)),
      restarted: here && kind === EventKind.EvRestart,
      committing: here && this.committing(node, seq),
      tombstone: signals.some((s) => isTombstone(s.state)),
      cancelledWithoutTombstone: answered !== undefined && answered <= seq && signals.some((s) => s.side === "credit" && s.state === 0),
      clockJumpNs: here && kind === EventKind.EvClockJump ? Number(d.amount(seq)) : 0,
    };
  }

  /**
   * Whether the event at `seq` belongs to a step in which this node committed: going back over the node's events
   * of the payment, a transition or posting comes before any event of another step (another cause).
   */
  private committing(node: number, seq: number): boolean {
    const d = this.d;
    const cause = d.causeSeq(seq);
    for (let i = upperBound(this.events, seq) - 1; i >= 0; i--) {
      const s = this.events[i] ?? 0;
      if (d.node(s) !== node) continue;
      if (d.causeSeq(s) !== cause) return false;
      const k = d.kind(s);
      if (k === EventKind.EvTransition || k === EventKind.EvPosting) return true;
    }
    return false;
  }

  private signals(node: number, t: TxnView | undefined): Signal[] {
    const f = this.facts;
    if (node === NodeID.NodeClient) return [];
    if (node === NodeID.NodePSP) return [signal("psp", t?.pspState ?? 0)];
    if (node === NodeID.NodeSwitch) return [signal("switch", t?.switchState ?? 0)];
    const out: Signal[] = [];
    if (f === null || f.remitter === node) out.push(signal("debit", t?.debitState ?? 0));
    if (f === null || f.beneficiary === node) out.push(signal("credit", t?.creditState ?? 0));
    return out;
  }

  private deadlinesAt(seq: number): DeadlineAt[] {
    return this.deadlines.filter((dl) => dl.armed <= seq && seq <= dl.seq && seq >= 1).map((deadline) => ({
      deadline,
      fired: seq === deadline.seq,
      stale: seq !== deadline.seq && deadline.staleFrom > 0 && seq >= deadline.staleFrom,
    }));
  }

  private blockedAt(seq: number): Blockage[] {
    const out: Blockage[] = [];
    for (const b of this.src.model.partitions) {
      const link = this.linkOf(b.node, b.peer);
      if (link >= 0 && covers(b, seq)) out.push({ link, from: b.node, to: b.peer, oneWay: (b.flags & FlagAsymmetric) !== 0 });
    }
    return out;
  }

  private violationAt(seq: number): Violation | null {
    const d = this.d;
    const v = this.events.find((s) => s <= seq && d.kind(s) === EventKind.EvViolation);
    if (v === undefined) return null;
    const chain = this.src.index.causalChain(v);
    const deliver = chain.find((s) => d.kind(s) === EventKind.EvDeliver || d.kind(s) === EventKind.EvDrop);
    const id = d.result(v);
    return {
      seq: v,
      invariant: id,
      name: invariantName(id),
      node: d.node(v),
      car: this.cars.find((c) => c.end === deliver) ?? null,
    };
  }
}

/** Whether the cause of event `s` is an event of `kind`. */
function cause(d: TraceDecoder, s: number, kind: number): boolean {
  const c = d.causeSeq(s);
  return c >= 1 && d.kind(c) === kind;
}

function upstream(node: number): number {
  if (node === NodeID.NodePSP) return NodeID.NodeClient;
  if (node === NodeID.NodeSwitch) return NodeID.NodePSP;
  return NodeID.NodeSwitch;
}

function covers(b: Band, seq: number): boolean {
  return b.start <= seq && seq < b.end;
}

function signal(side: SignalSide, state: number): Signal {
  return { side, state, name: stateName(state), aspect: aspectOf(state) };
}

/** The switch's route: its state and the transitions it took, as edges of the state diagram. */
function routeOf(d: TraceDecoder, t: TxnView | undefined): RouteAt {
  if (t === undefined) return { state: 0, taken: [], transitions: [] };
  const taken: number[] = [];
  const transitions: RouteStep[] = [];
  for (const s of t.transitions) {
    const from = d.stateFrom(s);
    const to = d.stateTo(s);
    transitions.push({ seq: s, from, to });
    const i = diagramEdges.findIndex((e) => e.from === from && e.to === to);
    if (i >= 0) taken.push(i);
  }
  return { state: t.switchState, taken, transitions };
}
