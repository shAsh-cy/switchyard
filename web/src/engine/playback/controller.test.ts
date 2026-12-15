import { describe, expect, it } from "vitest";
import { SYNTHETIC_PARAMS, cleanStory, m05Story } from "../fixtures/stories.ts";
import { TraceIndex } from "../state/traceIndex.ts";
import { BinaryTraceDecoder } from "../trace/decoder.ts";
import { BASE_RATE, PAYMENT_RATE, TracePlaybackController, type FrameScheduler, type PlaybackFrame } from "./controller.ts";

class ManualScheduler implements FrameScheduler {
  private next = 1;
  private readonly pending = new Map<number, (now: number) => void>();
  now = 0;
  request(cb: (now: number) => void): number {
    const h = this.next++;
    this.pending.set(h, cb);
    return h;
  }
  cancel(h: number): void {
    this.pending.delete(h);
  }
  get queued(): number {
    return this.pending.size;
  }
  /** Advances time by ms and runs the callbacks that were due. */
  advance(ms: number): void {
    this.now += ms;
    const due = [...this.pending.values()];
    this.pending.clear();
    for (const cb of due) cb(this.now);
  }
}

const cleanIndex = new TraceIndex(new BinaryTraceDecoder(cleanStory(SYNTHETIC_PARAMS.clean)));
const m05Index = new TraceIndex(new BinaryTraceDecoder(m05Story(SYNTHETIC_PARAMS.m05)));

function setup(index = cleanIndex) {
  const sched = new ManualScheduler();
  const c = new TracePlaybackController(index, sched);
  const frames: PlaybackFrame[] = [];
  c.subscribe((f) => frames.push(f));
  return { sched, c, frames };
}

describe("TracePlaybackController", () => {
  it("starts paused before the first event", () => {
    const { c } = setup();
    expect(c.frame).toMatchObject({ seq: 0, playing: false, length: cleanIndex.decoder.length, speed: 1 });
  });

  it("plays at BASE_RATE events per second times speed and emits frames", () => {
    const { c, sched, frames } = setup();
    c.setSpeed(2);
    c.play();
    sched.advance(16); // first tick only records the time
    for (let i = 0; i < 4; i++) sched.advance(250); // ticks longer than 250 ms are capped
    expect(c.frame.seq).toBe(2 * BASE_RATE);
    expect(c.frame.playing).toBe(true);
    expect(frames.length).toBeGreaterThan(2);
    // One frame, updated in place: the loop allocates no frame per tick.
    expect(new Set(frames).size).toBe(1);
    expect(frames[0]).toBe(c.frame);
  });

  it("exposes a fractional position between events", () => {
    const { c, sched } = setup();
    c.play();
    sched.advance(0);
    sched.advance(250);
    expect(c.frame.position).toBeCloseTo(BASE_RATE / 4);
    expect(c.frame.seq).toBe(Math.floor(BASE_RATE / 4));
  });

  it("pauses, steps, and seeks with clamping", () => {
    const { c, sched } = setup();
    c.play();
    c.pause();
    expect(sched.queued).toBe(0);
    c.step(1);
    c.step(1);
    expect(c.frame.seq).toBe(2);
    c.step(-5);
    expect(c.frame.seq).toBe(0);
    c.seek(10_000);
    expect(c.frame.seq).toBe(cleanIndex.decoder.length);
    expect(c.frame.playing).toBe(false);
  });

  it("stops at the end and restarts from the beginning on play", () => {
    const { c, sched } = setup();
    c.setSpeed(64);
    c.play();
    for (let i = 0; i < 40; i++) sched.advance(250);
    expect(c.frame).toMatchObject({ seq: cleanIndex.decoder.length, playing: false });
    c.play();
    expect(c.frame.seq).toBe(0);
  });

  it("freezes on the first violation it reaches", () => {
    const { c, sched } = setup(m05Index);
    const v = m05Index.violations[0] ?? 0;
    expect(v).toBeGreaterThan(0);
    c.setSpeed(64);
    c.play();
    for (let i = 0; i < 40; i++) sched.advance(250);
    expect(c.frame).toMatchObject({ seq: v, playing: false, frozenOn: v });
    c.step(-1);
    expect(c.frame.frozenOn).toBeNull();
    c.seek(v);
    expect(c.frame.frozenOn).toBe(v);
    // Any event after the violation is past where the run stopped: the violation stays the one it stopped on.
    c.step(1);
    expect(c.frame).toMatchObject({ seq: v + 1, frozenOn: v });
    c.seek(m05Index.decoder.length);
    expect(c.frame.frozenOn).toBe(v);
    c.play();
    expect(c.frame.frozenOn).toBeNull();
  });

  it("steps through the selected payment's events only", () => {
    const { c } = setup(m05Index);
    const events = m05Index.eventsOf(1n);
    c.selectTxn(1n);
    c.stepPayment(1);
    expect(c.frame.seq).toBe(events[0]);
    c.stepPayment(1);
    expect(c.frame.seq).toBe(events[1]);
    c.stepPayment(-1);
    expect(c.frame.seq).toBe(events[0]);
    c.seek(m05Index.decoder.length);
    c.stepPayment(-1);
    expect(c.frame.seq).toBe(events[events.length - 1]);
  });

  it("goes to the end of a run, or to the violation a run stopped on, frozen there", () => {
    const clean = setup().c;
    clean.seekEnd();
    expect(clean.frame.seq).toBe(clean.frame.length);
    expect(clean.frame.frozenOn).toBeNull();
    const { c } = setup(m05Index);
    const violation = m05Index.violations[0];
    expect(violation).toBeLessThan(m05Index.decoder.length);
    c.seekEnd();
    expect(c.frame.seq).toBe(violation);
    expect(c.frame.frozenOn).toBe(violation);
  });

  it("falls back to single steps without a selected payment", () => {
    const { c } = setup();
    c.stepPayment(1);
    expect(c.frame.seq).toBe(1);
  });

  it("with payment playback, steps through the payment's events at PAYMENT_RATE", () => {
    const { c, sched } = setup(m05Index);
    const steps = m05Index.eventsOf(1n);
    c.selectTxn(1n);
    c.setPaymentPlayback(true);
    c.seek(steps[2] ?? 0);
    c.play();
    sched.advance(16);
    // One payment event takes 1 / PAYMENT_RATE seconds; ticks are capped at 250 ms, so advance in quarters.
    const quarter = 1000 / PAYMENT_RATE / 4;
    const advance = (quarters: number) => {
      for (let i = 0; i < quarters; i++) sched.advance(quarter);
    };
    advance(2);
    const a = steps[2] ?? 0;
    const b = steps[3] ?? 0;
    expect(c.frame.position).toBeCloseTo(a + (b - a) / 2, 6);
    // Halfway between two of its events, the current event is still the payment's, not another payment's.
    expect(c.frame.seq).toBe(a);
    advance(2);
    expect(c.frame.seq).toBe(b);
    advance(12);
    expect(c.frame.seq).toBe(steps[6]);
  });

  it("with payment playback, stops on the payment's violation and after its last event", () => {
    const { c, sched } = setup(m05Index);
    c.selectTxn(1n);
    c.setPaymentPlayback(true);
    c.play();
    for (let i = 0; i < 400 && c.frame.playing; i++) sched.advance(250);
    expect(c.frame.frozenOn).toBe(m05Index.violations[0]);
    const clean = setup(cleanIndex);
    const last = cleanIndex.eventsOf(1n).at(-1) ?? 0;
    clean.c.selectTxn(1n);
    clean.c.setPaymentPlayback(true);
    clean.c.play();
    for (let i = 0; i < 400 && clean.c.frame.playing; i++) clean.sched.advance(250);
    expect(clean.c.frame).toMatchObject({ seq: last, playing: false });
    // Playing again from the end of the payment starts over, on its first event.
    clean.c.play();
    expect(clean.c.frame).toMatchObject({ seq: cleanIndex.eventsOf(1n)[0], playing: true });
  });

  it("enters a payment selected during playback on its first event", () => {
    const { c, sched } = setup(m05Index);
    const first = m05Index.eventsOf(1n)[0] ?? 0;
    expect(first).toBeGreaterThan(0);
    c.setPaymentPlayback(true);
    c.play(); // autoplay starts before the story's payment is selected
    c.selectTxn(1n);
    sched.advance(16);
    expect(c.frame).toMatchObject({ seq: first, position: first, playing: true });
  });

  it("without a selected payment, payment playback walks every event", () => {
    const { c, sched } = setup();
    c.setPaymentPlayback(true);
    c.play();
    sched.advance(16);
    sched.advance(250);
    expect(c.frame.position).toBeCloseTo(BASE_RATE / 4, 6);
  });

  it("with a pace, stops on its events only, for each stop's time", () => {
    const { c, sched } = setup(m05Index);
    const events = m05Index.eventsOf(1n);
    const seqs = [events[1] ?? 0, events[4] ?? 0, events[9] ?? 0];
    c.setPace({ paceOf: (txn) => (txn === 1n ? { seqs, dwellMs: [200, 400, 100] } : null) });
    c.selectTxn(1n);
    c.setPaymentPlayback(true);
    c.play();
    expect(c.frame.seq).toBe(seqs[0]);
    sched.advance(16);
    expect(c.dwellMs()).toBe(200);
    sched.advance(100);
    expect(c.frame.seq).toBe(seqs[0]);
    expect(c.frame.position).toBeCloseTo((seqs[0] ?? 0) + ((seqs[1] ?? 0) - (seqs[0] ?? 0)) / 2, 6);
    sched.advance(100);
    expect(c.frame.seq).toBe(seqs[1]);
    expect(c.dwellMs()).toBe(400);
    c.setSpeed(2);
    expect(c.dwellMs()).toBe(200);
    sched.advance(200);
    expect(c.frame).toMatchObject({ seq: seqs[2], playing: false });
    expect(c.dwellMs()).toBe(0);
  });

  it("with a pace, a late frame reaches the next stop and no further, so no step goes undrawn", () => {
    const { c, sched } = setup(m05Index);
    const events = m05Index.eventsOf(1n);
    const seqs = [events[1] ?? 0, events[4] ?? 0, events[9] ?? 0];
    c.setPace({ paceOf: (txn) => (txn === 1n ? { seqs, dwellMs: [50, 50, 50] } : null) });
    c.selectTxn(1n);
    c.setPaymentPlayback(true);
    c.play();
    sched.advance(16);
    sched.advance(240);
    expect(c.frame).toMatchObject({ seq: seqs[1], position: seqs[1], playing: true });
    sched.advance(240);
    expect(c.frame).toMatchObject({ seq: seqs[2], playing: false });
  });

  it("walks a payment's events when its pace has no stops", () => {
    const { c, sched } = setup(m05Index);
    c.setPace({ paceOf: () => ({ seqs: [], dwellMs: [] }) });
    c.selectTxn(1n);
    c.setPaymentPlayback(true);
    c.play();
    expect(c.frame.seq).toBe(m05Index.eventsOf(1n)[0]);
    sched.advance(16);
    expect(c.dwellMs()).toBeCloseTo(1000 / PAYMENT_RATE);
    c.setPaymentPlayback(false);
    expect(c.dwellMs()).toBeCloseTo(1000 / BASE_RATE);
  });

  it("runs animators from its own frame loop until they are done, playing or not", () => {
    const { c, sched } = setup();
    let left = 3;
    const seen: number[] = [];
    const off = c.animate((now) => {
      seen.push(now);
      return --left > 0;
    });
    c.wake();
    c.wake();
    expect(sched.queued).toBe(1);
    for (let i = 0; i < 5; i++) sched.advance(10);
    expect(seen).toEqual([10, 20, 30]);
    expect(sched.queued).toBe(0);
    // A step stops the playback loop but lets an animation it starts run on.
    left = 1;
    c.step(1);
    expect(sched.queued).toBe(1);
    sched.advance(10);
    expect(seen).toHaveLength(4);
    off();
    off();
    c.step(1);
    expect(sched.queued).toBe(0);
    // While playing, one frame both advances the playhead and runs the animators.
    const calls: number[] = [];
    c.animate(() => {
      calls.push(c.frame.seq);
      return false;
    });
    c.play();
    sched.advance(16);
    sched.advance(250);
    expect(calls).toHaveLength(2);
    expect(calls[1]).toBe(c.frame.seq);
    c.dispose();
    expect(sched.queued).toBe(0);
  });

  it("restores an initial frame for deep links", () => {
    const c = new TracePlaybackController(m05Index, new ManualScheduler(), { seq: 40, txn: 1n, speed: 4 });
    expect(c.frame).toMatchObject({ seq: 40, selectedTxn: 1n, speed: 4 });
  });

  it("unsubscribes and disposes", () => {
    const { c, sched } = setup();
    const seen: number[] = [];
    const off = c.subscribe((f) => seen.push(f.seq));
    c.step(1);
    off();
    c.step(1);
    expect(seen).toEqual([1]);
    c.play();
    c.dispose();
    expect(sched.queued).toBe(0);
  });
});

describe("TraceIndex", () => {
  it("walks the causal chain of the M05 violation back to the client request", () => {
    const v = m05Index.violations[0] ?? 0;
    const chain = m05Index.causalChain(v);
    expect(chain[0]).toBe(v);
    expect(m05Index.decoder.causeSeq(chain[chain.length - 1] ?? 0)).toBe(0);
    const names = chain.map((s) => m05Index.decoder.kind(s));
    expect(names).toContain(11); // a Deliver
    expect(chain.length).toBeGreaterThan(8);
  });

  it("lists payments in order of first appearance", () => {
    expect(m05Index.payments().map((p) => p.txn)).toEqual([2n, 1n]);
    expect(m05Index.payments().find((p) => p.txn === 1n)?.violated).toBe(true);
  });
});
