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
    <div className="flex min-w-0 items-baseline gap-x-2 whitespace-nowrap" data-testid={testId}>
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
 * reports (src/gen), and the one main action of the page. The soak's two
 * figures keep their places before the soak has run, each saying it is not
 * yet measured.
 */
export function EvidenceStrip({ onWatchBug, evidence = committed }: EvidenceStripProps) {
  return (
    <Card pad="sm" className="flex flex-wrap items-center gap-x-6 gap-y-2" aria-label="Evidence" data-testid="evidence">
      <dl className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-6 gap-y-1">
        <Item label="Mutations caught" testId="evidence-mutations">
          <span className="font-semibold">{evidence.mutationsCaught}</span>
          <span className="text-muted"> of {evidence.mutationsTotal}</span>
        </Item>
        {evidence.soakViolation ? (
          <Item label="Seeds searched" testId="evidence-seeds">
            <Status tone="violation">soak found a violation</Status>
          </Item>
        ) : (
          <Item label={evidence.seedsClean.measured ? "Seeds searched, no violation" : "Seeds searched"} testId="evidence-seeds">
            <Value f={evidence.seedsClean} />
          </Item>
        )}
        <Item label="Events simulated" testId="evidence-events">
          <Value f={evidence.events} />
        </Item>
      </dl>
      {onWatchBug !== null && (
        <Button variant="primary" icon="play" className="w-full sm:w-auto" onClick={onWatchBug} data-testid="watch-bug">
          Watch a bug get caught
        </Button>
      )}
    </Card>
  );
}
