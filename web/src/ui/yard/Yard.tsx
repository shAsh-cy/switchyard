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

/**
 * The yard: the selected payment as traffic on a railway panel. The stage
 * draws the canvas from the playback controller's frames; this view hosts
 * the canvas, hands it the theme's palette and its width, and lists the
 * text alternative the stage writes for the frame on screen.
 */
export function Yard({ stage, theme }: YardProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const view = useStore(stage.view);

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    const ctx = canvas?.getContext("2d") ?? null;
    if (wrap === null || ctx === null) return;
    stage.attach(new CanvasYardRenderer(ctx, canvasLayer()));
    const measure = () => {
      stage.resize(wrap.clientWidth, window.devicePixelRatio || 1);
    };
    const paint = () => {
      stage.setPalette(readYardPalette());
    };
    measure();
    paint();
    const ro = new ResizeObserver(measure);
    ro.observe(wrap);
    const stop = theme.subscribe(paint);
    return () => {
      ro.disconnect();
      stop();
      stage.detach();
    };
  }, [stage, theme]);

  const name = view.txn === null ? "No payment selected" : `Yard of payment ${view.txn.toString()}`;
  return (
    <figure className="m-0" data-testid="yard">
      <div ref={wrapRef} className="w-full overflow-hidden rounded-sm">
        <canvas
          ref={canvasRef}
          // Assistive technology meets an image, described by the list under it; the canvas takes no input.
          // eslint-disable-next-line jsx-a11y/no-interactive-element-to-noninteractive-role
          role="img"
          aria-label={name}
          aria-describedby={DESCRIPTION_ID}
          className="block"
        />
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
