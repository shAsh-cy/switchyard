import type { ReactNode } from "react";
import { Shape, type Tone } from "./Status.tsx";

export type ChipTone = Tone | "accent";

export interface ChipProps {
  readonly tone?: ChipTone;
  /** Show the tone's shape before the text, so the chip does not rely on colour alone. */
  readonly shape?: boolean;
  readonly children: ReactNode;
  readonly title?: string;
}

/** A compact label with a tone: a status, a count, or a tag. */
export function Chip({ tone = "muted", shape = false, children, title }: ChipProps) {
  return (
    <span className={`ui-chip ui-tone-${tone}`} title={title} data-tone={tone}>
      {shape && tone !== "accent" && <Shape tone={tone} size={8} />}
      {children}
    </span>
  );
}
