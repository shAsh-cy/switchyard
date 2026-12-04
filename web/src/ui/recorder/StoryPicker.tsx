import type { StoryInfo } from "../../fixtures/catalog.ts";
import { Button, Card } from "../components/index.ts";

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
        <span className="text-muted">Stories:</span>
        {stories.map((s) => (
          <Button
            key={s.id}
            size="sm"
            aria-pressed={current === s.id}
            onClick={() => {
              onPick(s);
            }}
          >
            {s.title}
          </Button>
        ))}
      </nav>
    );
  }
  return (
    <Card aria-labelledby="first-run-title" data-testid="first-run">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 id="first-run-title" className="text-md font-semibold">Start here: three runs of the switch</h2>
          <p className="mt-1 max-w-prose text-muted">
            Each story is a recorded run. Watch messages move between the PSP, the switch, and the two banks, then open
            the inspector to see balances and states at any event. Each trace was recorded from the simulator and is
            bundled with the page, so it plays before the simulator has loaded.
          </p>
        </div>
        <Button variant="ghost" icon="close" className="shrink-0" onClick={onDismiss}>Dismiss</Button>
      </div>
      <ol className="mt-4 grid gap-3 md:grid-cols-3">
        {stories.map((s, i) => (
          <Card as="li" key={s.id} elevation={2} pad="sm" className="flex flex-col">
            <h3 className="font-semibold">{i + 1}. {s.title}</h3>
            <p className="mt-1 flex-1 text-sm text-muted">{s.summary}</p>
            <Button
              icon="play"
              className="mt-3 self-start"
              aria-pressed={current === s.id}
              onClick={() => {
                onPick(s);
              }}
            >
              {current === s.id ? "Playing" : "Play this story"}
            </Button>
          </Card>
        ))}
      </ol>
    </Card>
  );
}
