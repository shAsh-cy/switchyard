import { caughtBy, measured, mutationTable } from "../../engine/model/mutationTable.ts";
import { isMutationName } from "../../engine/sim/params.ts";
import { useServices } from "../services.ts";
import { Button, Card, Chip, Stat, Status } from "../components/index.ts";

export function BugGallery() {
  const { nav } = useServices();
  const t = mutationTable;
  return (
    <div className="space-y-4">
      <Card>
        <h1 className="text-lg font-semibold">Bug gallery</h1>
        <p className="mt-1 max-w-prose text-muted">
          Each mutation is a deliberate bug compiled into the simulator with the <code className="num">mutation</code> build tag.
          The invariant checkers should catch every one. Numbers come from <code className="num">make mutation-table</code>.
        </p>
        <p className="mt-2 text-sm" data-testid="table-status">
          {t.measured ? (
            <>
              <Status tone="ok">Measured</Status>{" "}
              <span className="text-muted">
                {t.generated_at ?? ""} at commit <span className="num">{t.commit ?? "unknown"}</span>, {t.searches} searches per mutation,
                up to {t.max_seeds} seeds each. Command: <code className="num">{t.command ?? ""}</code>
              </span>
            </>
          ) : (
            <>
              <Status tone="muted">Not yet measured</Status>{" "}
              <span className="text-muted">The mutation table has not been generated yet, so no detection numbers are shown.</span>
            </>
          )}
        </p>
      </Card>
      <ul className="grid gap-4 md:grid-cols-2">
        {t.mutations.map((m) => {
          const nums = measured(t, m);
          const caught = caughtBy(t, m);
          return (
            <Card as="li" key={m.id} className="flex flex-col" data-testid={`bug-${m.id}`}>
              <h2 className="flex items-baseline gap-2 font-semibold">
                <Chip tone="accent"><span className="num">{m.id}</span></Chip> {m.title}
              </h2>
              <p className="mt-1 flex-1 text-muted">{m.description}</p>
              <p className="mt-2 text-sm" data-testid={`expected-${m.id}`}>
                Expected to break: <span className="num">{m.expected.join(", ")}</span>
              </p>
              <p className="text-sm" data-testid={`caught-${m.id}`}>
                Caught by:{" "}
                {caught === null ? (
                  <span className="text-muted">not yet measured</span>
                ) : (
                  <>
                    <span className="num">{caught.text}</span>
                    {caught.unexpected && <span className="text-muted"> (differs from expected)</span>}
                  </>
                )}
              </p>
              {m.diff !== "" && (
                <details className="mt-2">
                  <summary className="cursor-pointer text-sm font-semibold">Code diff</summary>
                  <pre className="mt-2 overflow-x-auto rounded-sm border border-border bg-bg p-2 text-xs">{m.diff}</pre>
                </details>
              )}
              {nums === null ? (
                <p className="mt-2 text-sm text-muted">Detection: not yet measured</p>
              ) : (
                <dl className="mt-3 grid grid-cols-3 gap-2">
                  <Stat label="Detected" value={nums.detected} />
                  <Stat label="Median seeds" value={nums.medianSeeds} />
                  <Stat label="Median time" value={nums.medianMs} />
                </dl>
              )}
              <Button
                icon="hunt"
                className="mt-4 self-start"
                onClick={() => {
                  if (isMutationName(m.id)) nav.go({ view: "hunt", mutations: [m.id], seed: null, profile: null, at: null, txn: null });
                }}
              >
                Hunt this bug
              </Button>
            </Card>
          );
        })}
      </ul>
    </div>
  );
}
