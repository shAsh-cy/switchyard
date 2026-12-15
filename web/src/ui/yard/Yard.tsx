import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import type { Store } from "../../engine/session/store.ts";
import type { YardStage } from "../../engine/yard/stage.ts";
import { BottomSheet, Button, IconButton, TextButton } from "../components/index.ts";
import { useMediaQuery, useStore } from "../hooks.ts";
import type { Theme } from "../theme.ts";
import { attachYardCanvas } from "./palette.ts";

export interface YardProps {
  readonly stage: YardStage;
  readonly theme: Store<Theme>;
}

const DESCRIPTION_ID = "yard-description";
const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";
/** The key's words come on demand: the recorder's first load does not carry them. */
const YardKey = lazy(() => import("./YardKey.tsx").then((m) => ({ default: m.YardKey })));
/** From this width the key's control has room for its question; narrower, it says "Key". */
const KEY_QUESTION_W = 170;
const KEY_TITLE = "What am I looking at?";
const KEY_ID = "yard-key-panel";
/** From this width the key docks under the yard, beside nothing it covers; narrower, it is a sheet. */
const DOCKED = "(min-width: 640px)";

/** A control over a station or a car fills the box it is drawn in. */
const SPOT_FILL = { display: "block", width: "100%", height: "100%" } as const;
/**
 * On the yard the focus ring and the selection ring are drawn in the lit track's colour, not the page's focus colour,
 * which in the light theme is an orange next to the caution signal's amber.
 */
const YARD_FOCUS = { "--focus": "var(--yard-track-on)" } as CSSProperties;

/**
 * The yard: the selected payment as traffic on a railway panel. The stage
 * draws and moves the canvas from the playback controller's frame loop;
 * this view hosts the canvas, hands the stage its width, the theme's
 * palette, whether motion is wanted, and clicks, and lists the text
 * alternative the stage writes for the frame on screen. A click on a car or
 * a station selects it in the recorder; a control over each of them, in the
 * frame's place, does the same from the keyboard.
 */
export function Yard({ stage, theme }: YardProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const view = useStore(stage.view);
  const [keyOpen, setKeyOpen] = useState(false);
  const docked = useMediaQuery(DOCKED);
  const keyButton = useRef<HTMLButtonElement>(null);
  const keyPanel = useRef<HTMLElement>(null);
  const closeKey = () => {
    setKeyOpen(false);
    keyButton.current?.focus();
  };

  // The docked key takes the focus where it opens, without scrolling the yard away, and Escape inside it closes it,
  // as it closes the sheet, with the focus back on the key's control.
  useEffect(() => {
    const panel = keyPanel.current;
    if (!docked || !keyOpen || panel === null) return;
    panel.focus({ preventScroll: true });
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setKeyOpen(false);
      keyButton.current?.focus();
    };
    panel.addEventListener("keydown", escape);
    return () => {
      panel.removeEventListener("keydown", escape);
    };
  }, [docked, keyOpen]);

  // Sized and drawn before the browser paints: the run can be on screen in the page's first frame (main.tsx), and a
  // yard that took its height a frame later would push the steps under it down the screen.
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (wrap === null || canvas === null) return;
    const detach = attachYardCanvas(canvas, wrap, stage, theme);
    if (detach === null) return;
    const reduced = window.matchMedia(REDUCED_MOTION);
    const motion = () => {
      stage.setMotion(!reduced.matches);
    };
    const click = (e: MouseEvent) => {
      const r = canvas.getBoundingClientRect();
      stage.select(e.clientX - r.left, e.clientY - r.top);
    };
    motion();
    reduced.addEventListener("change", motion);
    canvas.addEventListener("click", click);
    return () => {
      reduced.removeEventListener("change", motion);
      canvas.removeEventListener("click", click);
      detach();
    };
  }, [stage, theme]);

  const name = view.txn === null ? "No payment selected" : `Yard of payment ${view.txn.toString()}`;
  return (
    <figure className="m-0" style={YARD_FOCUS} data-testid="yard">
      <div className="relative">
        {/* Assistive technology meets an image, described by the list under it; the canvas takes clicks only. */}
        <div ref={wrapRef} role="img" aria-label={name} aria-describedby={DESCRIPTION_ID} className="w-full overflow-hidden rounded-sm">
          <canvas ref={canvasRef} aria-hidden="true" className="block" />
        </div>
        {/* Each station and car of the frame as a control in its place, so the keyboard selects what a click does. */}
        {view.spots.length > 0 && (
          <div role="group" aria-label="Stations and cars of the yard" data-testid="yard-spots">
            {view.spots.map((s) => (
              <div key={s.key} className="absolute" style={{ left: s.box.x, top: s.box.y, width: s.box.w, height: s.box.h }}>
                <TextButton
                  aria-label={s.label}
                  style={SPOT_FILL}
                  onClick={() => {
                    stage.selectHit(s.hit);
                  }}
                  data-testid={`yard-${s.key}`}
                />
              </div>
            ))}
          </div>
        )}
        {/* The key to the yard, in the corner the yard keeps free for it. */}
        {view.key !== null && (
          <div className="absolute flex items-center justify-end" style={{ left: view.key.x, top: view.key.y, width: view.key.w, height: view.key.h }}>
            <Button
              ref={keyButton}
              size="sm"
              icon="help"
              aria-haspopup={docked ? undefined : "dialog"}
              aria-expanded={docked ? keyOpen : undefined}
              aria-controls={docked && keyOpen ? KEY_ID : undefined}
              onClick={() => {
                setKeyOpen(!(docked && keyOpen));
              }}
              data-testid="yard-key"
            >
              {view.key.w >= KEY_QUESTION_W ? KEY_TITLE : "Key"}
            </Button>
          </div>
        )}
      </div>
      {/* On a wider screen the key docks under the yard, so the yard it explains stays in sight; on a phone, a sheet. */}
      {docked ? (
        keyOpen && (
          <section
            id={KEY_ID}
            aria-label={KEY_TITLE}
            ref={keyPanel}
            tabIndex={-1}
            className="mt-3 rounded-sm border border-border p-3"
            data-testid="yard-key-docked"
          >
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-sm font-semibold">{KEY_TITLE}</h3>
              <IconButton icon="close" label="Close the key" size="sm" onClick={closeKey} />
            </div>
            <Suspense fallback={<p className="text-sm text-muted">Loading the key</p>}>
              <YardKey scene={stage.shown()} theme={theme} docked />
            </Suspense>
          </section>
        )
      ) : (
        <BottomSheet open={keyOpen} onClose={() => { setKeyOpen(false); }} title={KEY_TITLE}>
          {keyOpen && (
            <Suspense fallback={<p className="text-sm text-muted">Loading the key</p>}>
              <YardKey scene={stage.shown()} theme={theme} docked={false} />
            </Suspense>
          )}
        </BottomSheet>
      )}
      {view.txn === null && <p className="text-sm text-muted">Select a payment to see it in the yard.</p>}
      <ul id={DESCRIPTION_ID} className="sr-only" data-testid="yard-description">
        {view.lead !== "" && <li>{view.lead}</li>}
        {view.description.map((line, i) => (
          <li key={i}>{line}</li>
        ))}
      </ul>
    </figure>
  );
}
