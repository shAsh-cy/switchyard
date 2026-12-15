import { memo, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { sameRequest, type ReplayRequest } from "../../engine/sim/engine.ts";
import { DEFAULT_ZOOM, type LoadedRun } from "../../engine/session/recorderSession.ts";
import { Store } from "../../engine/session/store.ts";
import { captionIndexAt, type Caption } from "../../engine/narration/narrate.ts";
import { freezeSteps } from "../../engine/narration/steps.ts";
import type { ViolationExplanation } from "../../engine/model/explain.ts";
import type { StoryInfo } from "../../fixtures/catalog.ts";
import { mutationTable } from "../../engine/model/mutationTable.ts";
import { withoutBugs } from "../../engine/url/runs.ts";
import { MsgKind } from "../../gen/constants.ts";
import { useMediaQuery, useReducedMotion, useStore } from "../hooks.ts";
import { useServices } from "../services.ts";
import { EventTable } from "./EventTable.tsx";
import { EvidenceStrip } from "./EvidenceStrip.tsx";
import { BELOW_ID, Inspector } from "./Inspector.tsx";
import { Legend } from "./Legend.tsx";
import { CaptionBar, NarrationList } from "./Narration.tsx";
import { RunControls } from "./RunControls.tsx";
import { Scrubber } from "./Scrubber.tsx";
import { StoryPairLine, StoryPicker, type StoryPair } from "./StoryPicker.tsx";
import { Timeline } from "./Timeline.tsx";
import { Transport } from "./Transport.tsx";
import { ViolationCard } from "./ViolationCard.tsx";
import { ConservationMeter } from "./ConservationMeter.tsx";
import { Button, Card, Shape, TextButton } from "../components/index.ts";
import type { SeqRange } from "../../engine/timeline/viewport.ts";
import { formatAmountsIn, formatDelta } from "../../engine/model/units.ts";
import { conservation } from "../../engine/state/ledgerView.ts";
import { faintMeaning, legendKeys } from "../../engine/model/legend.ts";
import { chainFit, onLanes, wholeFit } from "../../engine/timeline/fit.ts";
import { RunTraffic } from "../../engine/payment/traffic.ts";
import { plotWidthFor } from "../../engine/timeline/renderer.ts";
import { PaymentModels } from "../../engine/payment/models.ts";
import { YardStage } from "../../engine/yard/stage.ts";
import { Yard } from "../yard/Yard.tsx";

const TABLE_ID = "event-table";
/**
 * The step a story opens on, paused, as the first send of a message kind in its payment: story 2 (the lost Credit)
 * opens on its Credit, so the story's title and the step it is about read first.
 */
const STORY_OPENING: Partial<Record<StoryInfo["id"], number>> = { timeout: MsgKind.MsgCredit };

// The panes under the timeline re-render only when their own props change, and
// they follow the playhead one render behind it (see useDeferredValue below).
const LaggingInspector = memo(Inspector);
const LaggingEventTable = memo(EventTable);
const LaggingNarration = memo(NarrationList);
const LEGEND_ID = "timeline-legend";
/** The id of the payment's ordered step list. */
const STEPS_ID = "story-steps";
/**
 * Height of the legend's line under the timeline, and of the rest of the timeline card under the timeline without
 * it. The legend opens on request only, and the timeline's height does not follow it, so it is one of the sizes the
 * layout tests draw whatever the story, the mode, or the legend's state.
 */
const LEGEND_LINE = 20;

const BELOW_TIMELINE = 216;
/**
 * A phone's timeline: a compact overview of the payment beside its ordered step list, which is the primary view there
 * (the canvas labels the narrated step alone). CANVAS_SIZES holds the canvas it gives.
 */
const PHONE_HEIGHT = 280;
/** A phone's timeline is the screen less the page's and the card's padding. */
const PHONE_INSET = 50;
/**
 * Where arrows may go unlabelled (the fit's rules, fit.ts): payments of this
 * many events or more, and plots narrower than this many pixels.
 */
const SHORT_PAYMENT = 40;
const NARROW_PLOT = 400;
const NO_CAPTIONS: readonly Caption[] = [];
const NO_STEPS: readonly number[] = [];

export function RecorderView() {
  const svc = useServices();
  const { recorder, nav } = svc;
  const status = useStore(recorder.status);
  const reduced = useReducedMotion();
  const [firstRun, setFirstRun] = useState(() => !svc.prefs.firstRunDone());
  const [share, setShare] = useState<{ link: string; copied: boolean } | null>(null);
  const narrow = useMediaQuery("(max-width: 640px)");
  const [runOpen, setRunOpen] = useState(false);
  const wasmFailed = useStore(svc.engine.status).state === "wasm-failed";

  const request = status.kind === "empty" ? null : status.kind === "ready" ? status.run.request : status.request;
  const stories = svc.engine.stories();
  const currentStory = request === null ? null : (stories.find((s) => sameRequest(s, request))?.id ?? null);
  // The story whose recorded run ends in a caught bug, read from the fixture data.
  const bugStory = stories.find((s) => s.recorded.violation !== null) ?? null;

  /** Loads a run. A request with a workload (a story's) carries it in the link, so the link replays the same trace. */
  const run = (req: ReplayRequest, opts: RunOptions) => {
    const w = req.workload;
    setShare(null);
    recorder.zoom.set(DEFAULT_ZOOM);
    nav.go(
      {
        view: "recorder",
        seed: req.seed,
        profile: req.profile,
        mutations: req.mutations,
        at: null,
        txn: opts.txn ?? null,
        payments: w?.payments ?? null,
        accounts: w?.accounts ?? null,
        banks: w?.banks ?? null,
        faultPhaseMs: w?.faultPhaseMs ?? null,
      },
      "push",
    );
    // A story with an opening step opens paused on it, so its title and the step it is about read first.
    const opening = opts.opening ?? null;
    if (opening !== null) void recorder.load(req, { autoplay: false, atFirstSend: opening });
    else void recorder.load(req, { autoplay: opts.autoplay && !reduced, atEnd: reduced, txn: opts.txn ?? undefined });
  };

  const pickStory = (s: StoryInfo) => {
    run(s, { autoplay: true, opening: STORY_OPENING[s.id] ?? null });
  };

  // A story with an injected bug and the same run without it are one click apart, each way.
  const pairStory = request === null ? undefined : stories.find((s) => s.mutations.length > 0 && (sameRequest(s, request) || isWithoutBugs(s, request)));
  const pair: StoryPair | null =
    pairStory === undefined || request === null
      ? null
      : {
          withBug: sameRequest(pairStory, request),
          bug: bugName(pairStory),
          onSwitch: sameRequest(pairStory, request)
            ? () => {
                run(withoutBugs(pairStory), { autoplay: true, txn: pairStory.focusTxn });
              }
            : () => {
                pickStory(pairStory);
              },
          unavailable: sameRequest(pairStory, request) && wasmFailed ? WITHOUT_BUG_UNAVAILABLE : null,
        };

  const dismiss = () => {
    svc.prefs.setFirstRunDone();
    setFirstRun(false);
  };

  const shareLink = async () => {
    const r = recorder.run;
    if (r === null) return;
    const c = recorder.cursor.get();
    const route = nav.route.get();
    // A bundled story replays its trace only with its own workload, so its links carry it.
    const w = stories.find((s) => sameRequest(s, r.request))?.workload;
    const link = nav.href({
      ...route,
      payments: route.payments ?? w?.payments ?? null,
      accounts: route.accounts ?? w?.accounts ?? null,
      banks: route.banks ?? w?.banks ?? null,
      faultPhaseMs: route.faultPhaseMs ?? w?.faultPhaseMs ?? null,
      view: "recorder",
      seed: r.request.seed,
      profile: r.request.profile,
      mutations: r.request.mutations,
      at: c.seq,
      txn: c.selectedTxn,
    });
    const copied = await svc.copy(link);
    setShare({ link, copied });
  };

  return (
    <div className="space-y-3">
      <h1 className="sr-only">Recorder</h1>
      <EvidenceStrip
        onWatchBug={
          bugStory === null
            ? null
            : () => {
                pickStory(bugStory);
              }
        }
      />
      <div id="recorder-picker" className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
        <StoryPicker stories={stories} firstRun={firstRun} current={currentStory} onPick={pickStory} onDismiss={dismiss} />
        {narrow && (
          <Button size="sm" icon={runOpen ? "chevron-up" : "chevron-down"} aria-expanded={runOpen} aria-controls="run-controls" onClick={() => { setRunOpen(!runOpen); }}>
            Run a seed
          </Button>
        )}
        {(!narrow || runOpen) && (
          <div id="run-controls" className="min-w-0">
            <RunControls
              key={request === null ? "none" : `${request.seed}-${request.profile}-${request.mutations.join()}`}
              initial={request}
              busy={status.kind === "loading"}
              onRun={(r) => {
                run(r, { autoplay: true });
              }}
              onShare={() => void shareLink()}
              shareLink={share?.link ?? null}
              copied={share?.copied ?? false}
            />
          </div>
        )}
      </div>
      {status.kind === "ready" ? (
        <ReadyRecorder
          key={status.run.id}
          run={status.run}
          summary={summaryOf(stories.find((s) => s.id === currentStory))}
          onShareLink={shareLink}
          copied={share?.copied ?? false}
          pair={pair}
        />
      ) : status.kind === "error" ? (
        <Card pad="lg" edge="warning" className="flex min-h-[420px] flex-col items-start justify-center gap-2" role="alert" data-testid="run-error">
          <h2 className="text-md font-semibold">This run cannot be shown</h2>
          <p className="max-w-prose text-muted">{status.message}</p>
          <div className="flex flex-wrap gap-2">
            {stories.map((s) => (
              <Button key={s.id} icon="play" onClick={() => { pickStory(s); }}>
                Play: {s.title}
              </Button>
            ))}
          </div>
        </Card>
      ) : (
        <Card className="min-h-[420px]" aria-busy="true" aria-label="Loading the run">
          <p className="mb-2 text-muted">{status.kind === "loading" ? `Loading seed ${status.request.seed.toString()}` : "Preparing the recorder"}</p>
          <div className="skeleton h-[320px] w-full rounded" />
        </Card>
      )}
    </div>
  );
}

interface RunOptions {
  readonly autoplay: boolean;
  /** Opens paused on the payment's first send of this message kind (STORY_OPENING). */
  readonly opening?: number | null;
  /** The payment to follow; the run's focus payment when absent. */
  readonly txn?: bigint | null;
}

const WITHOUT_BUG_UNAVAILABLE = "The simulator did not load, so only the recorded stories can be shown.";

/** Whether `req` is `story`'s run with every bug off, workload and all: the story's counterpart. */
function isWithoutBugs(story: StoryInfo, req: ReplayRequest): boolean {
  return req.mutations.length === 0 && req.workload !== undefined && sameRequest(withoutBugs(story), req);
}

/** "M05, cancel without tombstone": a story's injected bug by id and title. */
function bugName(story: StoryInfo): string {
  const id = story.mutations[0];
  const title = mutationTable.mutations.find((m) => m.id === id)?.title;
  return title === undefined ? story.mutations.join(", ") : `${story.mutations.join(", ")}, ${title.charAt(0).toLowerCase()}${title.slice(1)}`;
}

/** A story's summary with its amounts grouped like every other amount in the recorder. */
function summaryOf(story: StoryInfo | undefined): string | null {
  return story === undefined ? null : formatAmountsIn(story.summary);
}

interface Frozen {
  readonly seq: number;
  readonly text: ViolationExplanation;
}

interface ReadyProps {
  readonly run: LoadedRun;
  /** The bundled story's summary, when the run is one. */
  readonly summary: string | null;
  readonly onShareLink: () => Promise<void>;
  readonly copied: boolean;
  /** The bug story and its run without the bug, one click apart, with the story's steps and its freeze-frame. */
  readonly pair: StoryPair | null;
}

function ReadyRecorder({ run, summary, onShareLink, copied, pair }: ReadyProps) {
  const svc = useServices();
  const { recorder, nav } = svc;
  const cursor = useStore(recorder.cursor);
  const focus = useStore(recorder.focus);
  const chainOn = useStore(recorder.chain);
  const zoom = useStore(recorder.zoom);
  const reduced = useReducedMotion();
  const narrow = useMediaQuery("(max-width: 640px)");
  // Beside the timeline (xl) the caption strip is the one narration; the column beside it holds the inspector.
  const wide = useMediaQuery("(min-width: 1280px)");
  // The run's payment models, which every view of a payment reads, and the yard that draws the selected one.
  // Story playback walks the selected payment at its model's pace.
  const [models] = useState(() => {
    const m = new PaymentModels(run);
    run.controller.setPace(m);
    return m;
  });
  const [yard] = useState(() => new YardStage(run.controller, models, { focus: recorder.focus, select: (seq) => { recorder.select(seq); }, decoder: run.decoder }));
  const [allTrafficStore] = useState(() => new Store(false));
  const [fitStore] = useState(() => new Store(0));
  const [visibleStore] = useState(() => new Store<SeqRange | null>(null));
  const allTraffic = useStore(allTrafficStore);
  const [legend, setLegend] = useState(false);
  const [stepsOpen, setStepsOpen] = useState(false);
  const stepsRef = useRef<HTMLElement>(null);
  // The step list opened from the caption takes the focus, so a keyboard reaches its steps next.
  useEffect(() => {
    if (stepsOpen) stepsRef.current?.focus();
  }, [stepsOpen]);
  // All traffic adds a lane for every bank the payment does not touch, so other payments show in full.
  const lanes = useMemo(
    () => (allTraffic ? run.model.lanesWithOthers(cursor.selectedTxn) : run.model.lanesFor(cursor.selectedTxn)),
    [run, cursor.selectedTxn, allTraffic],
  );
  const txn = cursor.selectedTxn;
  const payment = models.of(txn);
  const captions = payment?.captions ?? NO_CAPTIONS;
  const current = captionIndexAt(captions, cursor.seq);
  const storySeqs = payment?.steps ?? NO_STEPS;

  // With a payment selected and the rest hidden, playback steps through that payment's events.
  useEffect(() => {
    run.controller.setPaymentPlayback(!allTraffic);
  }, [run, allTraffic]);

  // The freeze-frame stays up while the reader steps through its numbered
  // events, until playback resumes.
  const explanation = useMemo(() => (cursor.frozenOn === null ? null : recorder.explanation()), [recorder, cursor.frozenOn]);
  const [frozen, setFrozen] = useState<Frozen | null>(null);
  useEffect(() => {
    if (explanation !== null) setFrozen(explanation);
  }, [explanation]);
  useEffect(() => {
    if (cursor.playing) setFrozen(null);
  }, [cursor.playing]);
  const steps = useMemo(() => {
    if (frozen === null) return null;
    const vtxn = run.decoder.txn(frozen.seq);
    const caps = models.of(vtxn)?.captions ?? NO_CAPTIONS;
    return freezeSteps(run.decoder, caps, run.index.causalChain(frozen.seq), frozen.text.cites);
  }, [frozen, run, models]);
  const stepNumbers = useMemo(() => (steps === null ? null : new Map(steps.map((s) => [s.seq, s.n]))), [steps]);
  // The ledger's conservation status at the violation, for the freeze card, when money is not conserved there.
  // With it, the meter in small, so the imbalance is on screen while the inspector is folded.
  const frozenState = useMemo(() => (frozen === null ? null : recorder.stateAt(frozen.seq)), [frozen, recorder]);
  const balance = useMemo(() => {
    if (frozenState === null) return null;
    const c = conservation(frozenState);
    if (c.status !== "unbalanced") return null;
    const drift = c.summary.customerDrift;
    return `${formatDelta(drift)}\u00a0INR ${drift > 0n ? "created" : "lost"}, money not conserved`;
  }, [frozenState]);
  // The freeze-frame fits its whole numbered chain, first step to last, into the timeline.
  const chainRange = useMemo<SeqRange | null>(() => {
    if (steps === null || steps.length === 0) return null;
    const seqs = steps.map((s) => s.seq);
    return { from: Math.min(...seqs), to: Math.max(...seqs) };
  }, [steps]);

  // Mirror the paused frame into the address bar so a reload reproduces it.
  useEffect(() => {
    if (cursor.playing || nav.route.get().view !== "recorder") return;
    nav.go(
      { view: "recorder", seed: run.request.seed, profile: run.request.profile, mutations: run.request.mutations, at: cursor.seq, txn: cursor.selectedTxn },
      "replace",
    );
  }, [nav, run, cursor.playing, cursor.seq, cursor.selectedTxn]);

  // Announce violations to assistive technology when playback stops on one.
  useEffect(() => {
    if (explanation !== null) svc.announcer.set(`Violation at event ${explanation.seq}. ${explanation.text.headline}`);
  }, [svc.announcer, explanation]);

  const goTo = useCallback(
    (seq: number) => {
      run.controller.seek(seq);
      recorder.setFocus(seq);
    },
    [run, recorder],
  );
  const stepCaption = useCallback(
    (i: number) => {
      const c = captions[Math.max(0, Math.min(captions.length - 1, i))];
      if (c !== undefined) goTo(c.seq);
    },
    [captions, goTo],
  );
  // The timeline, transport, and caption follow every event at once. The
  // inspector, the event table, and the story list render at a lower priority
  // that React can interrupt, so a playback step never blocks the page for
  // long; they catch up within a frame or two.
  const laggingSeq = useDeferredValue(cursor.seq);
  const laggingInspected = useDeferredValue(focus ?? cursor.seq);
  const laggingCurrent = useDeferredValue(current);

  // Where the timeline starts on the page, so it can fill the rest of the first screen.
  const topRef = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(() => window.innerHeight);
  // The timeline's width, for the legend's axis-break entry.
  const [timelineWidth, setTimelineWidth] = useState(() => window.innerWidth);
  useLayoutEffect(() => {
    // A phone's timeline has a fixed height, so nothing needs measuring;
    // skipping it saves a forced layout of the whole page while it loads.
    if (narrow) return;
    const measure = () => {
      const el = topRef.current;
      if (el === null) return;
      setTop(Math.round(el.getBoundingClientRect().top + window.scrollY));
      setViewportHeight(window.innerHeight);
      setTimelineWidth(el.clientWidth);
    };
    measure();
    // Only what sits above the timeline moves it: the header, a status banner,
    // the evidence strip, and the story picker. Watching the whole page would
    // measure again (a forced layout) whenever the inspector or the event table
    // changed height during playback.
    const ro = new ResizeObserver(measure);
    for (const el of document.querySelectorAll("header, [data-testid='engine-status'], [data-testid='evidence'], #recorder-picker")) ro.observe(el);
    window.addEventListener("resize", measure);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [narrow]);

  // Both legends list only what the view draws; a phone shows no key while the legend is closed.
  const legendView = useMemo(() => {
    if (!legend && narrow) return null;
    const view = { frozen: steps !== null, allTraffic };
    const events = txn === null ? null : run.index.eventsOf(txn);
    const source = onLanes(run.model, lanes, txn, new RunTraffic(run.model, models.of(txn)));
    // The same fits the timeline makes (Timeline.tsx), to learn whether its axis has breaks.
    const plotPx = plotWidthFor(narrow ? window.innerWidth - PHONE_INSET : timelineWidth);
    const chainSeqs = steps?.map((s) => s.seq) ?? [];
    const fit =
      events === null ? null : chainSeqs.length > 0 ? chainFit(source, chainSeqs, plotPx, events) : wholeFit(source, events, plotPx);
    const first = events?.[0] ?? 0;
    const last = events?.at(-1) ?? 0;
    const bands = [...(source.crashes ?? []), ...(source.partitions ?? [])].some((b) => b.start <= last && b.end >= first);
    const keys = legendKeys(run.model, {
      ...view,
      events,
      flights: txn === null ? null : run.model.flightsOf(txn),
      bands,
      tones: new Set(captions.map((c) => c.tone)),
      chain: chainOn && focus !== null,
      breaks: (fit?.warp.breaks.length ?? 0) > 0,
      crowded: allTraffic || (events?.length ?? 0) >= SHORT_PAYMENT || plotPx < NARROW_PLOT,
    });
    return { keys, faint: faintMeaning(view) };
  }, [legend, steps, allTraffic, txn, run, models, lanes, narrow, timelineWidth, captions, chainOn, focus]);

  const violationCard =
    frozen === null || steps === null ? null : (
      <ViolationCard
        seq={frozen.seq}
        text={frozen.text}
        steps={steps}
        onStep={goTo}
        onCause={() => {
          recorder.stepToCause();
        }}
        onReplay={() => {
          recorder.replay();
        }}
        onCopy={() => void onShareLink()}
        copied={copied}
        balance={balance}
        meter={frozenState === null ? null : <ConservationMeter state={frozenState} selectedTxn={run.decoder.txn(frozen.seq)} compact />}
        tight={wide}
        onWithoutBug={pair?.withBug === true && pair.unavailable === null ? pair.onSwitch : null}
      />
    );
  // The inspector is beside the timeline (xl) or beside the events, the same in every state.
  // Beside the timeline, unless a freeze-frame's card leaves it no room to show its ledger whole (Inspector).
  const [inspectorBelow, setInspectorBelow] = useState(false);
  const inspectorBeside = wide && !(inspectorBelow && violationCard !== null);
  const label = `Train graph of ${txn === null ? "every payment" : `payment ${txn.toString()}`} over virtual time, with lanes ${lanes.map((l) => (l.role === "" ? l.label : `${l.label} (${l.role})`)).join(", ")}. Playhead at event ${cursor.seq}.`;
  // The timeline takes the height the page has left above the fold, with the
  // scrubber, transport, and caption, and the legend's room, under it.
  const below = BELOW_TIMELINE + LEGEND_LINE;

  const height = narrow ? PHONE_HEIGHT : top > 0 ? Math.max(260, Math.min(620, viewportHeight - top - below)) : 360;
  // The payment's ordered step list: each step moves the playhead to its event, the current one highlighted.
  const storyCard = (
    <Card className="flex min-h-0 flex-1 flex-col gap-2">
      <h2 className="text-sm font-semibold">
        {txn === null ? "Story" : `Story of txn ${txn.toString()}`}
        {captions.length > 0 && <span className="num ml-2 font-normal text-muted">{captions.length} story steps</span>}
      </h2>
      {summary !== null && <p className="text-sm text-muted" data-testid="story-summary">{summary}</p>}
      {pair !== null && <StoryPairLine pair={pair} />}
      <LaggingNarration captions={captions} current={laggingCurrent} onStep={stepCaption} flow={narrow} />
    </Card>
  );

  return (
    <>
      {/* On a phone the compact yard and the ordered step list under it are the primary view of the payment, under
          the story strip; the timeline further down is a compact overview that labels the narrated step alone. */}
      {/* A caught violation is named first, above the steps, with a link to the card that explains it further down. */}
      {narrow && frozen !== null && (
        <Card pad="sm">
          <p className="flex items-start gap-2 text-sm font-semibold text-violation" data-testid="violation-banner">
            <span className="mt-1"><Shape tone="violation" size={10} /></span>
            <span className="min-w-0 flex-1">
              {frozen.text.headline}{" "}
              <TextButton
                onClick={() => {
                  document.getElementById("violation-title")?.scrollIntoView({ block: "start", behavior: reduced ? "auto" : "smooth" });
                }}
              >
                How it happened
              </TextButton>
            </span>
          </p>
        </Card>
      )}
      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 xl:grid-cols-[minmax(0,1fr)_25rem]">
        <Card pad="sm" className="min-w-0 space-y-2" aria-label="Yard and train graph">
          {/* The yard leads: the selected payment on the railway panel, with the caption and the transport directly
              under it. The timeline follows, at the height it takes as the first view under the story picker, so its
              canvas keeps the sizes its layout tests draw (canvasSizes.ts). */}
          <div ref={topRef}>
            <Yard stage={yard} theme={svc.theme.theme} />
          </div>
          {/* On a phone the ordered step list follows the yard directly: the picture of the step, then every step
              to tap, the current one marked. The list is how a phone moves through a payment, so it comes before the
              caption row (the step counter and the buttons that step) and the transport, which scrub. */}
          {narrow && (
            <section id={STEPS_ID} aria-label="Steps of the payment" className="flex flex-col" data-testid="story-steps">
              {storyCard}
            </section>
          )}
          {/* The caption of the step at the playhead, with the step counter, the buttons that step through the story,
              and (beside the timeline) the button that opens every step: directly under the yard on a wider screen. */}
          <CaptionBar
            captions={captions}
            current={current}
            onStep={stepCaption}
            txn={txn}
            seq={cursor.seq}
            small={narrow}
            onAllSteps={narrow ? undefined : () => { setStepsOpen(!stepsOpen); }}
            allStepsOpen={stepsOpen}
            allStepsId={STEPS_ID}
          />
          {!narrow && stepsOpen && (
            <section id={STEPS_ID} ref={stepsRef} tabIndex={-1} aria-label="Steps of the payment" className="flex max-h-72 flex-col rounded-sm border border-border p-1 focus-visible:outline-2 focus-visible:outline-accent" data-testid="story-steps">
              {pair !== null && <div className="px-1 pb-1"><StoryPairLine pair={pair} /></div>}
              <LaggingNarration captions={captions} current={laggingCurrent} onStep={stepCaption} />
            </section>
          )}
          <Transport
            run={run}
            cursor={cursor}
            zoom={recorder.zoom}
            zoomValue={zoom}
            allTraffic={allTraffic}
            onAllTraffic={(on) => { allTrafficStore.set(on); }}
            step={txn === null ? null : { index: current, count: captions.length }}
            onFit={() => {
              recorder.zoom.set(DEFAULT_ZOOM);
              fitStore.update((n) => n + 1);
            }}
          />
          {/* The scrubber follows the transport: at 1366 x 768 the yard, its caption, and the transport fit above the fold. */}
          <Scrubber run={run} seq={cursor.seq} selectedTxn={cursor.selectedTxn} theme={svc.theme.theme} visible={visibleStore} />
          <Timeline
            model={run.model}
            index={run.index}
            controller={run.controller}
            focus={recorder.focus}
            chain={recorder.chain}
            zoom={recorder.zoom}
            theme={svc.theme.theme}
            payments={models}
            lanes={lanes}
            label={label}
            describedBy={TABLE_ID}
            height={height}
            allTraffic={allTrafficStore}
            fit={fitStore}
            steps={stepNumbers}
            fitTo={chainRange}
            visible={visibleStore}
            animate={!reduced}
            storySteps={storySeqs}
            onPick={goTo}
          />

          {/* The legend is a disclosure, closed at first; while it is closed a one-line key beside its button names
              the glyphs met first. */}
          <div className="flex items-center gap-3">
            <Button
              size="sm"
              variant="ghost"
              icon={legend ? "chevron-up" : "chevron-down"}
              aria-expanded={legend}
              aria-controls={LEGEND_ID}
              onClick={() => { setLegend(!legend); }}
            >
              {/* One label whether the one-line key shows or not. */}
              Legend
            </Button>
            {!legend && !narrow && (
              <div className="min-w-0 flex-1">
                <Legend compact present={legendView?.keys} />
              </div>
            )}
          </div>
          {legend && <Legend id={LEGEND_ID} present={legendView?.keys} faint={legendView?.faint} />}
        </Card>
        {(wide || violationCard !== null || !narrow) && (
        <aside className="min-w-0 xl:relative" aria-label={frozen !== null ? (wide ? "Violation and inspector" : "Violation") : wide ? "Inspector" : "Story of the payment"}>
          {/* On a phone the column flows at its full height in the page: no box scrolls inside the scrolling page. */}
          <div className={`flex flex-col xl:absolute xl:inset-0 xl:max-h-none ${narrow ? "" : "max-h-[28rem]"}`}>
            {wide ? (
              // Beside the timeline the inspector keeps its place in every state; a
              // freeze-frame's card goes above it and the inspector folds to its tabs.
              <div className="flex min-h-0 flex-1 flex-col gap-1.5">
                {violationCard ?? (summary !== null && <p className="text-sm text-muted" data-testid="story-summary">{summary}</p>)}
                <LaggingInspector session={recorder} run={run} seq={laggingInspected} selectedTxn={cursor.selectedTxn} storySteps={storySeqs} chainOn={chainOn} fill folded={violationCard !== null} onBelow={setInspectorBelow} />
              </div>
            ) : (
              (violationCard ?? (narrow ? null : storyCard))
            )}
          </div>
        </aside>
        )}
      </div>
      <div className={`grid grid-cols-[minmax(0,1fr)] gap-4 ${inspectorBeside ? "" : "lg:grid-cols-2"}`}>
        {!inspectorBeside && <LaggingInspector id={wide ? BELOW_ID : undefined} session={recorder} run={run} seq={laggingInspected} selectedTxn={cursor.selectedTxn} storySteps={storySeqs} chainOn={chainOn} />}
        <section aria-labelledby="events-title" className="flex flex-col gap-1">
          <h2 id="events-title" className="text-sm font-semibold">Departures</h2>
          <LaggingEventTable id={TABLE_ID} session={recorder} run={run} seq={laggingSeq} selectedTxn={cursor.selectedTxn} payments={models} height={narrow ? 360 : 500} stacked={narrow} />

        </section>
      </div>
    </>
  );
}
