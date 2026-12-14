import type { Pace, PaceSource } from "../playback/controller.ts";
import { PaymentModel, type PaymentSources } from "./model.ts";

/**
 * The payment models of one run, each built the first time a view asks for
 * it. Every view of the run reads the same model of a payment, and story
 * playback walks a payment at its model's pace.
 */
export class PaymentModels implements PaceSource {
  private readonly src: PaymentSources;
  private readonly built = new Map<bigint, PaymentModel | null>();

  constructor(src: PaymentSources) {
    this.src = src;
  }

  /** The model of payment `txn`, or null without a payment or when the trace has no event of it. */
  of(txn: bigint | null): PaymentModel | null {
    if (txn === null) return null;
    let m = this.built.get(txn);
    if (m === undefined) {
      m = this.src.index.eventsOf(txn).length === 0 ? null : new PaymentModel(this.src, txn);
      this.built.set(txn, m);
    }
    return m;
  }

  paceOf(txn: bigint): Pace | null {
    return this.of(txn)?.pace ?? null;
  }
}
