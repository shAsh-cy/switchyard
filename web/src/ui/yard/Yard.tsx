import { useEffect, useRef } from "react";
import type { Store } from "../../engine/session/store.ts";
import { CanvasYardRenderer } from "../../engine/yard/renderer.ts";
import type { YardStage } from "../../engine/yard/stage.ts";
import { useStore } from "../hooks.ts";
import type { Theme } from "../theme.ts";
import { canvasLayer, readYardPalette } from "./palette.ts";

export interface YardProps {
  readonly stage: YardStage;
  readonly theme: Store<Theme>;
}

const DESCRIPTION_ID = "yard-description";
const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

/**
 * The yard: the selected payment as traffic on a railway panel. The stage
 * draws and moves the canvas from the playback controller's frame loop;
 * this view hosts the canvas, hands the stage its width, the theme's
 * palette, whether motion is wanted, and clicks, and lists the text
 * alternative the stage writes for the frame on screen. A click on a car or
 * a station selects it in the recorder; the step list and the event table
 * select the same events from the keyboard.
 */
export function Yard({ stage, theme }: YardProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const view = useStore(stage.view);

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    const ctx = canvas?.getContext("2d") ?? null;
    if (wrap === null || canvas === null || ctx === null) return;
    stage.attach(new CanvasYardRenderer(ctx, canvasLayer()));
    const measure = () => {
      stage.resize(wrap.clientWidth, window.devicePixelRatio || 1);
    };
    const paint = () => {
      stage.setPalette(readYardPalette());
    };
    const reduced = window.matchMedia(REDUCED_MOTION);
    const motion = () => {
      stage.setMotion(!reduced.matches);
    };
    const click = (e: MouseEvent) => {
      const r = canvas.getBoundingClientRect();
      stage.select(e.clientX - r.left, e.clientY - r.top);
    };
    motion();
    measure();
    paint();
    const ro = new ResizeObserver(measure);
    ro.observe(wrap);
    const stop = theme.subscribe(paint);
    reduced.addEventListener("change", motion);
    canvas.addEventListener("click", click);
    return () => {
      ro.disconnect();
      stop();
      reduced.removeEventListener("change", motion);
      canvas.removeEventListener("click", click);
      stage.detach();
    };
  }, [stage, theme]);

  const name = view.txn === null ? "No payment selected" : `Yard of payment ${view.txn.toString()}`;
  return (
    <figure className="m-0" data-testid="yard">
      {/* Assistive technology meets an image, described by the list under it; the canvas takes clicks only. */}
      <div ref={wrapRef} role="img" aria-label={name} aria-describedby={DESCRIPTION_ID} className="w-full overflow-hidden rounded-sm">
        <canvas ref={canvasRef} aria-hidden="true" className="block" />
      </div>
      {view.txn === null && <p className="text-sm text-muted">Select a payment to see it in the yard.</p>}
      <ul id={DESCRIPTION_ID} className="sr-only" data-testid="yard-description">
        {view.description.map((line, i) => (
          <li key={i}>{line}</li>
        ))}
      </ul>
    </figure>
  );
}
