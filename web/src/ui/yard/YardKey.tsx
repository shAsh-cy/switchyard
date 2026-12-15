import { useState } from "react";
import { ELEMENT_TEXT, YARD_ELEMENTS, type YardElement } from "../../engine/model/yardLegend.ts";
import type { Store } from "../../engine/session/store.ts";
import { YardKeySamples } from "../../engine/yard/keySamples.ts";
import type { YardScene } from "../../engine/yard/scene.ts";
import { TextButton } from "../components/index.ts";
import { useStore } from "../hooks.ts";
import { useServices } from "../services.ts";
import type { Theme } from "../theme.ts";
import { canvasLayer, readYardPalette } from "./palette.ts";

export interface YardKeyProps {
  /** The yard on screen (YardStage.shown): each entry's sample is cut from it. */
  readonly scene: YardScene | null;
  readonly theme: Store<Theme>;
  /** Docked under the yard on a wider screen: the entries in columns. */
  readonly docked: boolean;
}

/** A sample's size in CSS pixels. */
const SAMPLE_W = 96;
const SAMPLE_H = 48;

/**
 * The key to the yard, opened from the recorder's yard: every element it
 * draws, each with a sample of it cut from the yard on screen by the yard's
 * own renderer, in the words of the How it works legend (ELEMENT_TEXT,
 * written once), and the way to that legend. Loaded on demand, so the
 * recorder's first load does not carry the words.
 */
export function YardKey({ scene, theme, docked }: YardKeyProps) {
  const { nav } = useServices();
  const [samples] = useState(() => new YardKeySamples(scene, canvasLayer));
  // A new theme draws the samples again, in its palette.
  useStore(theme);
  const draw = (e: YardElement) => (canvas: HTMLCanvasElement | null) => {
    if (canvas !== null) samples.draw(e, canvas, SAMPLE_W, SAMPLE_H, window.devicePixelRatio || 1, readYardPalette(canvas));
  };
  return (
    <div className="space-y-3">
      <dl className={`text-sm ${docked ? "grid grid-cols-1 gap-x-6 gap-y-3 lg:grid-cols-2" : "space-y-3"}`} data-testid="yard-key-list">
        {YARD_ELEMENTS.map((e) => (
          <div key={e} className="flex items-start gap-3" data-testid={`yard-key-${e}`}>
            {samples.sample(e) === undefined ? (
              <span className="flex shrink-0 items-center justify-center rounded-sm border border-border text-center text-xs text-muted" style={{ width: SAMPLE_W, height: SAMPLE_H }}>
                Not in this payment
              </span>
            ) : (
              <canvas ref={draw(e)} aria-hidden="true" className="shrink-0 rounded-sm" style={{ width: SAMPLE_W, height: SAMPLE_H }} data-testid={`yard-key-sample-${e}`} />
            )}
            <div className="min-w-0">
              <dt className="font-semibold">{ELEMENT_TEXT[e].name}</dt>
              <dd className="text-muted">{ELEMENT_TEXT[e].text}</dd>
            </div>
          </div>
        ))}
      </dl>
      <p className="text-sm">
        <TextButton
          variant="link"
          onClick={() => {
            nav.go({ view: "how" });
          }}
        >
          Point at each one on a yard in How it works
        </TextButton>
      </p>
    </div>
  );
}
