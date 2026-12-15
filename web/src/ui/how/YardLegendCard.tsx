import { useEffect, useRef } from "react";
import { ELEMENT_TEXT, YARD_ELEMENTS, type YardElement } from "../../engine/model/yardLegend.ts";
import type { YardLegend } from "../../engine/model/yardLegendStage.ts";
import { useReducedMotion, useStore } from "../hooks.ts";
import { useServices } from "../services.ts";
import { attachYardCanvas } from "../yard/palette.ts";
import { Board, Card, Hotspot, Nameplate, Select, Status, TextButton } from "../components/index.ts";

const textId = (e: YardElement) => `legend-text-${e}`;

/**
 * The yard as its own legend: a moment of a bundled story drawn by the
 * recorder's yard renderer, with a control over every element. Pointing at,
 * focusing, or tapping one explains it beside the drawing; the glossary
 * under it lists every element and shows the first moment that has it.
 * The page's HowSession loads the legend's stories.
 */
export function YardLegendCard({ legend }: { readonly legend: YardLegend }) {
  const svc = useServices();
  const view = useStore(legend.view);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const detailRef = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();
  // A part chosen by a tap or from the glossary: its words may be under the yard, off a phone's screen.
  const bringDetail = () => {
    detailRef.current?.scrollIntoView({ block: "nearest", behavior: reduced ? "auto" : "smooth" });
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (canvas === null || wrap === null) return;
    return attachYardCanvas(canvas, wrap, legend, svc.theme.theme) ?? undefined;
  }, [legend, svc.theme]);

  const ready = view.kind === "ready" ? view : null;
  const selected = ready?.selected ?? null;
  return (
    <Card aria-labelledby="legend-title" className="space-y-3" data-testid="yard-legend">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Nameplate as="h2" id="legend-title">The yard, part by part</Nameplate>
        {ready !== null && (
          <Select
            id="legend-moment"
            label="Story drawn"
            layout="inline"
            value={String(ready.moment)}
            onChange={(e) => {
              legend.choose(Number(e.target.value));
            }}
          >
            {ready.moments.map((m, i) => <option key={m.title} value={String(i)}>{m.title}</option>)}
          </Select>
        )}
      </div>
      <p className="max-w-prose text-sm text-muted">
        The recorder plays a payment as traffic on this panel. Point at, focus, or tap any part of it to see what it is in
        the protocol&apos;s terms; the list under it names every part.
      </p>
      {view.kind === "loading" && <p className="text-sm text-muted">Reading the bundled stories</p>}
      {view.kind === "error" && <p className="text-sm"><Status tone="violation">The yard could not be drawn</Status> <span className="text-muted">{view.message}</span></p>}
      <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-[minmax(0,1fr)_18rem]">
        <div ref={wrapRef} className="relative w-full overflow-hidden rounded-sm" data-testid="legend-yard">
          <canvas ref={canvasRef} aria-hidden="true" className="block" />
          {ready?.spots.map((s) => (
            <Hotspot
              key={s.key}
              box={s.box}
              label={s.title}
              describedBy={textId(s.element)}
              selected={selected?.key === s.key}
              layer={s.layer}
              onShow={() => {
                legend.select(s.key);
              }}
              onChoose={bringDetail}
              data-testid={`spot-${s.key}`}
            />
          ))}
        </div>
        {/* Clear of the phone's tab bar when scrolled into view. */}
        <div ref={detailRef} className="scroll-mt-4 scroll-mb-20">
        <Board as="div" className="p-3 text-sm" data-testid="legend-detail">
          {selected === null ? (
            <p className="text-muted">Nothing chosen yet. Every lamp, track, car, and board of the panel above has a meaning.</p>
          ) : (
            <>
              <p className="ui-label">{ELEMENT_TEXT[selected.element].name}</p>
              <p className="font-semibold" data-testid="legend-detail-title">{selected.title}</p>
              {selected.detail !== "" && <p className="mt-1">{selected.detail}</p>}
              <p className="mt-2 text-muted">{ELEMENT_TEXT[selected.element].text}</p>
            </>
          )}
        </Board>
        </div>
      </div>
      <dl className="grid grid-cols-1 gap-x-6 gap-y-2 text-sm sm:grid-cols-2 xl:grid-cols-3" data-testid="legend-glossary">
        {YARD_ELEMENTS.map((e) => {
          const drawnIn = ready?.shown.get(e) ?? [];
          const shown = drawnIn.length > 0;
          // A part only some moments draw names them, so a reader knows which story shows it.
          const some = ready !== null && shown && drawnIn.length < ready.moments.length;
          return (
            <div key={e} className="min-w-0">
              <dt className="font-semibold">
                {shown ? (
                  <TextButton variant="link" onClick={() => { legend.find(e); bringDetail(); }} data-testid={`legend-find-${e}`}>{ELEMENT_TEXT[e].name}</TextButton>
                ) : (
                  <>
                    {ELEMENT_TEXT[e].name} <span className="text-xs font-normal text-muted">(not in these stories)</span>
                  </>
                )}
              </dt>
              <dd id={textId(e)} className="text-muted">{ELEMENT_TEXT[e].text}</dd>
              {some && (
                <dd className="text-xs text-muted" data-testid={`legend-drawn-${e}`}>
                  Drawn in{" "}
                  {drawnIn.map((i, n) => (
                    <span key={i}>
                      {n > 0 && "; "}
                      <TextButton variant="link" onClick={() => { legend.find(e, i); bringDetail(); }}>{ready.moments[i]?.title}</TextButton>
                    </span>
                  ))}
                </dd>
              )}
            </div>
          );
        })}
      </dl>
    </Card>
  );
}
