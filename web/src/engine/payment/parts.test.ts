import { describe, expect, it } from "vitest";
import { CreditState, DebitState, EventKind, PSPState, SwitchState } from "../../gen/constants.ts";
import { EVENT_PARTS, aspectOf, isTombstone, partOf } from "./parts.ts";

describe("event parts", () => {
  // A kind added to the generated constants fails here until the payment model gives it a part.
  it.each(Object.entries(EventKind))("maps %s to a part of the picture", (_, kind) => {
    const part = partOf(kind);
    expect(EVENT_PARTS[kind]).toBe(part);
    if (kind !== EventKind.EvNone && kind !== EventKind.EvEnd) expect(part).not.toBe("none");
  });

  it("gives a kind the trace format does not define no part", () => {
    expect(partOf(250)).toBe("none");
  });
});

describe("aspects", () => {
  const states = [...Object.values(SwitchState), ...Object.values(PSPState), ...Object.values(DebitState), ...Object.values(CreditState)];

  it("is dark before an actor has a record", () => {
    expect(aspectOf(0)).toBe("dark");
  });

  it.each([
    [SwitchState.SwitchCompleted, "clear"],
    [PSPState.PSPCompleted, "clear"],
    [DebitState.DebitCommitted, "clear"],
    [CreditState.CreditApplied, "clear"],
    [SwitchState.SwitchFailed, "danger"],
    [DebitState.DebitDeclined, "danger"],
    [SwitchState.SwitchReversed, "reversed"],
    [DebitState.DebitTombstone, "reversed"],
    [CreditState.CreditCancelled, "reversed"],
    [SwitchState.SwitchCreditUncertain, "caution"],
    [DebitState.DebitReserved, "caution"],
  ] as const)("shows state %i as %s", (state, aspect) => {
    expect(aspectOf(state)).toBe(aspect);
  });

  it("lights every state of every machine", () => {
    for (const s of states) if (s !== 0) expect(aspectOf(s)).not.toBe("dark");
  });

  it("knows the two tombstones", () => {
    expect(states.filter(isTombstone).sort()).toEqual([DebitState.DebitTombstone, CreditState.CreditCancelled].sort());
  });
});
