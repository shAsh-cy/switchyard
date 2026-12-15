import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { zoomStep } from "../engine/timeline/viewport.ts";
import { formatUrlState, type View } from "../engine/url/urlState.ts";
import { REPO } from "./how/links.ts";
import { HUNT_UNAVAILABLE, useStore } from "./hooks.ts";
import { SEED_INPUT_ID } from "./recorder/RunControls.tsx";
import { RecorderView } from "./recorder/RecorderView.tsx";
import { useServices } from "./services.ts";
import { SHORTCUTS, shortcutFor } from "./shortcuts.ts";
import { BottomSheet, Chip, Icon, IconButton, Kbd, Lamp, Loading, Nameplate, type IconName } from "./components/index.ts";

// Every view but the recorder loads on first use, so its code stays out of the initial bundle.
const HuntPage = lazy(() => import("./hunt/HuntPage.tsx").then((m) => ({ default: m.HuntPage })));
const BugGalleryPage = lazy(() => import("./bugs/BugGalleryPage.tsx").then((m) => ({ default: m.BugGalleryPage })));
const SandboxPage = lazy(() => import("./sandbox/SandboxPage.tsx").then((m) => ({ default: m.SandboxPage })));
const HowPage = lazy(() => import("./how/HowPage.tsx").then((m) => ({ default: m.HowPage })));

/** Short labels below 1024 px; below 768 px the links become a bottom tab bar that fits one line from 360 px. */
const NAV: readonly { view: View; label: string; short: string; icon: IconName }[] = [
  { view: "recorder", label: "Recorder", short: "Recorder", icon: "recorder" },
  { view: "hunt", label: "Hunt", short: "Hunt", icon: "hunt" },
  { view: "bugs", label: "Bug gallery", short: "Bugs", icon: "bugs" },
  { view: "sandbox", label: "Sandbox", short: "Sandbox", icon: "sandbox" },
  { view: "how", label: "How it works", short: "Guide", icon: "how" },
];

export function App() {
  const svc = useServices();
  const wasmFailed = useStore(svc.engine.status).state === "wasm-failed";
  const route = useStore(svc.nav.route);
  const theme = useStore(svc.theme.theme);
  const announcement = useStore(svc.announcer);
  const [help, setHelp] = useState(false);
  const mainRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const action = shortcutFor(e);
      if (action === null) return;
      if (action === "help") {
        e.preventDefault();
        setHelp(true);
        return;
      }
      if (svc.nav.route.get().view !== "recorder") return;
      const run = svc.recorder.run;
      const c = run?.controller;
      e.preventDefault();
      switch (action) {
        case "toggle":
          c?.toggle();
          break;
        case "step-back":
          c?.step(-1);
          break;
        case "step-forward":
          c?.step(1);
          break;
        case "payment-back":
          c?.stepPayment(-1);
          break;
        case "payment-forward":
          c?.stepPayment(1);
          break;
        case "focus-seed":
          document.getElementById(SEED_INPUT_ID)?.focus();
          break;
        case "zoom-in":
          svc.recorder.zoom.update((z) => zoomStep(z, 1));
          break;
        case "zoom-out":
          svc.recorder.zoom.update((z) => zoomStep(z, -1));
          break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
    };
  }, [svc]);

  // Every change of view moves focus to the new view's content, whoever made it: the navigation, a link or button
  // inside a view (nav.go), or the browser's back and forward buttons. Otherwise focus stays on a control the old
  // view took away, and a keyboard or screen reader user starts again from the top of the page.
  useEffect(() => {
    let view = svc.nav.route.get().view;
    return svc.nav.route.subscribe(() => {
      const next = svc.nav.route.get().view;
      if (next === view) return;
      view = next;
      mainRef.current?.focus();
    });
  }, [svc.nav]);

  const go = (view: View) => (e: React.MouseEvent) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey) return;
    e.preventDefault();
    svc.nav.go({ view });
  };

  return (
    <div className="ui-has-bottom-nav flex min-h-screen flex-col">
      <a href="#main" className="sr-only-focusable ui-btn ui-btn-secondary absolute top-2 left-2 z-50">Skip to content</a>
      <header className="ui-masthead">
        <div className="mx-auto flex h-12 max-w-[1440px] items-center gap-4 px-4">
          <p className="flex min-w-0 items-center gap-2">
            <Logo />
            <Nameplate size="md" className="ui-brand">Switchyard</Nameplate>
            <span className="hidden truncate text-xs text-muted xl:inline">flight recorder for a payment switch</span>
          </p>
          <nav aria-label="Views" className="ui-bottom-nav md:flex-1">
            <ul className="ui-nav-list">
              {NAV.map((n) => {
                // Without WebAssembly hunting is unavailable: the tab says so instead of opening a page that cannot search.
                const off = n.view === "hunt" && wasmFailed && route.view !== "hunt";
                return (
                  <li key={n.view}>
                    <a
                      className="ui-navlink"
                      href={formatUrlState({ ...route, view: n.view }) || "?"}
                      aria-current={route.view === n.view ? "page" : undefined}
                      aria-disabled={off ? "true" : undefined}
                      title={off ? HUNT_UNAVAILABLE : undefined}
                      data-testid={`nav-${n.view}`}
                      onClick={off ? (e) => { e.preventDefault(); } : go(n.view)}
                    >
                      <Icon name={n.icon} />
                      <span className="lg:hidden">{n.short}</span>
                      <span className="hidden lg:inline">{n.label}</span>
                      {off && <span className="sr-only">, unavailable: {HUNT_UNAVAILABLE}</span>}
                    </a>
                  </li>
                );
              })}
            </ul>
          </nav>
          <div className="ml-auto flex items-center gap-1">
            <EngineIndicator />
            <IconButton
              icon="help"
              label="Keyboard shortcuts"
              shortcut={{ keys: "?", aria: "?" }}
              onClick={() => {
                setHelp(true);
              }}
            />
            <IconButton
              icon="theme"
              label={`Switch to ${theme === "dark" ? "light" : "dark"} theme`}
              onClick={() => {
                svc.theme.toggle();
              }}
            />
          </div>
        </div>
      </header>
      <EngineBanner />
      {/* main is at least a screen tall, so the footer starts below the first
          screen and the view filling in cannot push it out of sight (a
          layout shift of 0.11 on a phone). */}
      <main id="main" ref={mainRef} tabIndex={-1} className="mx-auto min-h-[100svh] w-full max-w-[1440px] flex-1 px-3 py-4 outline-none sm:px-4">
        {route.view === "recorder" && <RecorderView />}
        {route.view !== "recorder" && (
          <Suspense fallback={<Loading name={NAV.find((n) => n.view === route.view)?.label ?? route.view} />}>
            {route.view === "hunt" && <HuntPage preset={route.mutations[0] ?? null} />}
            {route.view === "bugs" && <BugGalleryPage />}
            {route.view === "sandbox" && <SandboxPage />}
            {route.view === "how" && <HowPage />}
          </Suspense>
        )}
      </main>
      <footer className="ui-masthead ui-masthead-foot">
        <div className="mx-auto flex max-w-[1440px] flex-wrap gap-x-4 gap-y-1 px-4 py-3 text-xs text-muted">
          <p data-testid="footer">All money is fake. Not NPCI-compliant and not affiliated with NPCI.</p>
          <p className="ml-auto"><a href={REPO}>Source and docs</a></p>
        </div>
      </footer>
      <div role="status" aria-live="polite" className="sr-only" data-testid="live-region">{announcement}</div>
      <BottomSheet
        open={help}
        onClose={() => {
          setHelp(false);
        }}
        title="Keyboard shortcuts"
      >
        <table className="w-full">
          <tbody>
            {SHORTCUTS.map((s) => (
              <tr key={s.keys} className="border-b border-border last:border-0">
                <th scope="row" className="py-2 pr-4 text-left font-normal whitespace-nowrap"><Kbd>{s.keys}</Kbd></th>
                <td className="py-2 text-muted">{s.does}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </BottomSheet>
    </div>
  );
}

/** The mark: three tracks, the points that cross them lit, and a signal at clear. */
function Logo() {
  return (
    <svg width="24" height="24" viewBox="0 0 32 32" aria-hidden="true" className="shrink-0">
      <rect width="32" height="32" rx="4" fill="var(--yard-plate)" stroke="var(--yard-track-off)" />
      <path d="M5 10h22M5 16h22M5 22h22" stroke="var(--yard-track-off)" strokeWidth="2" />
      <path d="M8 10l8 6 8 6" stroke="var(--yard-track-on)" strokeWidth="2.5" fill="none" />
      <circle cx="24" cy="22" r="3" fill="var(--yard-clear)" />
    </svg>
  );
}

/**
 * The simulator's routine status (loading, ready) as a small mark in the
 * header; the full sentence is its accessible text and its title. Failures
 * get the banner under the header instead (EngineBanner).
 */
function EngineIndicator() {
  const { engine } = useServices();
  const s = useStore(engine.status);
  if (s.state !== "loading" && s.state !== "ready") return null;
  const ready = s.state === "ready";
  const label = ready ? "Simulator ready" : "Loading the simulator";
  const detail = ready ? s.detail : "The bundled recorded traces play while the WebAssembly simulator loads.";
  return (
    <p className="flex items-center gap-1.5 px-2 text-xs text-muted" data-testid="engine-status" data-state={s.state} title={detail}>
      <Lamp aspect={ready ? "clear" : "caution"}>
        <span className="hidden sm:inline">{label}</span>
        {/* A phone keeps a short word, so the state is not a bare lamp. */}
        <span className="sm:hidden">{ready ? "Ready" : "Loading"}</span>
      </Lamp>
      <span className="sr-only">. {detail}</span>
    </p>
  );
}

/** A banner under the header, only when the simulator is not available as normal. */
function EngineBanner() {
  const { engine } = useServices();
  const s = useStore(engine.status);
  if (s.state !== "wasm-failed" && s.state !== "fixture-only") return null;
  return (
    <div className="border-b border-border bg-surface-2" data-testid="engine-status" data-state={s.state} role="status">
      <p className="mx-auto flex max-w-[1440px] flex-wrap items-center gap-x-2 gap-y-1 px-4 py-1 text-xs">
        {s.state === "wasm-failed" ? (
          <>
            <Chip tone="violation" shape>WASM failed to load</Chip>
            <span className="text-muted">{s.error}. Showing the bundled recorded traces instead; replaying other seeds and hunting are unavailable.</span>
          </>
        ) : (
          <>
            <Chip tone="warning" shape>Fixture engine</Chip> <span className="text-muted">{s.detail}</span>
          </>
        )}
      </p>
    </div>
  );
}
