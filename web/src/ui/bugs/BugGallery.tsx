import { caughtBy, measured, mutationTable } from "../../engine/model/mutationTable.ts";
import { isMutationName } from "../../engine/sim/params.ts";
import { useServices } from "../services.ts";
import { Status } from "../common/Status.tsx";

export function BugGallery() {
  const { nav } = useServices();
  const t = mutationTable;
  return (
    <div className="space-y-3">
      <section className="panel p-4">
        <h1 className="text-lg font-semibold">Bug gallery</h1>
        <p className="max-w-prose text-dim">
          Each mutation is a deliberate bug compiled into the simulator with the <code className="num">mutation</code> build tag.
          The invariant checkers should catch every one. Numbers come from <code className="num">make mutation-table</code>.
        </p>
        <p className="mt-2 text-sm" data-testid="table-status">
          {t.measured ? (
            <>
              <Status tone="ok">Measured</Status>{" "}
              <span className="text-dim">
                {t.generated_at ?? ""} at commit <span className="num">{t.commit ?? "unknown"}</span>, {t.searches} searches per mutation,
                up to {t.max_seeds} seeds each. Command: <code className="num">{t.command ?? ""}</code>
              </span>
            </>
          ) : (
            <>
              <Status tone="neutral">Not yet measured</Status>{" "}
              <span className="text-dim">The mutation table has not been generated yet, so no detection numbers are shown.</span>
            </>
          )}
        </p>
      </section>
      <ul className="grid gap-3 md:grid-cols-2">
        {t.mutations.map((m) => {
          const nums = measured(t, m);
          const caught = caughtBy(t, m);
          return (
            <li key={m.id} className="panel flex flex-col p-4" data-testid={`bug-${m.id}`}>
              <h2 className="font-semibold">
                <span className="num text-dim">{m.id}</span> {m.title}
              </h2>
              <p className="mt-1 flex-1 text-dim">{m.description}</p>
              <p className="mt-2 text-sm" data-testid={`expected-${m.id}`}>
                Expected to break: <span className="num">{m.expected.join(", ")}</span>
              </p>
              <p className="text-sm" data-testid={`caught-${m.id}`}>
                Caught by:{" "}
                {caught === null ? (
                  <span className="text-dim">not yet measured</span>
                ) : (
                  <>
                    <span className="num">{caught.text}</span>
                    {caught.unexpected && <span className="text-dim"> (differs from expected)</span>}
                  </>
                )}
              </p>
              {m.diff !== "" && (
                <details className="mt-2">
                  <summary className="cursor-pointer text-sm font-semibold">Code diff</summary>
                  <pre className="num mt-1 overflow-x-auto rounded bg-bg p-2 text-xs">{m.diff}</pre>
                </details>
              )}
              {nums === null ? (
                <p className="mt-2 text-sm text-dim">Detection: not yet measured</p>
              ) : (
                <dl className="num mt-2 grid grid-cols-3 gap-2 text-sm">
                  <div><dt className="label">Detected</dt><dd>{nums.detected}</dd></div>
                  <div><dt className="label">Median seeds</dt><dd>{nums.medianSeeds}</dd></div>
                  <div><dt className="label">Median time</dt><dd>{nums.medianMs}</dd></div>
                </dl>
              )}
              <button
                type="button"
                className="btn mt-3 self-start"
                onClick={() => {
                  if (isMutationName(m.id)) nav.go({ view: "hunt", mutations: [m.id], seed: null, profile: null, at: null, txn: null });
                }}
              >
                Hunt this bug
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
