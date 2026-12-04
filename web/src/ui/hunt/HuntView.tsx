import { useState } from "react";
import mutationsTable from "../../gen/mutations.json";
import { MUTATIONS, PROFILES, isMutationName, isProfile, type MutationName, type Profile } from "../../engine/sim/params.ts";
import { useEngineStatus, useStore } from "../hooks.ts";
import { useServices } from "../services.ts";
import { Status } from "../common/Status.tsx";

const titles = new Map(mutationsTable.mutations.map((m) => [m.id, m.title]));

export function HuntView({ preset }: { readonly preset: MutationName | null }) {
  const svc = useServices();
  const status = useStore(svc.hunt.status);
  const engineStatus = useEngineStatus(svc.engine);
  // The mutation of the bundled caught-bug story is known to be implemented.
  const caught = svc.engine.stories().find((s) => s.id === "bug")?.mutations[0];
  const [mutation, setMutation] = useState<MutationName>(preset ?? caught ?? "M09");
  const [profile, setProfile] = useState<Profile>("swarm");
  const running = status.kind === "running";
  const caps = svc.engine.capabilities;
  const bundled = svc.engine.stories().filter((s) => s.profile === profile).length;

  const start = async () => {
    const r = await svc.hunt.start({ mutation, profile });
    if (r.kind === "found") {
      const req = r.replay.request;
      svc.recorder.show(r.replay, { atFirstViolation: true });
      svc.nav.go({ view: "recorder", seed: req.seed, profile: req.profile, mutations: req.mutations, at: null, txn: null }, "push");
    }
  };

  const progress = status.kind === "running" || status.kind === "found" || status.kind === "not-found" || status.kind === "cancelled" ? status.progress : null;

  return (
    <div className="space-y-3">
      <section className="panel p-4">
        <h1 className="text-lg font-semibold">Hunt a bug</h1>
        <p className="max-w-prose text-dim">
          Pick an injected bug and search seeds until an invariant breaks. The first violating seed opens in the recorder,
          frozen on the violation.
        </p>
        {engineStatus.state === "loading" && (
          <p className="mt-2 max-w-prose text-sm" data-testid="hunt-engine-note">
            <Status tone="neutral">Loading the simulator</Status>{" "}
            <span className="text-dim">A hunt started now begins when the WebAssembly simulator is ready.</span>
          </p>
        )}
        {engineStatus.state !== "loading" && caps.kind === "fixture" && (
          <p className="mt-2 max-w-prose text-sm" data-testid="hunt-engine-note">
            <Status tone="warn">Bundled traces only</Status>{" "}
            <span className="text-dim">
              The WebAssembly simulator is not available, so a hunt only examines the bundled recorded seeds with the chosen
              profile: <span data-testid="hunt-bundled-count">{bundled === 1 ? "1 seed" : `${String(bundled)} seeds`}</span> for{" "}
              {profile}.
            </span>
          </p>
        )}
        {caps.kind === "wasm" && (
          <p className="mt-2 max-w-prose text-sm text-dim" data-testid="hunt-engine-note">
            Seeds run in your browser on {caps.maxWorkers} {caps.maxWorkers === 1 ? "worker" : "workers"}. Worker i takes
            seeds 1+i, 1+i+{caps.maxWorkers}, and so on, until the first violation.
          </p>
        )}
        <form
          className="mt-3 flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void start();
          }}
        >
          <div>
            <label className="label" htmlFor="hunt-mutation">Mutation</label>
            <select
              id="hunt-mutation"
              className="field max-w-[20rem]"
              value={mutation}
              disabled={running}
              onChange={(e) => {
                if (isMutationName(e.target.value)) setMutation(e.target.value);
              }}
            >
              {MUTATIONS.map((m) => (
                <option key={m} value={m}>{m} {titles.get(m) ?? ""}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="hunt-profile">Fault profile</label>
            <select
              id="hunt-profile"
              className="field"
              value={profile}
              disabled={running}
              onChange={(e) => {
                if (isProfile(e.target.value)) setProfile(e.target.value);
              }}
            >
              {PROFILES.map((p) => (
                <option key={p} value={p}>{p}</option>
              ))}
            </select>
          </div>
          {running ? (
            <button type="button" className="btn" onClick={() => { svc.hunt.cancel(); }}>Cancel</button>
          ) : (
            <button type="submit" className="btn btn-primary" data-testid="hunt">Hunt</button>
          )}
        </form>
      </section>
      <section className="panel p-4" aria-labelledby="hunt-progress-title">
        <h2 id="hunt-progress-title" className="mb-2 text-sm font-semibold">Progress</h2>
        <dl className="num grid max-w-xl grid-cols-2 gap-x-6 gap-y-1 sm:grid-cols-4" data-testid="hunt-progress">
          <div><dt className="label">Seeds explored</dt><dd className="text-xl">{progress?.seedsExplored ?? 0}</dd></div>
          <div><dt className="label">Seeds/s</dt><dd className="text-xl">{(progress?.seedsPerSecond ?? 0).toFixed(1)}</dd></div>
          <div><dt className="label">Workers</dt><dd className="text-xl">{progress?.workers ?? 0}</dd></div>
          <div><dt className="label">Elapsed</dt><dd className="text-xl">{((progress?.elapsedMs ?? 0) / 1000).toFixed(2)} s</dd></div>
        </dl>
        {/* The live region is this line alone: it changes when a hunt starts, finds a violation, or stops, not with the counters. */}
        <div className="mt-3 min-h-[3rem]" role="status" data-testid="hunt-status">
          {status.kind === "idle" && <p className="text-dim">No hunt yet.</p>}
          {status.kind === "running" && <p><Status tone="neutral">Searching for {status.request.mutation}</Status></p>}
          {status.kind === "found" && (
            <p><Status tone="bad">Violation found at seed {status.replay.request.seed.toString()}</Status> <span className="text-dim">Opened in the recorder.</span></p>
          )}
          {status.kind === "not-found" && <p><Status tone="warn">No violation found</Status> <span className="text-dim">{status.reason}</span></p>}
          {status.kind === "cancelled" && <p><Status tone="neutral">Cancelled</Status></p>}
          {status.kind === "error" && <p><Status tone="bad">Hunt failed</Status> <span className="text-dim">{status.message}</span></p>}
        </div>
      </section>
    </div>
  );
}
