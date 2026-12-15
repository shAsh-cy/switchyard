import { useEffect, useState } from "react";
import { HowSession } from "../../engine/session/howSession.ts";
import { workloadRoute } from "../../engine/model/workloadRoute.ts";
import { checkedWhenText, invariantCards, type MutationHit } from "../../engine/model/invariantCards.ts";
import { mutationTable } from "../../engine/model/mutationTable.ts";
import { withoutCode } from "../../engine/model/mutationFacets.ts";
import { happyPath, isNote } from "../../engine/model/sequence.ts";
import { diagramEdges } from "../../engine/model/stateDiagram.ts";
import { transitionKey, type TransitionStory } from "../../engine/model/transitionStories.ts";
import { formatUrlState, type UrlState } from "../../engine/url/urlState.ts";
import { useReducedMotion, useStore } from "../hooks.ts";
import { useServices } from "../services.ts";
import { Card, Chip, Nameplate, Status } from "../components/index.ts";
import { REPO } from "./links.ts";
import { ChipKey, NeverFiredChip, NotDetectedChip, firedText } from "../bugs/ChipKey.tsx";
import { SequenceDiagram } from "./SequenceDiagram.tsx";
import { StateMachine } from "./StateMachine.tsx";
import { YardLegendCard } from "./YardLegendCard.tsx";

const doc = (path: string) => `${REPO}/blob/main/${path}`;

function route(t: TransitionStory): UrlState {
  const s = t.story;
  return { view: "recorder", seed: s.seed, profile: s.profile, mutations: s.mutations, at: t.from, txn: t.txn, ...workloadRoute(s.workload) };
}

export function HowPage() {
  const svc = useServices();
  const [how] = useState(() => new HowSession(svc.engine));
  const stories = useStore(how.transitions);
  // The page's stories load while it is open; leaving it stops the load.
  useEffect(() => {
    const abort = new AbortController();
    void how.load(abort.signal);
    return () => {
      abort.abort();
    };
  }, [how]);
  const reduced = useReducedMotion();
  const items = happyPath();
  const cards = invariantCards(mutationTable);
  // Whether a sandbox API is configured is fixed when the app starts.
  const sandbox = svc.sandbox.state.get().connection.kind !== "unconfigured";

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
          <Nameplate as="h1" size="lg">How it works</Nameplate>
          <p className="mt-2 max-w-[72ch] text-muted">
            A payer PSP, a switch, and two banks move fake money with idempotent messages. The switch owns each payment&apos;s
            state machine and commits every state change together with its next request. The simulator runs all of them,
            the network, disks, and clocks from one 64-bit seed, and checks the invariants below after every event. The
            recorder draws each payment as traffic through a railway yard: the stations are the actors, the cars their
            messages, the signals their states.
          </p>
        </div>
        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
          <li><a href={doc("docs/PROTOCOL.md")}>Protocol</a></li>
          <li><a href={doc("docs/INVARIANTS.md")}>Invariants</a></li>
          <li><a href={doc("docs/TRACE_FORMAT.md")}>Trace format</a></li>
          <li><a href={doc("docs/MUTATIONS.md")}>Mutations</a></li>
        </ul>
      </Card>

      <YardLegendCard legend={how.legend} />

      <div className="grid grid-cols-1 gap-4">
        <Card aria-labelledby="sm-title" className="min-w-0">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <Nameplate as="h2" id="sm-title">The switch state machine</Nameplate>
            <p className="text-sm text-muted" data-testid="sm-coverage">
              {stories === null ? "Reading the bundled stories" : `${String(covered)} of ${String(diagramEdges.length)} transitions have a story`}
            </p>
          </div>
          <p className="mt-1 max-w-prose text-sm text-muted">
            The yard draws this machine as the switch&apos;s points. Select a transition to play a bundled run that takes it,
            from the payment&apos;s step before. Terminal states have a double border in their signal colour: green COMPLETED,
            red FAILED, blue REVERSED. Dashed transitions are in no bundled
            story.
          </p>
          <div className="mt-3">
            <StateMachine stories={stories} hrefFor={hrefFor} onPlay={play} sandbox={sandbox} />
          </div>
        </Card>

        <Card aria-labelledby="seq-title" className="grid min-w-0 grid-cols-1 gap-3">
          <div className="min-w-0">
            <Nameplate as="h2" id="seq-title">A payment that completes</Nameplate>
            <p className="mt-1 max-w-prose text-sm text-muted">
              Requests are solid, replies dashed, in the order the clean story&apos;s trace records them. The switch answers Pay
              at once with PENDING. Once the credit is posted the outcome is decided: at CREDIT_POSTED the switch pushes
              COMPLETED to the PSP (the coloured StatusReply arrow), and the PSP answers the client while the debit&apos;s
              commit finishes and the switch reaches COMPLETED. The push is a hint: if it is lost, the PSP learns the
              status by polling with Status.
            </p>
          </div>
          <SequenceDiagram items={items} label="Happy-path sequence between the client, the payer PSP, the switch, bank1 (the payer bank), and bank2 (the payee bank)" />
          <ol className="sr-only">
            {items.map((it, i) => (
              <li key={i}>{isNote(it) ? `${it.over} reaches ${it.label}` : `${it.from} to ${it.to}: ${it.label}`}</li>
            ))}
          </ol>
        </Card>
      </div>

      {/* One card holds the heading and the invariant cards, so the heading does not float between cards. */}
      <Card aria-labelledby="inv-title" className="space-y-3" data-testid="invariants">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <Nameplate as="h2" id="inv-title">The invariants, and the bugs that break them</Nameplate>
          <p className="text-sm text-muted">Counts are searches, from the measured mutation table.</p>
        </div>
        {/* A grid in reading order: cards run along each row in invariant number order. */}
        <ul className="grid grid-cols-1 items-start gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
          <Card as="li" pad="md" elevation={2} className="flex min-w-0 flex-col gap-2">
            <h3 className="font-semibold">Reading the cards</h3>
            <p className="text-sm text-muted">
              Each card lists the injected bugs that broke the invariant, then those expected to break it that it never caught
              first. A chip counts the searches, out of the measured total, in which this invariant fired first.
            </p>
            <ChipKey variant="how" searches={mutationTable.searches} />
          </Card>
          {cards.map((c) => (
            <Card as="li" key={c.id} pad="md" elevation={2} className="flex min-w-0 flex-col gap-2" data-testid={`inv-${c.code}`}>
              <h3 className="flex flex-wrap items-baseline gap-2 font-semibold">
                <span className="num">{c.code}</span>
                <span>{withoutCode(c.name)}</span>
              </h3>
              {c.statement !== null && <p className="text-sm text-muted">{c.statement}</p>}
              {c.when !== null && <p className="text-xs text-muted">{checkedWhenText[c.when]}</p>}
              {c.hits.length === 0 ? (
                <div className="pt-1">
                  <p className="ui-label">Violated by</p>
                  <p className="text-sm text-muted">No mutation targets it.</p>
                </div>
              ) : (
                // Mutations that made it fire apart from those expected to that it never caught first:
                // a bug no invariant caught is not listed as violating this one.
                <>
                  {c.violatedBy.length > 0 && <Hits title="Violated by" code={c.code} name={c.name} hits={c.violatedBy} />}
                  {c.notCaught.length > 0 && <Hits title="Expected but not caught" code={c.code} name={c.name} hits={c.notCaught} />}
                </>
              )}
            </Card>
          ))}
        </ul>
      </Card>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card aria-labelledby="dst-title">
          <Nameplate as="h2" id="dst-title">Deterministic simulation</Nameplate>
          <p className="mt-2 text-sm text-muted">
            Faults (drops, duplicates, delays, partitions, crashes, clock jumps) are drawn from the seed, so a seed is a
            complete recipe: the same seed always produces a byte-identical trace, and a failing seed is a reproducible bug
            report. Mutations are deliberate bugs compiled in with a build tag; a hunt searches seeds until an invariant
            catches one. The recorder plays a trace of fixed 64-byte records, each naming its causal parent, and walks the
            chain from a violation back to its root.
          </p>
        </Card>
        <Card aria-labelledby="runs-title">
          <Nameplate as="h2" id="runs-title">What this page runs</Nameplate>
          <p className="mt-2 text-sm text-muted">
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

/** One list of an invariant card: the mutations under a heading, each with its chip. */
function Hits({ title, code, name, hits }: { readonly title: string; readonly code: string; readonly name: string; readonly hits: readonly MutationHit[] }) {
  return (
    <div className="pt-1">
      <p className="ui-label">{title}</p>
      <ul className="space-y-1 text-sm">
        {hits.map((h) => (
          <li key={h.id} className="flex items-start gap-2" data-testid={`inv-${code}-${h.id}`} data-undetected={h.undetected ? "true" : undefined}>
            <span className="num shrink-0 font-semibold">{h.id}</span>
            <span className="min-w-0 flex-1">{h.title}</span>
            {h.undetected ? (
              <NotDetectedChip byDesign={h.byDesign} />
            ) : h.count > 0 ? (
              <Chip tone={h.expected ? "accent" : "muted"} title={`fired first in ${String(h.count)} of ${String(h.searches)} searches`}>
                {/* The gallery's notation, "I8 ×20", in both views. */}
                <span className="num">{firedText(code, h.count)}</span>
              </Chip>
            ) : (
              <NeverFiredChip code={code} name={name} />
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
