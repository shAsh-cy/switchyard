import type { RecorderSession } from "../session/recorderSession.ts";
import { sameRequest, type ReplayRequest } from "../sim/engine.ts";
import type { AppNavigator } from "./navigator.ts";
import { recorderRoute, requestOf } from "./runs.ts";
import { formatUrlState } from "./urlState.ts";

export interface RouteSyncOptions {
  /** The run a route that names none opens on when no run is shown yet: the first bundled story. */
  readonly fallback: ReplayRequest | null;
  /**
   * Whether the reader asks for reduced motion: on a first visit a run then opens at its end as the checker saw it
   * (its first violation, else its last event) instead of playing.
   */
  readonly reduced: () => boolean;
  /** A later visit: a run the route opens waits, paused on the first step of its story, instead of playing. */
  readonly laterVisit?: boolean;
}

/**
 * Keeps the recorder's run and the address bar in step. When the route
 * names a run other than the one shown or on its way (a link, a view that
 * navigates to a run, the browser's back and forward), it loads that run.
 * While playback is paused it writes the run, the playhead, and the payment
 * into the address bar, replacing the entry, so a reload reproduces the
 * frame. A route that names no run keeps the run shown.
 */
export class RouteSync {
  private readonly nav: AppNavigator;
  private readonly recorder: RecorderSession;
  private readonly opts: RouteSyncOptions;
  private stops: (() => void)[] = [];

  constructor(nav: AppNavigator, recorder: RecorderSession, opts: RouteSyncOptions) {
    this.nav = nav;
    this.recorder = recorder;
    this.opts = opts;
  }

  /** Loads the run the route names, or the fallback, and follows the route and the cursor from then on. */
  start(): Promise<void> {
    this.stop();
    const route = this.nav.route.get();
    const first = this.open(requestOf(route) ?? this.opts.fallback, route.at, route.txn);
    this.stops = [this.nav.route.subscribe(this.onRoute), this.recorder.cursor.subscribe(this.mirror), this.recorder.status.subscribe(this.mirror)];
    return first;
  }

  stop(): void {
    for (const s of this.stops) s();
    this.stops = [];
  }

  private readonly onRoute = (): void => {
    const route = this.nav.route.get();
    if (route.view !== "recorder") return;
    const want = requestOf(route);
    const have = this.recorder.request;
    if (want !== null && (have === null || !sameRequest(want, have))) void this.open(want, route.at, route.txn);
    // A view that hands the recorder a run it showed (a hunt's find) names it without the frame: write the frame in,
    // once the navigation that brought the route has written its own entry.
    else queueMicrotask(this.mirror);
  };

  private open(req: ReplayRequest | null, at: number | null, txn: bigint | null): Promise<void> {
    if (req === null) return Promise.resolve();
    if (this.opts.laterVisit === true) return this.recorder.load(req, { at, txn, atStoryStart: true });
    const reduced = this.opts.reduced();
    return this.recorder.load(req, { at, txn, autoplay: !reduced, atEnd: reduced && at === null });
  }

  /** Writes the paused frame into the address bar, unless the route names another run, which is on its way. */
  private readonly mirror = (): void => {
    const run = this.recorder.run;
    const c = this.recorder.cursor.get();
    const route = this.nav.route.get();
    if (run === null || c.playing || route.view !== "recorder") return;
    const named = requestOf(route);
    if (named !== null && !sameRequest(named, run.request)) return;
    const next = recorderRoute(run.request, c.seq, c.selectedTxn);
    // The address bar already shows this frame: writing it again would only call this again.
    if (formatUrlState({ ...route, ...next }) === formatUrlState(route)) return;
    this.nav.go(next, "replace");
  };
}
