import { useId, type InputHTMLAttributes, type ReactNode, type Ref, type SelectHTMLAttributes } from "react";
import { Icon } from "./Icon.tsx";

interface Labelled {
  /** The visible label. Omit only when an outer <label> already names the control. */
  readonly label?: ReactNode;
  /** stacked puts the label above the control (forms); inline puts it to the left (toolbars). */
  readonly layout?: "stacked" | "inline";
}

function Labelled({ id, label, layout = "stacked", className, children }: Labelled & { readonly id: string; readonly className?: string; readonly children: ReactNode }) {
  if (label === undefined) return <>{children}</>;
  if (layout === "inline") {
    return (
      <span className={`inline-flex items-center gap-2 ${className ?? ""}`}>
        <label htmlFor={id} className="shrink-0 whitespace-nowrap text-muted">{label}</label>
        {children}
      </span>
    );
  }
  return (
    <div className={`min-w-0 ${className ?? ""}`}>
      <label htmlFor={id} className="ui-label">{label}</label>
      {children}
    </div>
  );
}

export interface SelectProps extends Omit<SelectHTMLAttributes<HTMLSelectElement>, "className">, Labelled {
  /** Layout classes for the wrapper (width, margins). */
  readonly className?: string;
  readonly ref?: Ref<HTMLSelectElement>;
}

/** A native select with the field style and a chevron. Options are its children. */
export function Select({ label, layout, className, id, children, ref, ...rest }: SelectProps) {
  const auto = useId();
  const sid = id ?? auto;
  return (
    <Labelled id={sid} label={label} layout={layout} className={label === undefined ? undefined : className}>
      <span className={`ui-select-wrap ${label === undefined ? (className ?? "") : "w-full"}`}>
        <select ref={ref} id={sid} className="ui-field ui-select w-full" {...rest}>
          {children}
        </select>
        <Icon name="chevron-down" className="ui-select-chevron" />
      </span>
    </Labelled>
  );
}

export interface TextInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "className" | "type">, Labelled {
  readonly className?: string;
  /** Numbers, ids, and links use the mono face. */
  readonly mono?: boolean;
  readonly ref?: Ref<HTMLInputElement>;
}

/** A single-line text field with the field style. */
export function TextInput({ label, layout, className, id, mono = false, ref, ...rest }: TextInputProps) {
  const auto = useId();
  const iid = id ?? auto;
  const input = <input ref={ref} id={iid} type="text" className={`ui-field ${mono ? "num" : ""} ${label === undefined ? (className ?? "") : "w-full"}`} {...rest} />;
  return (
    <Labelled id={iid} label={label} layout={layout} className={label === undefined ? undefined : className}>
      {input}
    </Labelled>
  );
}

export interface CheckboxProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "className" | "type"> {
  readonly label: ReactNode;
}

/** A checkbox with its label to the right. */
export function Checkbox({ label, ...rest }: CheckboxProps) {
  return (
    <label className="inline-flex cursor-pointer items-center gap-2">
      <input type="checkbox" className="ui-checkbox" {...rest} />
      {label}
    </label>
  );
}
