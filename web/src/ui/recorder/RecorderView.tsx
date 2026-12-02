import { useEffect, useMemo, useState } from "react";
import { sameRequest, type ReplayRequest } from "../../engine/sim/engine.ts";
import type { LoadedRun } from "../../engine/session/recorderSession.ts";
import type { StoryInfo } from "../../fixtures/catalog.ts";
import { useMediaQuery, useReducedMotion, useStore } from "../hooks.ts";
import { useServices } from "../services.ts";
import { EventTable } from "./EventTable.tsx";
import { Inspector } from "./Inspector.tsx";
import { Legend } from "./Legend.tsx";
import { RunControls } from "./RunControls.tsx";
import { Scrubber } from "./Scrubber.tsx";
import { StoryPicker } from "./StoryPicker.tsx";
import { Timeline } from "./Timeline.tsx";
import { Transport } from "./Transport.tsx";
import { ViolationCard } from "./ViolationCard.tsx";

const TABLE_ID = "event-table";

export function RecorderView() {
  const svc = useServices();
  const { recorder, nav } = svc;
  const status = useStore(recorder.status);
  const reduced = useReducedMotion();
  const [firstRun, setFirstRun] = useState(() => !svc.prefs.firstRunDone());
  const [share, setShare] = useState<{ link: string; copied: boolean } | null>(null);

  const request = status.kind === "empty" ? null : status.kind === "ready" ? status.run.request : status.request;
  const stories = svc.engine.stories();
  const currentStory = request === null ? null : (stories.find((s) => sameRequest(s, request))?.id ?? null);

  const run = (req: ReplayRequest, autoplay: boolean) => {
    setShare(null);
    nav.go({ view: "recorder", seed: req.seed, profile: req.profile, mutations: req.mutations, at: null, txn: null }, "push");
    void recorder.load(req, { autoplay: autoplay && !reduced, atEnd: reduced });
  };

  const pickStory = (s: StoryInfo) => {
    run(s, true);
  };

  const dismiss = () => {
    svc.prefs.setFirstRunDone();
    setFirstRun(false);
  };

  const shareLink = async () => {
    const r = recorder.run;
    if (r === null) return;
    const c = recorder.cursor.get();
    const link = nav.href({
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
      <StoryPicker stories={stories} firstRun={firstRun} current={currentStory} onPick={pickStory} onDismiss={dismiss} />
      <section className="panel p-3">
        <RunControls
          key={request === null ? "none" : `${request.seed}-${request.profile}-${request.mutations.join()}`}
          initial={request}
          busy={status.kind === "loading"}
          onRun={(r) => {
            run(r, true);
          }}
          onShare={() => void shareLink()}
          shareLink={share?.link ?? null}
          copied={share?.copied ?? false}
        />
      </section>
      {status.kind === "ready" ? (
        <ReadyRecorder run={status.run} onShareLink={shareLink} copied={share?.copied ?? false} />
      ) : status.kind === "error" ? (
        <section className="panel flex min-h-[420px] flex-col items-start justify-center gap-2 p-6" role="alert" data-testid="run-error">
          <h2 className="text-base font-semibold">This run cannot be shown</h2>
          <p className="max-w-prose text-dim">{status.message}</p>
          <div className="flex flex-wrap gap-2">
            {stories.map((s) => (
              <button key={s.id} type="button" className="btn" onClick={() => { pickStory(s); }}>
                Play: {s.title}
              </button>
            ))}
          </div>
        </section>
      ) : (
        <section className="panel min-h-[420px] p-3" aria-busy="true" aria-label="Loading the run">
          <p className="mb-2 text-dim">{status.kind === "loading" ? `Loading seed ${status.request.seed.toString()}` : "Preparing the recorder"}</p>
          <div className="skeleton h-[320px] w-full rounded" />
        </section>
      )}
    </div>
  );
}

function ReadyRecorder({ run, onShareLink, copied }: { readonly run: LoadedRun; readonly onShareLink: () => Promise<void>; readonly copied: boolean }) {
  const svc = useServices();
  const { recorder, nav } = svc;
  const cursor = useStore(recorder.cursor);
  const focus = useStore(recorder.focus);
  const chainOn = useStore(recorder.chain);
  const zoom = useStore(recorder.zoom);
  const narrow = useMediaQuery("(max-width: 640px)");
  const lanes = useMemo(() => run.model.lanesFor(cursor.selectedTxn), [run, cursor.selectedTxn]);
  const explanation = useMemo(() => (cursor.frozenOn === null ? null : recorder.explanation()), [recorder, cursor.frozenOn]);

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

  const inspected = focus ?? cursor.seq;
  const label = `Swimlane timeline of ${run.decoder.length} events across ${lanes.map((l) => l.label).join(", ")}. Playhead at event ${cursor.seq}.`;

  return (
    <>
      {run.synthetic && (
        <p className="text-xs text-dim" data-testid="synthetic-note">
          Synthetic fixture: scripted to follow the protocol, not recorded from the simulator. Seed {run.request.seed.toString()},
          profile {run.request.profile}, {run.request.mutations.length > 0 ? `mutation ${run.request.mutations.join(", ")}` : "no mutation"}.
        </p>
      )}
      {explanation !== null && (
        <ViolationCard
          seq={explanation.seq}
          text={explanation.text}
          onCause={() => {
            recorder.stepToCause();
          }}
          onReplay={() => {
            recorder.replay();
          }}
          onCopy={() => void onShareLink()}
          copied={copied}
        />
      )}
      <section className="panel space-y-2 p-3" aria-label="Timeline">
        <Timeline
          model={run.model}
          index={run.index}
          controller={run.controller}
          focus={recorder.focus}
          chain={recorder.chain}
          zoom={recorder.zoom}
          theme={svc.theme.theme}
          lanes={lanes}
          label={label}
          describedBy={TABLE_ID}
          height={narrow ? 260 : 320}
          onPick={(s) => {
            run.controller.seek(s);
            recorder.setFocus(s);
          }}
        />
        <Scrubber run={run} seq={cursor.seq} selectedTxn={cursor.selectedTxn} theme={svc.theme.theme} />
        <Transport run={run} cursor={cursor} zoom={recorder.zoom} zoomValue={zoom} />
        <Legend />
      </section>
      <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Inspector session={recorder} run={run} seq={inspected} selectedTxn={cursor.selectedTxn} chainOn={chainOn} />
        <section aria-labelledby="events-title" className="space-y-1">
          <h2 id="events-title" className="text-sm font-semibold">Events</h2>
          <EventTable id={TABLE_ID} session={recorder} run={run} seq={cursor.seq} selectedTxn={cursor.selectedTxn} />
        </section>
      </div>
    </>
  );
}
