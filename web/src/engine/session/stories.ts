import type { StoryInfo } from "../../fixtures/catalog.ts";
import { formatAmountsIn } from "../model/units.ts";
import { mutationTable } from "../model/mutationTable.ts";
import { sameRequest, type ReplayRequest } from "../sim/engine.ts";
import { withoutBugs } from "../url/runs.ts";

/** A story with an injected bug and the same run without it, one click apart, each way. */
export interface StoryPairing {
  /** The story with the bug. */
  readonly story: StoryInfo;
  /** Whether the run shown is the story's, with its bug; else it is the run without the bug. */
  readonly withBug: boolean;
  /** "M05, cancel without tombstone". */
  readonly bug: string;
  /** The other run of the pair: the story without its bug, or the story. */
  readonly other: ReplayRequest;
}

/** The bundled story the request replays, or null. */
export function storyOf(stories: readonly StoryInfo[], req: ReplayRequest | null): StoryInfo | null {
  return req === null ? null : (stories.find((s) => sameRequest(s, req)) ?? null);
}

/** The story whose recorded run ends in a caught bug, read from the fixture data. */
export function bugStory(stories: readonly StoryInfo[]): StoryInfo | null {
  return stories.find((s) => s.recorded.violation !== null) ?? null;
}

/** The pair the request belongs to: a story with an injected bug, or that story's run with every bug off. */
export function pairingOf(stories: readonly StoryInfo[], req: ReplayRequest | null): StoryPairing | null {
  if (req === null) return null;
  const story = stories.find((s) => s.mutations.length > 0 && (sameRequest(s, req) || isWithoutBugs(s, req)));
  if (story === undefined) return null;
  const withBug = sameRequest(story, req);
  return { story, withBug, bug: bugName(story), other: withBug ? withoutBugs(story) : story };
}

/** Whether `req` is `story`'s run with every bug off, workload and all: the story's counterpart. */
function isWithoutBugs(story: StoryInfo, req: ReplayRequest): boolean {
  return req.mutations.length === 0 && req.workload !== undefined && sameRequest(withoutBugs(story), req);
}

/** "M05, cancel without tombstone": a story's injected bug by id and title. */
export function bugName(story: StoryInfo): string {
  const id = story.mutations[0];
  const title = mutationTable.mutations.find((m) => m.id === id)?.title;
  const ids = story.mutations.join(", ");
  return title === undefined ? ids : `${ids}, ${title.charAt(0).toLowerCase()}${title.slice(1)}`;
}

/** A story's summary with its amounts grouped like every other amount in the recorder. */
export function summaryOf(story: StoryInfo | null): string | null {
  return story === null ? null : formatAmountsIn(story.summary);
}
