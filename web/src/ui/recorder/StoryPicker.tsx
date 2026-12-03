import type { StoryInfo } from "../../fixtures/catalog.ts";

export interface StoryPickerProps {
  readonly stories: readonly StoryInfo[];
  readonly firstRun: boolean;
  readonly current: string | null;
  readonly onPick: (s: StoryInfo) => void;
  readonly onDismiss: () => void;
}

/** The guided first run: three curated stories, then a compact switcher. */
export function StoryPicker({ stories, firstRun, current, onPick, onDismiss }: StoryPickerProps) {
  if (!firstRun) {
    return (
      <nav aria-label="Curated stories" className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-dim">Stories:</span>
        {stories.map((s) => (
          <button
            key={s.id}
            type="button"
            className="btn"
            aria-pressed={current === s.id}
            onClick={() => {
              onPick(s);
            }}
          >
            {s.title}
          </button>
        ))}
      </nav>
    );
  }
  return (
    <section className="panel p-3" aria-labelledby="first-run-title" data-testid="first-run">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 id="first-run-title" className="text-base font-semibold">Start here: three runs of the switch</h2>
          <p className="text-dim">
            Each story is a recorded run. Watch messages move between the PSP, the switch, and the two banks, then open
            the inspector to see balances and states at any event. Each trace was recorded from the simulator and is
            bundled with the page, so it plays before the simulator has loaded.
          </p>
        </div>
        <button type="button" className="btn shrink-0" onClick={onDismiss}>Dismiss</button>
      </div>
      <ol className="mt-3 grid gap-2 md:grid-cols-3">
        {stories.map((s, i) => (
          <li key={s.id} className="flex flex-col rounded border border-border bg-surface-2 p-2">
            <h3 className="font-semibold">{i + 1}. {s.title}</h3>
            <p className="flex-1 text-sm text-dim">{s.summary}</p>
            <button
              type="button"
              className="btn mt-2 self-start"
              aria-pressed={current === s.id}
              onClick={() => {
                onPick(s);
              }}
            >
              {current === s.id ? "Playing" : "Play this story"}
            </button>
          </li>
        ))}
      </ol>
    </section>
  );
}
