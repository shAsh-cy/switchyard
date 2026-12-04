import { useState } from "react";
import mutationsTable from "../../gen/mutations.json";
import { MUTATIONS, PROFILES, isMutationName, isProfile, type MutationName, type Profile } from "../../engine/sim/params.ts";
import { useEngineStatus, useStore } from "../hooks.ts";
import { useServices } from "../services.ts";
import { Button, Card, Select, Stat, Status } from "../components/index.ts";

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
    <div className="space-y-4">
      <Card>
        <h1 className="text-lg font-semibold">Hunt a bug</h1>
        <p className="mt-1 max-w-prose text-muted">
          Pick an injected bug and search seeds until an invariant breaks. The first violating seed opens in the recorder,
          frozen on the violation.
        </p>
        {engineStatus.state === "loading" && (
          <p className="mt-2 max-w-prose text-sm" data-testid="hunt-engine-note">
            <Status tone="muted">Loading the simulator</Status>{" "}
            <span className="text-muted">A hunt started now begins when the WebAssembly simulator is ready.</span>
          </p>
        )}
        {engineStatus.state !== "loading" && caps.kind === "fixture" && (
          <p className="mt-2 max-w-prose text-sm" data-testid="hunt-engine-note">
            <Status tone="warning">Bundled traces only</Status>{" "}
            <span className="text-muted">
              The WebAssembly simulator is not available, so a hunt only examines the bundled recorded seeds with the chosen
              profile: <span data-testid="hunt-bundled-count">{bundled === 1 ? "1 seed" : `${String(bundled)} seeds`}</span> for{" "}
              {profile}.
            </span>
          </p>
        )}
        {caps.kind === "wasm" && (
          <p className="mt-2 max-w-prose text-sm text-muted" data-testid="hunt-engine-note">
            Seeds run in your browser on {caps.maxWorkers} {caps.maxWorkers === 1 ? "worker" : "workers"}. Worker i takes
            seeds 1+i, 1+i+{caps.maxWorkers}, and so on, until the first violation.
          </p>
        )}
        <form
          className="mt-4 flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void start();
          }}
        >
          <Select
            id="hunt-mutation"
            label="Mutation"
            className="max-w-[20rem]"
            value={mutation}
            disabled={running}
            onChange={(e) => {
              if (isMutationName(e.target.value)) setMutation(e.target.value);
            }}
          >
            {MUTATIONS.map((m) => (
              <option key={m} value={m}>{m} {titles.get(m) ?? ""}</option>
            ))}
          </Select>
          <Select
            id="hunt-profile"
            label="Fault profile"
            value={profile}
            disabled={running}
            onChange={(e) => {
              if (isProfile(e.target.value)) setProfile(e.target.value);
            }}
          >
            {PROFILES.map((p) => (
              <option key={p} value={p}>{p}</option>
            ))}
          </Select>
          {running ? (
            <Button icon="close" onClick={() => { svc.hunt.cancel(); }}>Cancel</Button>
          ) : (
            <Button type="submit" variant="primary" icon="hunt" data-testid="hunt">Hunt</Button>
          )}
        </form>
      </Card>
      <Card aria-labelledby="hunt-progress-title">
        <h2 id="hunt-progress-title" className="mb-3 text-sm font-semibold">Progress</h2>
        <dl className="grid max-w-2xl grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-4" data-testid="hunt-progress">
          <Stat label="Seeds explored" value={progress?.seedsExplored ?? 0} />
          <Stat label="Seeds/s" value={(progress?.seedsPerSecond ?? 0).toFixed(1)} />
          <Stat label="Workers" value={progress?.workers ?? 0} />
          <Stat label="Elapsed" value={((progress?.elapsedMs ?? 0) / 1000).toFixed(2)} unit="s" />
        </dl>
        {/* The live region is this line alone: it changes when a hunt starts, finds a violation, or stops, not with the counters. */}
        <div className="mt-3 min-h-[3rem]" role="status" data-testid="hunt-status">
          {status.kind === "idle" && <p className="text-muted">No hunt yet.</p>}
          {status.kind === "running" && <p><Status tone="muted">Searching for {status.request.mutation}</Status></p>}
          {status.kind === "found" && (
            <p><Status tone="violation">Violation found at seed {status.replay.request.seed.toString()}</Status> <span className="text-muted">Opened in the recorder.</span></p>
          )}
          {status.kind === "not-found" && <p><Status tone="warning">No violation found</Status> <span className="text-muted">{status.reason}</span></p>}
          {status.kind === "cancelled" && <p><Status tone="muted">Cancelled</Status></p>}
          {status.kind === "error" && <p><Status tone="violation">Hunt failed</Status> <span className="text-muted">{status.message}</span></p>}
        </div>
      </Card>
    </div>
  );
}
