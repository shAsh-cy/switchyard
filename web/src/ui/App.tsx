import { useEffect, useRef } from "react";
import { MAX_PX_PER_EVENT, MIN_PX_PER_EVENT } from "../engine/timeline/renderer.ts";
import { formatUrlState, type View } from "../engine/url/urlState.ts";
import { BugGallery } from "./bugs/BugGallery.tsx";
import { HowItWorks, REPO } from "./how/HowItWorks.tsx";
import { HuntView } from "./hunt/HuntView.tsx";
import { useEngineStatus, useStore } from "./hooks.ts";
import { SEED_INPUT_ID } from "./recorder/RunControls.tsx";
import { RecorderView } from "./recorder/RecorderView.tsx";
import { SandboxView } from "./sandbox/SandboxView.tsx";
import { useServices } from "./services.ts";
import { SHORTCUTS, shortcutFor } from "./shortcuts.ts";
import { Status } from "./common/Status.tsx";

const NAV: readonly { view: View; label: string }[] = [
  { view: "recorder", label: "Recorder" },
  { view: "hunt", label: "Hunt" },
  { view: "bugs", label: "Bug gallery" },
  { view: "sandbox", label: "Sandbox" },
  { view: "how", label: "How it works" },
];

export function App() {
  const svc = useServices();
  const route = useStore(svc.nav.route);
  const theme = useStore(svc.theme.theme);
  const announcement = useStore(svc.announcer);
  const sheetRef = useRef<HTMLDialogElement>(null);
  const mainRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const action = shortcutFor(e);
      if (action === null) return;
      if (action === "help") {
        e.preventDefault();
        const d = sheetRef.current;
        if (d !== null && !d.open) d.showModal();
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
          svc.recorder.zoom.update((z) => Math.min(MAX_PX_PER_EVENT, Math.round(z * 1.5)));
          break;
        case "zoom-out":
          svc.recorder.zoom.update((z) => Math.max(MIN_PX_PER_EVENT, Math.round(z / 1.5)));
          break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
    };
  }, [svc]);

  const go = (view: View) => (e: React.MouseEvent) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey) return;
    e.preventDefault();
    svc.nav.go({ view });
    mainRef.current?.focus();
  };

  return (
    <div className="flex min-h-screen flex-col">
      <a href="#main" className="sr-only-focusable btn absolute left-2 top-2 z-50">Skip to content</a>
      <header className="border-b border-border bg-surface">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center gap-x-4 gap-y-2 px-3 py-2">
          <p className="flex items-baseline gap-2">
            <span className="text-base font-bold tracking-tight">Switchyard</span>
            <span className="hidden text-xs text-dim sm:inline">flight recorder for a payment switch</span>
          </p>
          <nav aria-label="Views" className="order-3 w-full overflow-x-auto sm:order-none sm:w-auto">
            <ul className="flex gap-1">
              {NAV.map((n) => (
                <li key={n.view}>
                  <a
                    className="navlink"
                    href={formatUrlState({ ...route, view: n.view }) || "?"}
                    aria-current={route.view === n.view ? "page" : undefined}
                    onClick={go(n.view)}
                  >
                    {n.label}
                  </a>
                </li>
              ))}
            </ul>
          </nav>
          <div className="ml-auto flex items-center gap-2">
            <button
              type="button"
              className="btn"
              onClick={() => {
                sheetRef.current?.showModal();
              }}
              aria-label="Keyboard shortcuts"
            >
              <span className="kbd">?</span>
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                svc.theme.toggle();
              }}
              aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} theme`}
            >
              {theme === "dark" ? "Light" : "Dark"}
            </button>
          </div>
        </div>
      </header>
      <EngineBanner />
      <main id="main" ref={mainRef} tabIndex={-1} className="mx-auto w-full max-w-[1440px] flex-1 px-3 py-3 outline-none">
        {route.view === "recorder" && <RecorderView />}
        {route.view === "hunt" && <HuntView preset={route.mutations[0] ?? null} />}
        {route.view === "bugs" && <BugGallery />}
        {route.view === "sandbox" && <SandboxView />}
        {route.view === "how" && <HowItWorks />}
      </main>
      <footer className="border-t border-border bg-surface">
        <div className="mx-auto flex max-w-[1440px] flex-wrap gap-x-4 gap-y-1 px-3 py-3 text-xs text-dim">
          <p data-testid="footer">All money is fake. Not NPCI-compliant and not affiliated with NPCI.</p>
          <p className="ml-auto"><a href={REPO}>Source and docs</a></p>
        </div>
      </footer>
      <div aria-live="assertive" role="status" className="sr-only" data-testid="live-region">{announcement}</div>
      <dialog
        ref={sheetRef}
        aria-labelledby="shortcuts-title"
        className="panel m-auto max-w-md p-0 text-text"
      >
        <div className="p-4">
          <h2 id="shortcuts-title" className="text-base font-semibold">Keyboard shortcuts</h2>
          <table className="mt-2 w-full text-sm">
            <tbody>
              {SHORTCUTS.map((s) => (
                <tr key={s.keys}>
                  <th scope="row" className="py-1 pr-4 text-left font-normal"><span className="kbd">{s.keys}</span></th>
                  <td className="py-1 text-dim">{s.does}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <form method="dialog" className="mt-3 text-right">
            <button type="submit" className="btn">Close</button>
          </form>
        </div>
      </dialog>
    </div>
  );
}

function EngineBanner() {
  const { engine } = useServices();
  const s = useEngineStatus(engine);
  return (
    <div className="border-b border-border bg-surface-2" data-testid="engine-status" data-state={s.state}>
      <p className="mx-auto max-w-[1440px] px-3 py-1.5 text-xs">
        {s.state === "wasm-failed" ? (
          <>
            <Status tone="bad">WASM failed to load</Status>{" "}
            <span className="text-dim">{s.error}. Showing the bundled recorded traces instead; replaying other seeds and hunting are unavailable.</span>
          </>
        ) : s.state === "fixture-only" ? (
          <>
            <Status tone="warn">Fixture engine</Status> <span className="text-dim">{s.detail}</span>
          </>
        ) : s.state === "loading" ? (
          <>
            <Status tone="neutral">Loading the simulator</Status>{" "}
            <span className="text-dim">The bundled recorded traces play while the WebAssembly simulator loads.</span>
          </>
        ) : (
          <>
            <Status tone="ok">Simulator ready</Status> <span className="text-dim">{s.detail}</span>
          </>
        )}
      </p>
    </div>
  );
}
