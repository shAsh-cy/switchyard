import { useEffect, useMemo, useRef, useState } from "react";
import { workloadRoute } from "../../engine/model/workloadRoute.ts";
import { describeWorkload, huntWorkload } from "../../engine/model/huntWorkload.ts";
import { invariantLabel, invariantName } from "../../engine/model/describe.ts";
import { mutationTable } from "../../engine/model/mutationTable.ts";
import type { HuntStatus } from "../../engine/session/huntSession.ts";
import type { HuntLane, HuntProgress } from "../../engine/sim/engine.ts";
import { MUTATIONS, PROFILES, isMutationName, isProfile, profileDescriptions, type MutationName, type Profile } from "../../engine/sim/params.ts";
import { equivalentAdr, equivalentText, formatMs, undetected } from "../../engine/model/mutationFacets.ts";
import { NotDetectedChip } from "../bugs/ChipKey.tsx";
import { HUNT_MAX_SEEDS } from "../../engine/wasm/wasmEngine.ts";
import { useEngineStatus, useStore } from "../hooks.ts";
import { useServices } from "../services.ts";
import { Button, Card, Chip, Select, Stat, Status } from "../components/index.ts";
import { SeedGrid, idleLanes } from "./SeedGrid.tsx";
import { Sparkline } from "./Sparkline.tsx";

/** How long the found violation stays on screen before the recorder opens it. */
export const HANDOFF_MS = 2500;

const rows = new Map(mutationTable.mutations.map((m) => [m.id, m]));

/** A mutation as the picker lists it; one that no measured search detected says so, as everywhere else. */
export function mutationOption(m: MutationName): string {
  const row = rows.get(m);
  if (row === undefined) return m;
  return undetected(mutationTable, row) ? `${m} ${row.title} (not detected)` : `${m} ${row.title}`;
}

function progressOf(status: HuntStatus): HuntProgress | null {
  return status.kind === "idle" || status.kind === "error" ? null : status.progress;
}

/** Keeps the lanes of the report before the current one, to mark the cells that just ran. */
function usePrevious(lanes: readonly HuntLane[]): readonly HuntLane[] | undefined {
  const [pair, setPair] = useState<{ cur: readonly HuntLane[]; prev: readonly HuntLane[] | undefined }>({ cur: lanes, prev: undefined });
  if (pair.cur !== lanes) setPair({ cur: lanes, prev: pair.cur });
  return pair.prev;
}

export function HuntPage({ preset }: { readonly preset: MutationName | null }) {
  const svc = useServices();
  const status = useStore(svc.hunt.status);
  const rates = useStore(svc.hunt.rates);
  const theme = useStore(svc.theme.theme);
  const engineStatus = useEngineStatus(svc.engine);
  // The mutation of the bundled caught-bug story is known to be implemented.
  const caught = svc.engine.stories().find((s) => s.mutations.length > 0)?.mutations[0];
  const [mutation, setMutation] = useState<MutationName>(preset ?? caught ?? "M09");
  const [profile, setProfile] = useState<Profile>("swarm");
  // The found hunt that this page will hand to the recorder unless the reader stays.
  const [handoff, setHandoff] = useState<HuntStatus | null>(null);
  // The explanations and the mutation card, folded away below 768 px.
  const [details, setDetails] = useState(false);
  const running = status.kind === "running";
  const caps = svc.engine.capabilities;
  const bundled = svc.engine.stories().filter((s) => s.profile === profile).length;
  const workload = huntWorkload(svc.engine.stories(), mutation, profile);

  const open = (s: HuntStatus) => {
    if (s.kind !== "found") return;
    const req = s.replay.request;
    setHandoff(null);
    svc.recorder.show(s.replay, { atFirstViolation: true });
    svc.nav.go({ view: "recorder", seed: req.seed, profile: req.profile, mutations: req.mutations, at: null, txn: null, ...workloadRoute(req.workload) }, "push");
  };

  useEffect(() => {
    if (handoff === null) return;
    const t = setTimeout(() => {
      open(handoff);
    }, HANDOFF_MS);
    return () => {
      clearTimeout(t);
    };
    // open only reads services, which never change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handoff]);

  const start = async () => {
    setHandoff(null);
    const r = await svc.hunt.start(workload === null ? { mutation, profile } : { mutation, profile, workload: workload.workload });
    if (r.kind === "found") setHandoff(r);
  };

  const progress = progressOf(status);
  const elapsed = ((progress?.elapsedMs ?? 0) / 1000).toFixed(2);
  // A finished hunt too short to chart names its duration in the chart's place (design review 10, J9).
  const finishedIn = status.kind === "found" || status.kind === "not-found" || status.kind === "cancelled" ? elapsed : null;
  const lanes = useMemo(() => progress?.lanes ?? idleLanes(caps.maxWorkers), [progress, caps.maxWorkers]);
  const previous = usePrevious(lanes);
  const row = rows.get(mutation);
  const equivalent = row === undefined ? null : equivalentAdr(row);

  return (
    <div className="space-y-4">
      {/* The text column keeps a reading width; the card about the mutation takes the rest, so no empty band
          opens between them on a wide screen (design review 10, finding 25). */}
      <Card className="grid gap-6 lg:grid-cols-[minmax(0,40rem)_minmax(20rem,1fr)]">
        <div className="min-w-0">
          <h1 className="text-lg font-semibold">Hunt a bug</h1>
          <p className="mt-1 max-w-prose text-muted">
            Pick an injected bug. Every worker runs its own seeds through the simulator until an invariant breaks; the
            violating seed then opens in the recorder, frozen on the violation.
          </p>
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
              className="w-full max-w-[22rem]"
              value={mutation}
              disabled={running}
              onChange={(e) => {
                if (isMutationName(e.target.value)) setMutation(e.target.value);
              }}
            >
              {MUTATIONS.map((m) => (
                <option key={m} value={m}>{mutationOption(m)}</option>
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
              aria-describedby="hunt-profile-help"
            >
              {PROFILES.map((p) => (
                <option key={p} value={p}>{p}</option>
              ))}
            </Select>
            {running ? (
              <Button icon="close" onClick={() => { svc.hunt.cancel(); }}>Cancel</Button>
            ) : (
              <Button type="submit" variant="primary" icon="hunt" data-testid="hunt">
                {/* A bug no measured search detected runs to the seed cap: the button says so (design review 11, finding 23). */}
                {row !== undefined && undetected(mutationTable, row) ? `Hunt (runs to ${HUNT_MAX_SEEDS.toLocaleString("en-US")} seeds)` : "Hunt"}
              </Button>
            )}
          </form>
          {row !== undefined && undetected(mutationTable, row) && (
            <p className="mt-3 flex max-w-prose flex-wrap items-center gap-x-2 gap-y-1 text-sm" data-testid="hunt-undetected">
              <NotDetectedChip />
              <span className="text-muted">
                No invariant caught {row.id} in {row.searches} measured searches, so this hunt will most likely run until you cancel it
                or it reaches {HUNT_MAX_SEEDS.toLocaleString("en-US")} seeds.
              </span>
            </p>
          )}
          {/* On a phone the details fold away, so the search is on the first screen. */}
          <Button
            size="sm"
            variant="ghost"
            className="mt-3 md:hidden"
            icon={details ? "chevron-up" : "chevron-down"}
            aria-expanded={details}
            aria-controls="hunt-details"
            onClick={() => { setDetails(!details); }}
            data-testid="hunt-details-toggle"
          >
            {details ? "Hide the details" : `Details: ${row?.id ?? mutation}, ${profile}, workers, workload`}
          </Button>
          <div id="hunt-details" className={details ? "" : "hidden md:block"}>
            <EngineNote state={engineStatus.state} kind={caps.kind} workers={caps.maxWorkers} bundled={bundled} profile={profile} />
            <p id="hunt-profile-help" className="mt-2 max-w-prose text-sm text-muted">Fault profile {profile}: {profileDescriptions[profile].toLowerCase()}.</p>
            <p className="mt-1 max-w-prose text-sm text-muted" data-testid="hunt-workload">
              {workload === null
                ? "Each seed runs the simulator's default workload."
                : `Each seed runs the workload of the bundled story \u201c${workload.story.title}\u201d: ${describeWorkload(workload.workload)}.`}
            </p>
          </div>
        </div>
        {row !== undefined && (
          <div className={details ? "" : "hidden md:block"}>
            <Card as="aside" elevation={2} pad="md" aria-label={`About ${row.id}`} data-testid="hunt-mutation-info">
              <p className="flex flex-wrap items-center gap-2">
                <Chip tone="accent"><span className="num">{row.id}</span></Chip>
                <span className="font-semibold">{row.title}</span>
              </p>
              <p className="mt-2 text-sm text-muted">{row.description}</p>
              {equivalent === null ? (
                <p className="mt-3 flex flex-wrap items-center gap-2 text-sm">
                  <span className="text-muted">Should break</span>
                  {row.expected.map((code) => <Chip key={code}><span className="num">{code}</span></Chip>)}
                </p>
              ) : (
                // As the bug gallery words it (design review 10, J10).
                <p className="mt-3 text-sm text-muted">{equivalentText(equivalent)}.</p>
              )}
              {/* An undetected mutation is marked once, under the picker, so this card does not repeat it. */}
              {!undetected(mutationTable, row) && (
                <p className="mt-2 text-sm text-muted" data-testid="hunt-measured">
                  {!mutationTable.measured
                    ? "Not yet measured."
                    : `Measured: detected in ${String(row.detected)} of ${String(row.searches)} searches, a median of ${String(row.median_seeds ?? 0)} ${row.median_seeds === 1 ? "seed" : "seeds"} and ${formatMs(row.median_ms)}.`}
                </p>
              )}
            </Card>
          </div>
        )}
      </Card>
      {status.kind === "found" && (
        <FoundCard
          status={status}
          pending={handoff === status}
          onOpen={() => { open(status); }}
          onStay={() => { setHandoff(null); }}
        />
      )}
      <Card aria-labelledby="hunt-progress-title">
        <div className="flex flex-wrap items-center gap-3">
          <h2 id="hunt-progress-title" className="text-md font-semibold">Search</h2>
          <StateChip status={status} />
        </div>
        <dl className="mt-3 grid grid-cols-2 items-end gap-x-6 gap-y-3 sm:grid-cols-4 lg:grid-cols-[repeat(4,minmax(0,9rem))_minmax(0,1fr)]" data-testid="hunt-progress">
          <Stat label="Seeds explored" value={(progress?.seedsExplored ?? 0).toLocaleString("en-US")} />
          {/* Before a hunt, the workers the hunt will use, as the note above says. */}
          <Stat label="Workers" value={progress?.workers ?? caps.maxWorkers} />
          <Stat label="Elapsed" value={elapsed} unit="s" />
          {/* The latest sample while the hunt runs; once it stops, seeds explored over the time elapsed, so the
              three numbers agree (design review 7, finding 24). */}
          <Stat
            label={status.kind === "running" || status.kind === "idle" ? "Seeds/s" : "Seeds/s, average"}
            value={(status.kind === "running" ? (rates.at(-1) ?? progress?.seedsPerSecond ?? 0) : (progress?.seedsPerSecond ?? 0)).toFixed(1)}
          />
          <div className="col-span-2 min-w-0 sm:col-span-4 lg:col-span-1">
            <Sparkline values={rates} unit="/s" done={status.kind !== "running"} finishedIn={finishedIn} label="Seeds per second over the hunt" />
          </div>
        </dl>
        {/* The live region is this line alone: it changes when a hunt starts, finds a violation, or stops, not with the counters. */}
        <div className="mt-3 min-h-[1.5rem]" role="status" data-testid="hunt-status">
          {status.kind === "idle" && <p className="text-muted">No hunt yet.</p>}
          {status.kind === "running" && (
            <p className="inline-flex items-center gap-2 font-semibold text-accent">
              <RunningDot />
              <span>Searching for {status.request.mutation}</span>
            </p>
          )}
          {status.kind === "found" && (
            <p>
              {/* The card above is headed "Violation found"; this line says why the search stopped. */}
              <Status tone="violation">
                Stopped at seed {status.violation.seed.toString()}
                {status.violation.invariant !== null && `, which broke ${invariantName(status.violation.invariant)}`}
              </Status>
            </p>
          )}
          {status.kind === "not-found" && <p><Status tone="warning">No violation found</Status> <span className="text-muted">{status.reason}</span></p>}
          {status.kind === "cancelled" && <p><Status tone="muted">Cancelled</Status></p>}
          {status.kind === "error" && <p><Status tone="violation">Hunt failed</Status> <span className="text-muted">{status.message}</span></p>}
        </div>
        <div className="mt-4">
          <SeedGrid lanes={lanes} previous={previous} theme={theme} />
        </div>
      </Card>
    </div>
  );
}

function StateChip({ status }: { readonly status: HuntStatus }) {
  switch (status.kind) {
    case "idle":
      return <Chip>Idle</Chip>;
    case "running":
      return <Chip tone="accent"><RunningDot />Running</Chip>;
    case "found":
      return <Chip tone="violation" shape>Violation</Chip>;
    case "not-found":
      return <Chip tone="warning" shape>None found</Chip>;
    case "cancelled":
      return <Chip>Cancelled</Chip>;
    case "error":
      return <Chip tone="violation" shape>Failed</Chip>;
  }
}

/**
 * A dot that pulses while a hunt runs, so running does not read as a
 * checkbox; under reduced motion the global rule stops the pulse.
 */
function RunningDot() {
  return (
    <svg width="8" height="8" viewBox="0 0 8 8" aria-hidden="true" className="inline-block shrink-0 animate-pulse">
      <circle cx="4" cy="4" r="4" fill="currentColor" />
    </svg>
  );
}

function EngineNote({ state, kind, workers, bundled, profile }: { readonly state: string; readonly kind: string; readonly workers: number; readonly bundled: number; readonly profile: Profile }) {
  if (state === "loading") {
    return (
      <p className="mt-2 max-w-prose text-sm" data-testid="hunt-engine-note">
        <Status tone="muted">Loading the simulator</Status>{" "}
        <span className="text-muted">A hunt started now begins when the WebAssembly simulator is ready.</span>
      </p>
    );
  }
  if (kind === "fixture") {
    return (
      <p className="mt-2 max-w-prose text-sm" data-testid="hunt-engine-note">
        <Status tone="warning">Bundled traces only</Status>{" "}
        <span className="text-muted">
          The WebAssembly simulator is not available, so a hunt only examines the bundled recorded seeds with the chosen
          profile: <span data-testid="hunt-bundled-count">{bundled === 1 ? "1 seed" : `${String(bundled)} seeds`}</span> for {profile}.
        </span>
      </p>
    );
  }
  return (
    <p className="mt-2 max-w-prose text-sm text-muted" data-testid="hunt-engine-note">
      Seeds run in your browser on {workers} {workers === 1 ? "worker" : "workers"}. Worker i runs seeds i, i+{workers}, i+
      {2 * workers}, and so on; the search ends at the lowest violating seed.
    </p>
  );
}

function FoundCard({ status, pending, onOpen, onStay }: { readonly status: Extract<HuntStatus, { kind: "found" }>; readonly pending: boolean; readonly onOpen: () => void; readonly onStay: () => void }) {
  const v = status.violation;
  const lane = status.progress.lanes?.findIndex((l) => l.found === v.seed) ?? -1;
  // Other workers can hit a higher violating seed before the search stops; the lowest is reported.
  const others = (status.progress.lanes ?? []).flatMap((l, i) => (l.found === null || l.found === v.seed ? [] : [{ worker: i + 1, seed: l.found }]));
  const ref = useRef<HTMLDivElement>(null);
  // On a phone the card starts below the fold, under the explanation: bring it into view once.
  useEffect(() => {
    const el = ref.current;
    if (el !== null && typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "nearest" });
  }, [status]);
  return (
    <div ref={ref} className="scroll-mt-4 scroll-mb-20">
      <Card edge="violation" aria-labelledby="hunt-found-title" data-testid="hunt-found">
        <div className="flex flex-wrap items-start gap-x-8 gap-y-4">
          <div className="min-w-0 flex-1">
            <h2 id="hunt-found-title" className="flex flex-wrap items-center gap-2 text-md font-semibold">
              <Status tone="violation">Violation found</Status>
              <span aria-hidden="true" className="hidden text-muted sm:inline">|</span>
              <span className="text-muted">{status.request.mutation} with the {status.request.profile} profile</span>
            </h2>
            {/* Seeds explored is in the Search card below, so it is not repeated here. */}
            {/* Stats sized to their values, side by side, not spread across the card (finding 25). */}
            <dl className="mt-3 grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-[repeat(3,max-content)] sm:gap-x-12">
              <Stat label="Seed" value={v.seed.toString()} />
              {/* The code is the stat; the name is a caption under it, so a long name never sets the card's width. */}
              <Stat
                label="Invariant"
                value={
                  v.invariant === null ? (
                    "unknown"
                  ) : (
                    <>
                      {invariantLabel(v.invariant)}{" "}
                      <span className="block font-sans text-sm font-normal text-muted" data-testid="hunt-found-invariant-name">
                        {invariantName(v.invariant).replace(/^I\d+\s*/, "")}
                      </span>
                    </>
                  )
                }
              />
              {lane >= 0 && <Stat label="Found by worker" value={String(lane + 1)} />}
            </dl>
            {others.length > 0 && (
              <p className="mt-3 text-sm text-muted" data-testid="hunt-found-others">
                {others.map((o) => `Worker ${String(o.worker)} also hit seed ${o.seed.toString()}`).join("; ")}. The search reports the
                lowest violating seed.
              </p>
            )}
          </div>
          <div className="flex flex-col items-start gap-2">
            <div className="flex flex-wrap gap-2">
              <Button variant="primary" icon="recorder" onClick={onOpen} data-testid="hunt-open">Open in the recorder</Button>
              {pending && <Button onClick={onStay} data-testid="hunt-stay">Stay here</Button>}
            </div>
            <p className="text-sm text-muted" data-testid="hunt-handoff">
              {pending ? `Opening in the recorder in ${String(HANDOFF_MS / 1000)} s.` : "The run replays from the seed, frozen on the violation."}
            </p>
          </div>
        </div>
      </Card>
    </div>
  );
}
