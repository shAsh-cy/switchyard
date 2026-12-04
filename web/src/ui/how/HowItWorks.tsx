import { invariantName } from "../../engine/model/describe.ts";
import { InvariantID } from "../../gen/constants.ts";
import { Card } from "../components/index.ts";

export const REPO = "https://github.com/shAsh-cy/switchyard";
const doc = (path: string) => `${REPO}/blob/main/${path}`;

export function HowItWorks() {
  return (
    <Card as="article" pad="lg" className="max-w-3xl space-y-6 leading-relaxed">
      <h1 className="text-lg font-semibold">How it works</h1>
      <section>
        <h2 className="mb-1 text-md font-semibold">The protocol</h2>
        <p className="text-muted">
          Four parties move money: the payer PSP takes a client payment with an idempotency key, the switch owns the
          payment state machine, the remitter bank reserves and then commits or voids the payer&apos;s funds, and the
          beneficiary bank credits the payee. Every request is idempotent by sender and message id, so a retry is the same
          message. The switch writes each state change and its next request in one atomic commit, re-sends unanswered
          requests with backoff, and fences out stale results. Tombstones make cancellation permanent: once a bank has
          answered a cancel or void for a payment it never saw, a late request for that payment is refused.
        </p>
        <p className="mt-1"><a href={doc("docs/PROTOCOL.md")}>Read the protocol</a></p>
      </section>
      <section>
        <h2 className="mb-1 text-md font-semibold">The invariants</h2>
        <ul className="list-disc pl-5 text-muted">
          {Object.values(InvariantID).filter((v) => v !== 0).map((id) => (
            <li key={id}>{invariantName(id)}</li>
          ))}
        </ul>
        <p className="mt-1 text-muted">
          I1 to I6 are checked after every event by incremental checkers and re-verified by full audits. I7 to I9 are
          checked once the run is quiet. <a href={doc("docs/INVARIANTS.md")}>Read the invariants</a>
        </p>
      </section>
      <section>
        <h2 className="mb-1 text-md font-semibold">Deterministic simulation</h2>
        <p className="text-muted">
          The simulator runs every actor, the network, disks, and clocks in one process from a single 64-bit seed. Faults
          (drops, duplicates, delays, partitions, crashes, clock jumps) are drawn from that seed, so a seed is a complete
          recipe: the same seed always produces a byte-identical trace. A failing seed is therefore a reproducible bug
          report. Mutations are deliberate bugs compiled in with a build tag; a hunt searches seeds until an invariant
          catches one.
        </p>
        <p className="mt-1 text-muted">
          The recorder plays a trace: fixed 64-byte records, one per event, each naming its causal parent. The timeline
          draws messages between lanes, and the freeze-frame walks the causal chain from a violation back to its root.{" "}
          <a href={doc("docs/TRACE_FORMAT.md")}>Read the trace format</a>
        </p>
      </section>
      <section>
        <h2 className="mb-1 text-md font-semibold">What this page runs</h2>
        <p className="text-muted">
          The simulator in this page is the same Go code as the command-line tool, compiled to WebAssembly and run in up to
          four Web Workers that share one compiled module. Replays and hunts run in your browser; nothing is sent to a
          server. The three curated stories are traces recorded from the same simulator and bundled with the page, so they
          play while the simulator loads. If WebAssembly cannot load, the page says so and keeps playing the bundled
          traces.
        </p>
      </section>
    </Card>
  );
}
