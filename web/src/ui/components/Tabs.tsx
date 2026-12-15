import { useId, useRef, type KeyboardEvent, type ReactNode } from "react";

export interface TabItem<T extends string> {
  readonly id: T;
  readonly label: string;
}

export interface TabsProps<T extends string> {
  /** Accessible name of the tab list. */
  readonly label: string;
  readonly items: readonly TabItem<T>[];
  readonly value: T;
  readonly onChange: (id: T) => void;
  /** Renders the panel of the selected tab. */
  readonly children: (id: T) => ReactNode;
  /** Layout classes for the panel. */
  readonly panelClassName?: string;
}

/**
 * Tabs (WAI-ARIA tabs pattern, automatic activation): Left and Right move
 * between tabs and wrap, Home and End go to the first and last. Only the
 * selected tab is in the tab order; Tab moves on into the panel.
 */
export function Tabs<T extends string>({ label, items, value, onChange, children, panelClassName }: TabsProps<T>) {
  const base = useId();
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const tabId = (id: T) => `${base}-tab-${id}`;
  const panelId = (id: T) => `${base}-panel-${id}`;

  const onKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    const i = items.findIndex((t) => t.id === value);
    const n = items.length;
    let next: number;
    if (e.key === "ArrowRight") next = (i + 1) % n;
    else if (e.key === "ArrowLeft") next = (i + n - 1) % n;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = n - 1;
    else return;
    e.preventDefault();
    e.stopPropagation();
    const t = items[next];
    if (t !== undefined) onChange(t.id);
    refs.current[next]?.focus();
  };

  return (
    <>
      <div role="tablist" aria-label={label} className="ui-tablist">
        {items.map((t, i) => (
          <button
            key={t.id}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="tab"
            id={tabId(t.id)}
            aria-selected={value === t.id}
            // Only the selected tab's panel is rendered, so only it is named: an id that is not in the document
            // points nowhere.
            aria-controls={value === t.id ? panelId(t.id) : undefined}
            tabIndex={value === t.id ? 0 : -1}
            className="ui-tab"
            onKeyDown={onKey}
            onClick={() => {
              onChange(t.id);
            }}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={panelId(value)} aria-labelledby={tabId(value)} className={panelClassName}>
        {children(value)}
      </div>
    </>
  );
}
