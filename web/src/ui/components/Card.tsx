import type { HTMLAttributes, ReactNode } from "react";

type CardElement = "section" | "article" | "div" | "li" | "aside";

export interface CardProps extends HTMLAttributes<HTMLElement> {
  readonly as?: CardElement;
  /** Inner padding on the spacing grid: none, 12 px, 16 px, or 24 px. */
  readonly pad?: "none" | "sm" | "md" | "lg";
  /** 1 sits on the page; 2 is a card inside a card. */
  readonly elevation?: 1 | 2;
  /** A coloured left edge for a card that reports a violation or a warning. */
  readonly edge?: "violation" | "warning";
  readonly children?: ReactNode;
}

const pads = { none: "", sm: "p-3", md: "p-4", lg: "p-6" } as const;

/** A surface that groups related content. className is for layout only. */
export function Card({ as: Tag = "section", pad = "md", elevation = 1, edge, className, children, ...rest }: CardProps) {
  const cls = ["ui-card", elevation === 2 ? "ui-card-2" : "", edge === undefined ? "" : `ui-card-${edge}`, pads[pad], className ?? ""]
    .filter((c) => c !== "")
    .join(" ");
  return (
    <Tag className={cls} {...rest}>
      {children}
    </Tag>
  );
}
