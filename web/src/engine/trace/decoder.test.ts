import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { EventKind, MsgKind } from "../../gen/constants.ts";
import { BinaryTraceDecoder } from "./decoder.ts";
import { HEADER_SIZE, RECORD_SIZE, TraceFormatError } from "./format.ts";
import { TraceWriter, emptyRecord } from "./writer.ts";

const goldenDir = fileURLToPath(new URL("../../../../testdata/trace/", import.meta.url));

function load(name: string): ArrayBuffer {
  const bytes = readFileSync(goldenDir + name);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

describe("BinaryTraceDecoder against testdata/trace/posting.bin", () => {
  const d = new BinaryTraceDecoder(load("posting.bin"));

  it("decodes the header from the worked example", () => {
    expect(d.header).toEqual({
      version: 1,
      recordSize: 64,
      seed: 1n,
      mutationBits: 0n,
      profileDigest: 0n,
      nodeCount: 5,
      bankCount: 2,
    });
    expect(d.length).toBe(1);
  });

  it("decodes every field of the Posting record", () => {
    expect(d.event(1)).toEqual({
      seq: 1,
      time: 1500000n,
      cause: 41n,
      txn: 7n,
      msgId: 0n,
      amount: 50000n,
      account: 0x0300000000000010n,
      account2: 0x0300000000000002n,
      kind: EventKind.EvPosting,
      node: 3,
      peer: 0,
      msg: MsgKind.MsgDebitReserve,
      stateFrom: 0,
      stateTo: 0,
      result: 0,
      flags: 0,
    });
  });

  it("agrees between the narrow accessors and the full record", () => {
    expect(d.kind(1)).toBe(EventKind.EvPosting);
    expect(d.node(1)).toBe(3);
    expect(d.msg(1)).toBe(20);
    expect(d.timeNs(1)).toBe(1500000);
    expect(d.causeSeq(1)).toBe(41);
    expect(d.txn(1)).toBe(7n);
    expect(d.amount(1)).toBe(50000n);
    expect(d.account(1)).toBe(0x0300000000000010n);
    expect(d.account2(1)).toBe(0x0300000000000002n);
  });

  it("rejects sequence numbers outside the trace", () => {
    expect(() => d.event(0)).toThrow(RangeError);
    expect(() => d.kind(2)).toThrow(RangeError);
  });
});

describe("BinaryTraceDecoder against testdata/trace/all_kinds.bin", () => {
  interface Golden {
    header: { seed: string; mutations: string; profileDigest: string; nodes: number; banks: number };
    sha256: string;
    records: number;
    events: Record<string, string | number>[];
  }
  const golden = JSON.parse(readFileSync(goldenDir + "all_kinds.json", "utf8")) as Golden;
  const d = new BinaryTraceDecoder(load("all_kinds.bin"));

  it("decodes the header", () => {
    expect(d.header).toMatchObject({
      seed: BigInt(golden.header.seed),
      mutationBits: BigInt(golden.header.mutations),
      profileDigest: BigInt(golden.header.profileDigest),
      nodeCount: golden.header.nodes,
      bankCount: golden.header.banks,
    });
    expect(d.length).toBe(golden.records);
    expect(createHash("sha256").update(new Uint8Array(load("all_kinds.bin"))).digest("hex")).toBe(golden.sha256);
  });

  it("decodes every field of every record, including values above 2^53", () => {
    const big = ["time", "cause", "txn", "msgId", "amount", "account", "account2"] as const;
    const small = ["kind", "node", "peer", "msg", "stateFrom", "stateTo", "result", "flags"] as const;
    golden.events.forEach((g, i) => {
      const e = d.event(i + 1);
      expect(e.seq).toBe(Number(g.seq));
      for (const f of big) expect(e[f], `record ${i + 1} ${f}`).toBe(BigInt(g[f] ?? ""));
      for (const f of small) expect(e[f], `record ${i + 1} ${f}`).toBe(g[f]);
    });
  });
});

describe("every golden file in testdata/trace", () => {
  const files = readdirSync(goldenDir).filter((f) => f.endsWith(".bin"));
  // Golden files may be excerpts (posting.bin's cause points outside it), so
  // the check is a byte-exact round trip through the encoder.
  it.each(files)("%s round-trips byte for byte", (name) => {
    const original = load(name);
    const d = new BinaryTraceDecoder(original);
    const w = new TraceWriter(d.header, d.length);
    for (let s = 1; s <= d.length; s++) {
      const { seq, ...record } = d.event(s);
      expect(seq).toBe(s);
      w.push(record);
    }
    expect(new Uint8Array(w.finish())).toEqual(new Uint8Array(original));
  });
});

describe("header validation", () => {
  const valid = (): ArrayBuffer => {
    const w = new TraceWriter({ seed: 9n, mutationBits: 0n, profileDigest: 0n, nodeCount: 5, bankCount: 2 });
    w.push({ ...emptyRecord, kind: EventKind.EvEnd });
    return w.finish();
  };

  it("accepts a written trace", () => {
    expect(new BinaryTraceDecoder(valid()).length).toBe(1);
  });

  it("rejects a short buffer", () => {
    expect(() => new BinaryTraceDecoder(new ArrayBuffer(10))).toThrow(TraceFormatError);
  });

  it("rejects a length that is not header plus whole records", () => {
    const b = valid();
    expect(() => new BinaryTraceDecoder(b.slice(0, HEADER_SIZE + RECORD_SIZE - 1))).toThrow(/not 64 \+ 64/);
  });

  it("rejects bad magic, version, record size, and reserved bytes", () => {
    const cases: [number, number, RegExp][] = [
      [0, 0x58, /bad magic/],
      [4, 2, /version 2/],
      [6, 32, /record size 32/],
      [40, 1, /reserved header byte 40/],
    ];
    for (const [offset, value, message] of cases) {
      const b = valid();
      new DataView(b).setUint8(offset, value);
      expect(() => new BinaryTraceDecoder(b)).toThrow(message);
    }
  });

  it("round-trips signed time and large u64 values", () => {
    const w = new TraceWriter({ seed: 2n ** 64n - 1n, mutationBits: 1n << 5n, profileDigest: 0xcbf29ce484222325n, nodeCount: 5, bankCount: 2 });
    w.push({ ...emptyRecord, time: 2n ** 40n + 7n, cause: 0n, txn: 2n ** 63n, amount: -5n });
    const d = new BinaryTraceDecoder(w.finish());
    expect(d.header.seed).toBe(2n ** 64n - 1n);
    expect(d.header.mutationBits).toBe(32n);
    expect(d.timeNs(1)).toBe(2 ** 40 + 7);
    expect(d.txn(1)).toBe(2n ** 63n);
    expect(d.amount(1)).toBe(-5n);
  });
});
