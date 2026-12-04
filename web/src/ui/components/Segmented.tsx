import { Button, type ButtonSize } from "./Button.tsx";
import type { IconName } from "./Icon.tsx";

export interface SegmentedOption<T extends string> {
  readonly id: T;
  readonly label: string;
  readonly icon?: IconName;
}

export interface SegmentedProps<T extends string> {
  /** Accessible name of the group. */
  readonly label: string;
  readonly options: readonly SegmentedOption<T>[];
  readonly value: T;
  readonly onChange: (id: T) => void;
  readonly size?: ButtonSize;
  readonly disabled?: boolean;
  readonly "data-testid"?: string;
}

/**
 * Joined buttons of which exactly one is pressed: a choice between a few
 * modes that names both sides, so the current one is never ambiguous.
 */
export function Segmented<T extends string>({ label, options, value, onChange, size = "sm", disabled = false, "data-testid": testId }: SegmentedProps<T>) {
  return (
    <div role="group" aria-label={label} className="ui-segmented" data-testid={testId}>
      {options.map((o) => (
        <Button
          key={o.id}
          size={size}
          icon={o.icon}
          aria-pressed={o.id === value}
          disabled={disabled}
          onClick={() => {
            if (o.id !== value) onChange(o.id);
          }}
          data-testid={testId === undefined ? undefined : `${testId}-${o.id}`}
        >
          {o.label}
        </Button>
      ))}
    </div>
  );
}
