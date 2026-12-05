import type { ReactNode } from "react";
import mutations from "../../gen/mutations.json";
import soak from "../../gen/soak.json";
import { compactCount, readEvidence, type Evidence, type Figure } from "../../engine/model/evidence.ts";
import { Button, Card, Status } from "../components/index.ts";

const committed = readEvidence(soak, mutations);

function Value({ f }: { readonly f: Figure }) {
  if (!f.measured) return <span className="text-muted">not yet measured</span>;
  const c = compactCount(f.value);
  return (
    <>
      <span className="font-semibold">{c.value}</span>
      {c.unit !== "" && <span className="text-muted"> {c.unit}</span>}
    </>
  );
}

/** One figure of the strip: the same label at every width, its value beside it. */
function Item({ label, children, testId }: { readonly label: string; readonly children: ReactNode; readonly testId: string }) {
  return (
    <div className="flex min-w-0 flex-col whitespace-nowrap sm:flex-row sm:items-baseline sm:gap-x-2" data-testid={testId}>
      <dt className="ui-label mb-0">{label}</dt>
      <dd className="num text-sm">{children}</dd>
    </div>
  );
}

export interface EvidenceStripProps {
  /** Plays the story that ends in a caught bug; absent when no bundled story has one. */
  readonly onWatchBug: (() => void) | null;
  /** The figures to show; the committed reports in src/gen by default. */
  readonly evidence?: Evidence;
}

/**
 * What the simulator has shown, read from the generated soak and mutation
 * reports (src/gen), and the one main action of the page. Before the soak
 * has run, its two figures are one muted line rather than two empty stats.
 * On a phone the strip is two short lines, with the action beside the
 * mutation count.
 */
export function EvidenceStrip({ onWatchBug, evidence = committed }: EvidenceStripProps) {
  const soakMeasured = evidence.soakViolation || evidence.seedsClean.measured || evidence.events.measured;
  return (
    <Card
      pad="sm"
      className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 sm:flex sm:flex-wrap sm:gap-x-6"
      aria-label="Evidence"
      data-testid="evidence"
    >
      <dl className="flex min-w-0 flex-wrap items-baseline gap-x-6 gap-y-1">
        <Item label="Mutations caught" testId="evidence-mutations">
          <span className="font-semibold">{evidence.mutationsCaught}</span>
          <span className="text-muted"> of {evidence.mutationsTotal}</span>
        </Item>
        {!soakMeasured ? null : evidence.soakViolation ? (
          <Item label="Seeds searched" testId="evidence-seeds">
            <Status tone="violation">soak found a violation</Status>
          </Item>
        ) : (
          <Item label={evidence.seedsClean.measured ? "Seeds searched, no violation" : "Seeds searched"} testId="evidence-seeds">
            <Value f={evidence.seedsClean} />
          </Item>
        )}
        {soakMeasured && (
          <Item label="Events simulated" testId="evidence-events">
            <Value f={evidence.events} />
          </Item>
        )}
      </dl>
      {onWatchBug !== null && (
        <Button variant="primary" icon="play" className="sm:order-last sm:ml-auto" aria-label="Watch a bug get caught" onClick={onWatchBug} data-testid="watch-bug">
          <span>Watch a bug<span className="hidden sm:inline"> get caught</span></span>
        </Button>
      )}
      {!soakMeasured && (
        <p className="col-span-2 text-xs text-muted sm:text-sm" data-testid="evidence-soak">
          Soak search: not yet measured
        </p>
      )}
    </Card>
  );
}
