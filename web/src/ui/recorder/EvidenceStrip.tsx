import type { ReactNode } from "react";
import mutations from "../../gen/mutations.json";
import soak from "../../gen/soak.json";
import { compactCount, readEvidence, type Figure } from "../../engine/model/evidence.ts";
import { Button, Card } from "../components/index.ts";

const evidence = readEvidence(soak, mutations);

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

function Item({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-x-2 sm:flex-row sm:items-baseline">
      <dt className="ui-label">{label}</dt>
      <dd className="num text-sm">{children}</dd>
    </div>
  );
}

export interface EvidenceStripProps {
  /** Plays the story that ends in a caught bug; absent when no bundled story has one. */
  readonly onWatchBug: (() => void) | null;
}

/**
 * What the simulator has shown, read from the generated soak and mutation
 * reports (src/gen), and the one main action of the page.
 */
export function EvidenceStrip({ onWatchBug }: EvidenceStripProps) {
  return (
    <Card pad="sm" className="flex flex-wrap items-center gap-x-6 gap-y-2" aria-label="Evidence" data-testid="evidence">
      <dl className="grid min-w-0 flex-1 grid-cols-3 gap-x-3 gap-y-1 sm:flex sm:flex-wrap sm:gap-x-8">
        <Item label={evidence.soakViolation ? "Soak found a violation" : "Seeds searched, no violation"}>
          <Value f={evidence.seedsClean} />
        </Item>
        <Item label="Events simulated">
          <Value f={evidence.events} />
        </Item>
        <Item label="Mutations caught">
          <span className="font-semibold">{evidence.mutationsCaught}</span>
          <span className="text-muted"> of {evidence.mutationsTotal}</span>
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
