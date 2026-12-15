import type { HTMLAttributes, ReactNode } from "react";
import type { Aspect as SignalAspect } from "../../engine/payment/types.ts";

type PlateElement = "h1" | "h2" | "h3" | "p" | "span";

export interface NameplateProps extends HTMLAttributes<HTMLElement> {
  readonly as?: PlateElement;
  /** sm for a row's name, md for a card heading, lg for a page title. */
  readonly size?: "sm" | "md" | "lg";
  readonly children: ReactNode;
}

/**
 * A name on a plate, as a station's name is on the yard's panel: page
 * titles, section headings, and the product's name. The words stay as
 * written in the document; the plate only sets them in capitals.
 */
export function Nameplate({ as: Tag = "span", size = "md", className, children, ...rest }: NameplateProps) {
  return (
    <Tag className={`ui-plate ui-plate-${size}${className === undefined ? "" : ` ${className}`}`} {...rest}>
      {children}
    </Tag>
  );
}

export interface BoardProps extends HTMLAttributes<HTMLElement> {
  readonly as?: "section" | "div" | "figure";
  readonly children: ReactNode;
}

/**
 * The yard's panel as a surface: a dark board, edged with unlit track,
 * that carries indicators, lamps, and flaps. className is for layout only.
 */
export function Board({ as: Tag = "section", className, children, ...rest }: BoardProps) {
  return (
    <Tag className={`ui-board${className === undefined ? "" : ` ${className}`}`} {...rest}>
      {children}
    </Tag>
  );
}

/**
 * A lamp's aspect: a signal's (the payment model's Aspect: clear completed,
 * caution in progress or uncertain, danger failed or a violation, reversed
 * money put back, dark nothing yet), or lit (white, as a lit track) for
 * something happening now.
 */
export type Aspect = SignalAspect | "lit";

export interface LampProps {
  readonly aspect: Aspect;
  /** The word the lamp stands for; a lamp is never the only sign. Omit it only where the word sits next to the lamp already. */
  readonly children?: ReactNode;
  readonly title?: string;
}

/** A colour-light signal: a lamp in its housing, then its word. */
export function Lamp({ aspect, children, title }: LampProps) {
  return (
    <span className="ui-lamp" data-aspect={aspect} title={title}>
      <span className="ui-lamp-glass" aria-hidden="true" />
      {children}
    </span>
  );
}

/**
 * A figure on a split-flap board: one flap per word, so a number reads as
 * one number, with no gap between its digits or around its decimal point.
 * The flaps draw their words from CSS and are hidden from assistive
 * technology, which reads the figure whole from a hidden copy.
 */
export function Flap({ value }: { readonly value: string }) {
  return (
    <span className="ui-flap">
      <span className="sr-only">{value}</span>
      {value.split(" ").map((word, i) =>
        word === "" ? null : <span key={i} className="ui-flap-cell" data-ch={word} aria-hidden="true" />,
      )}
    </span>
  );
}

export interface HotspotProps {
  /** Where it lies over the drawing, in CSS pixels from the drawing's top left. */
  readonly box: { readonly x: number; readonly y: number; readonly w: number; readonly h: number };
  /** The accessible name: what the reader points at. */
  readonly label: string;
  /** The id of the text that explains it. */
  readonly describedBy?: string;
  readonly selected: boolean;
  /** Higher lies over lower where two overlap. */
  readonly layer: number;
  /** Called when the spot is focused or tapped. */
  readonly onShow: () => void;
  /**
   * Called when a pointer moves onto the spot; absent, pointing does nothing. A view whose explanation covers part of
   * the screen leaves it out, so a page scrolling under a still pointer does not change what is explained.
   */
  readonly onPoint?: () => void;
  /** Called after onShow when the spot is chosen: tapped, clicked, or pressed with Enter or Space. */
  readonly onChoose?: () => void;
  readonly "data-testid"?: string;
}

/**
 * A control over one part of a canvas drawing: invisible until pointed at
 * or focused, then outlined, so a drawing can be explored by pointer, touch,
 * and keyboard alike.
 */
export function Hotspot({ box, label, describedBy, selected, layer, onShow, onPoint, onChoose, "data-testid": testId }: HotspotProps) {
  return (
    <button
      type="button"
      className="ui-hotspot"
      style={{ left: box.x, top: box.y, width: box.w, height: box.h, zIndex: layer + 1 }}
      aria-label={label}
      aria-describedby={describedBy}
      data-selected={selected ? "true" : undefined}
      data-point={onPoint === undefined ? undefined : "true"}
      onFocus={onShow}
      onPointerEnter={onPoint}
      onClick={() => {
        onShow();
        onChoose?.();
      }}
      data-testid={testId}
    />
  );
}

/**
 * A view's code on its way: the view's nameplate and a row of lamps that
 * light in turn, as signals clear ahead of a train. Under reduced motion
 * the lamps stay unlit and the word carries the state.
 */
export function Loading({ name }: { readonly name: string }) {
  return (
    <div className="ui-loading" role="status" data-testid="view-loading">
      <Nameplate size="md">{name}</Nameplate>
      <span className="ui-loading-lamps" aria-hidden="true">
        <span />
        <span />
        <span />
      </span>
      <span className="text-sm text-muted">Loading</span>
    </div>
  );
}
