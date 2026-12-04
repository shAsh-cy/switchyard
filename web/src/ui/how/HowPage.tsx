import { useEffect, useState } from "react";
import { workloadRoute } from "../../engine/model/workloadRoute.ts";
import { stateNames } from "../../gen/constants.ts";
import { checkedWhenText, invariantCards } from "../../engine/model/invariantCards.ts";
import { mutationTable } from "../../engine/model/mutationTable.ts";
import { happyPath, isNote, statusPush } from "../../engine/model/sequence.ts";
import { diagramEdges } from "../../engine/model/stateDiagram.ts";
import { transitionKey, transitionStories, type TransitionStory } from "../../engine/model/transitionStories.ts";
import { formatUrlState, type UrlState } from "../../engine/url/urlState.ts";
import { useReducedMotion } from "../hooks.ts";
import { useServices } from "../services.ts";
import { Card, Chip, Status } from "../components/index.ts";
import { REPO } from "./links.ts";
import { ChipKey } from "../bugs/ChipKey.tsx";
import { SequenceDiagram } from "./SequenceDiagram.tsx";
import { StateMachine } from "./StateMachine.tsx";

const doc = (path: string) => `${REPO}/blob/main/${path}`;

function route(t: TransitionStory): UrlState {
  const s = t.story;
  return { view: "recorder", seed: s.seed, profile: s.profile, mutations: s.mutations, at: t.from, txn: t.txn, ...workloadRoute(s.workload) };
}

/** Finds the bundled story that takes each switch transition, from the recorded traces. */
function useTransitionStories(): ReadonlyMap<string, TransitionStory> | null {
  const { engine } = useServices();
  const [found, setFound] = useState<ReadonlyMap<string, TransitionStory> | null>(null);
  useEffect(() => {
    const abort = new AbortController();
    transitionStories(engine.stories(), async (s) => (await engine.replay(s, abort.signal)).trace).then(
      (m) => {
        if (!abort.signal.aborted) setFound(m);
      },
      () => {
        if (!abort.signal.aborted) setFound(new Map());
      },
    );
    return () => {
      abort.abort();
    };
  }, [engine]);
  return found;
}

export function HowPage() {
  const svc = useServices();
  const stories = useTransitionStories();
  const reduced = useReducedMotion();
  const items = happyPath();
  const push = statusPush();
  const cards = invariantCards(mutationTable);

  const play = (t: TransitionStory) => {
    const r = route(t);
    void svc.recorder.load(t.story, { at: t.from, txn: t.txn, autoplay: !reduced });
    svc.nav.go(r, "push");
  };
  const hrefFor = (t: TransitionStory) => formatUrlState(route(t)) || "?";
  const covered = stories === null ? 0 : diagramEdges.filter((e) => stories.has(transitionKey(e.from, e.to))).length;

  return (
    <div className="space-y-4">
      <Card pad="lg" className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-end">
        <div className="min-w-0">
          <h1 className="text-lg font-semibold">How it works</h1>
          <p className="mt-1 max-w-[72ch] text-muted">
            A payer PSP, a switch, and two banks move fake money with idempotent messages. The switch owns each payment&apos;s
            state machine and commits every state change together with its next request. The simulator runs all of them,
            the network, disks, and clocks from one 64-bit seed, and checks the invariants below after every event.
          </p>
        </div>
        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
          <li><a href={doc("docs/PROTOCOL.md")}>Protocol</a></li>
          <li><a href={doc("docs/INVARIANTS.md")}>Invariants</a></li>
          <li><a href={doc("docs/TRACE_FORMAT.md")}>Trace format</a></li>
          <li><a href={doc("docs/MUTATIONS.md")}>Mutations</a></li>
        </ul>
      </Card>

      <div className="grid grid-cols-1 gap-4">
        <Card aria-labelledby="sm-title" className="min-w-0">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 id="sm-title" className="text-md font-semibold">The switch state machine</h2>
            <p className="text-sm text-muted" data-testid="sm-coverage">
              {stories === null ? "Reading the bundled stories" : `${String(covered)} of ${String(diagramEdges.length)} transitions have a story`}
            </p>
          </div>
          <p className="mt-1 max-w-prose text-sm text-muted">
            Select a transition to play a bundled run that takes it, from the payment&apos;s step before. Terminal states have a
            double border. Dashed transitions are in no bundled story.
          </p>
          <div className="mt-3">
            <StateMachine stories={stories} hrefFor={hrefFor} onPlay={play} />
          </div>
          <ul className="mt-3 grid grid-cols-1 gap-x-6 gap-y-1 text-sm md:grid-cols-2 xl:grid-cols-3" data-testid="transition-list">
            {diagramEdges.map((e) => {
              const key = transitionKey(e.from, e.to);
              const t = stories?.get(key);
              return (
                <li key={key} className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                  <span className="num text-xs">{stateNames[e.from]} to {stateNames[e.to]}</span>
                  {t === undefined ? (
                    <span className="text-xs text-muted">{stories === null ? "" : "no bundled story"}</span>
                  ) : (
                    <a
                      className="text-xs"
                      href={hrefFor(t)}
                      onClick={(ev) => {
                        if (ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey) return;
                        ev.preventDefault();
                        play(t);
                      }}
                    >
                      {t.story.title}
                    </a>
                  )}
                </li>
              );
            })}
          </ul>
        </Card>

        <Card aria-labelledby="seq-title" className="grid min-w-0 grid-cols-1 gap-3 lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]">
          <div className="min-w-0">
            <h2 id="seq-title" className="text-md font-semibold">A payment that completes</h2>
            <p className="mt-1 max-w-prose text-sm text-muted">
              Requests are solid, replies dashed. The switch answers Pay at once with PENDING; the PSP polls with Status until the
              status is terminal.
              {push !== null && " After the terminal commit the switch also pushes the status to the PSP, a best-effort hint; polling stays."}
            </p>
          </div>
          <SequenceDiagram items={items} label="Happy-path sequence between the client, PSP, switch, remitter bank, and beneficiary bank" />
          <ol className="sr-only">
            {items.map((it, i) => (
              <li key={i}>{isNote(it) ? `${it.over} reaches ${it.label}` : `${it.from} to ${it.to}: ${it.label}`}</li>
            ))}
          </ol>
        </Card>
      </div>

      <section aria-labelledby="inv-title" className="space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="inv-title" className="text-md font-semibold">The invariants, and the bugs that break them</h2>
          <p className="text-sm text-muted">Counts are searches, from the measured mutation table.</p>
        </div>
        <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
          <Card as="li" pad="md" className="flex min-w-0 flex-col gap-2">
            <h3 className="font-semibold">Reading the cards</h3>
            <p className="text-sm text-muted">
              Each card lists the injected bugs that broke the invariant. A chip counts the searches, out of the measured total, in
              which this invariant was the first to fire.
            </p>
            <ChipKey expected column />
          </Card>
          {cards.map((c) => (
            <Card as="li" key={c.id} pad="md" className="flex min-w-0 flex-col gap-2" data-testid={`inv-${c.code}`}>
              <h3 className="flex flex-wrap items-baseline gap-2 font-semibold">
                <span className="num">{c.code}</span>
                <span>{c.name.replace(/^I\d+\s*/, "")}</span>
              </h3>
              {c.statement !== null && <p className="text-sm text-muted">{c.statement}</p>}
              {c.when !== null && <p className="text-xs text-muted">{checkedWhenText[c.when]}</p>}
              <div className="pt-1">
                <p className="ui-label">Violated by</p>
                {c.hits.length === 0 ? (
                  <p className="text-sm text-muted">No mutation targets it.</p>
                ) : (
                  <ul className="space-y-1 text-sm">
                    {c.hits.map((h) => (
                      <li key={h.id} className="flex items-baseline gap-2" data-testid={`inv-${c.code}-${h.id}`}>
                        <span className="num shrink-0 font-semibold">{h.id}</span>
                        <span className="min-w-0 flex-1 truncate" title={h.title}>{h.title}</span>
                        {h.count > 0 ? (
                          <Chip tone={h.expected ? "accent" : "muted"} title={`fired first in ${String(h.count)} of ${String(h.searches)} searches`}>
                            <span className="num">{h.count}/{h.searches}</span>
                          </Chip>
                        ) : (
                          <Chip tone="warning" title="expected, but never fired first">expected</Chip>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </Card>
          ))}
        </ul>
      </section>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card aria-labelledby="dst-title">
          <h2 id="dst-title" className="text-md font-semibold">Deterministic simulation</h2>
          <p className="mt-1 text-sm text-muted">
            Faults (drops, duplicates, delays, partitions, crashes, clock jumps) are drawn from the seed, so a seed is a
            complete recipe: the same seed always produces a byte-identical trace, and a failing seed is a reproducible bug
            report. Mutations are deliberate bugs compiled in with a build tag; a hunt searches seeds until an invariant
            catches one. The recorder plays a trace of fixed 64-byte records, each naming its causal parent, and walks the
            chain from a violation back to its root.
          </p>
        </Card>
        <Card aria-labelledby="runs-title">
          <h2 id="runs-title" className="text-md font-semibold">What this page runs</h2>
          <p className="mt-1 text-sm text-muted">
            The same Go code as the command-line tool, compiled to WebAssembly and run in up to four Web Workers that share
            one compiled module. Replays and hunts run in your browser; nothing is sent to a server. The bundled stories are
            traces recorded from the same simulator, so they play while it loads.
          </p>
          <p className="mt-2 text-sm"><Status tone="ok">Same bytes</Status> <span className="text-muted">A replay in the browser and on the command line produce the same trace and state hash.</span></p>
        </Card>
      </div>
    </div>
  );
}
