import type { ButtonHTMLAttributes, Ref } from "react";
import { Icon, type IconName } from "./Icon.tsx";
import { Kbd } from "./Kbd.tsx";
import { Tooltip } from "./Tooltip.tsx";

export type ButtonVariant = "primary" | "secondary" | "ghost";
export type ButtonSize = "sm" | "md";

type NativeProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type">;

export interface ButtonProps extends NativeProps {
  readonly variant?: ButtonVariant;
  readonly size?: ButtonSize;
  /** An icon before the label. */
  readonly icon?: IconName;
  /** "submit" inside a form; "button" otherwise. */
  readonly type?: "button" | "submit";
  readonly ref?: Ref<HTMLButtonElement>;
}

function classes(variant: ButtonVariant, size: ButtonSize, extra: string | undefined, base = "ui-btn"): string {
  return [base, `ui-btn-${variant}`, size === "sm" ? "ui-btn-sm" : "", extra ?? ""].filter((c) => c !== "").join(" ");
}

/**
 * The one button. primary is the single main action of a section, secondary
 * the default, ghost for low-emphasis actions in dense bars. className is
 * for layout only (margins, alignment, width).
 */
export function Button({ variant = "secondary", size = "md", icon, type = "button", className, children, ref, ...rest }: ButtonProps) {
  return (
    <button ref={ref} type={type} className={classes(variant, size, className)} {...rest}>
      {icon !== undefined && <Icon name={icon} />}
      {children}
    </button>
  );
}

export interface IconButtonProps extends Omit<NativeProps, "children" | "aria-label"> {
  readonly icon: IconName;
  /** The accessible name, also shown as the tooltip. */
  readonly label: string;
  /** Keyboard shortcut shown in the tooltip and exposed as aria-keyshortcuts. */
  readonly shortcut?: { readonly keys: string; readonly aria: string };
  readonly variant?: ButtonVariant;
  readonly size?: ButtonSize;
  readonly tooltip?: boolean;
  readonly ref?: Ref<HTMLButtonElement>;
}

/** A square button with an icon. The label is its accessible name and its tooltip. */
export function IconButton({ icon, label, shortcut, variant = "ghost", size = "md", tooltip = true, className, ref, ...rest }: IconButtonProps) {
  const button = (
    <button
      ref={ref}
      type="button"
      className={classes(variant, size, className, "ui-btn ui-icon-btn")}
      aria-label={label}
      aria-keyshortcuts={shortcut?.aria}
      {...rest}
    >
      <Icon name={icon} />
    </button>
  );
  if (!tooltip) return button;
  return (
    <Tooltip
      describe={false}
      content={
        <>
          {label}
          {shortcut !== undefined && <Kbd>{shortcut.keys}</Kbd>}
        </>
      }
    >
      {button}
    </Tooltip>
  );
}

export interface TextButtonProps extends Omit<NativeProps, "className"> {
  readonly ref?: Ref<HTMLButtonElement>;
  /**
   * inline reads as the surrounding text (jumping to an event from a list); link reads as a link, for a secondary action
   * inside a sentence; row makes a whole row of a list one target, laid out as a row.
   */
  readonly variant?: "inline" | "link" | "row";
}

/** A button that reads as text: inline in a list or table, or as a link in a sentence. */
export function TextButton({ children, ref, variant = "inline", ...rest }: TextButtonProps) {
  return (
    <button ref={ref} type="button" className="ui-text-btn" data-variant={variant === "inline" ? undefined : variant} {...rest}>
      {children}
    </button>
  );
}
