import type { ReactNode } from "react";
import mutations from "../../gen/mutations.json";
import soak from "../../gen/soak.json";
import { compactCount, readEvidence, type Evidence, type Figure } from "../../engine/model/evidence.ts";
import { Button, Card } from "../components/index.ts";

const committed = readEvidence(soak, mutations);

function Value({ f }: { readonly f: Figure }) {
  if (!f.measured) return <span className="italic text-muted">not measured</span>;
  const c = compactCount(f.value);
  return (
    <>
      <span className="font-semibold">{c.value}</span>
      {c.unit !== "" && <span className="text-muted"> {c.unit}</span>}
    </>
  );
}

/** A figure with a full label, and a short one on phones so the strip stays on one line. */
function Item({ label, short, children }: { readonly label: string; readonly short: string; readonly children: ReactNode }) {
  return (
    <div className="flex min-w-0 items-baseline gap-x-2 whitespace-nowrap">
      <dt className="ui-label mb-0">
        <span className="sm:hidden">{short}</span>
        <span className="hidden sm:inline">{label}</span>
      </dt>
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
 * reports (src/gen), and the one main action of the page. Until the soak has
 * been run, its two figures are replaced by one note that says so, styled
 * as a note rather than as data.
 */
export function EvidenceStrip({ onWatchBug, evidence = committed }: EvidenceStripProps) {
  const soakRun = evidence.seedsClean.measured || evidence.events.measured || evidence.soakViolation;
  return (
    <Card pad="sm" className="flex flex-wrap items-center gap-x-6 gap-y-2" aria-label="Evidence" data-testid="evidence">
      <dl className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-6 gap-y-1">
        <Item label="Mutations caught" short="Bugs caught">
          <span className="font-semibold">{evidence.mutationsCaught}</span>
          <span className="text-muted"> of {evidence.mutationsTotal}</span>
        </Item>
        {soakRun ? (
          <>
            <Item label={evidence.soakViolation ? "Soak found a violation" : "Seeds searched, no violation"} short={evidence.soakViolation ? "Soak violation" : "Seeds clean"}>
              <Value f={evidence.seedsClean} />
            </Item>
            <Item label="Events simulated" short="Events">
              <Value f={evidence.events} />
            </Item>
          </>
        ) : (
          <div className="min-w-0" data-testid="soak-pending">
            <dt className="sr-only">Soak</dt>
            <dd className="text-sm italic text-muted">
              Soak run pending<span className="hidden md:inline">: seeds searched and events simulated appear once it has run</span>
            </dd>
          </div>
        )}
      </dl>
      {onWatchBug !== null && (
        <Button variant="primary" icon="play" className="w-full sm:w-auto" onClick={onWatchBug} data-testid="watch-bug">
          Watch a bug get caught
        </Button>
      )}
    </Card>
  );
}
