import type { StoryInfo } from "../../fixtures/catalog.ts";
import { Button } from "../components/index.ts";

export interface StoryPickerProps {
  readonly stories: readonly StoryInfo[];
  readonly firstRun: boolean;
  readonly current: string | null;
  readonly onPick: (s: StoryInfo) => void;
  readonly onDismiss: () => void;
}

/**
 * A compact strip of the bundled stories, one button each, built from the
 * fixture catalogue so it works for any number of stories. The current
 * story's summary is shown beside its narration.
 */
export function StoryPicker({ stories, firstRun, current, onPick, onDismiss }: StoryPickerProps) {
  return (
    <nav aria-label="Recorded stories" className="min-w-0 space-y-1" data-testid="stories">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <span className="ui-label">Stories</span>
        <ol className="flex min-w-0 flex-wrap gap-2">
          {stories.map((s, i) => (
            <li key={s.id} className="min-w-0">
              <Button
                size="sm"
                aria-pressed={current === s.id}
                title={s.summary}
                onClick={() => {
                  onPick(s);
                }}
              >
                <span className="num text-muted">{i + 1}</span>
                <span className="truncate">{s.title}</span>
              </Button>
            </li>
          ))}
        </ol>
      </div>
      {firstRun ? (
        <p className="flex flex-wrap items-center gap-x-2 text-sm text-muted" data-testid="first-run">
          <span>
            Each story is a run recorded from the simulator and bundled with the page. Follow one payment between the
            PSP, the switch, and the banks, step by step.
          </span>
          <Button variant="ghost" size="sm" icon="close" onClick={onDismiss}>Dismiss</Button>
        </p>
      ) : null}
    </nav>
  );
}
