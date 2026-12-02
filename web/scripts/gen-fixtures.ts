// Writes the SYNTHETIC curated story traces to src/fixtures/.
// Run from web/: node scripts/gen-fixtures.ts
// The output is committed. It is scripted, not recorded from the simulator.
import { writeFileSync } from "node:fs";
import { STORIES, type StoryInfo } from "../src/fixtures/catalog.ts";
import { cleanStory, m05Story, timeoutStory } from "../src/engine/fixtures/stories.ts";

const builders: Record<StoryInfo["id"], typeof cleanStory> = {
  clean: cleanStory,
  timeout: timeoutStory,
  m05: m05Story,
};

for (const story of STORIES) {
  const trace = builders[story.id](story);
  const path = new URL(`../src/fixtures/${story.file}`, import.meta.url);
  writeFileSync(path, new Uint8Array(trace));
  console.log(`${story.file}: ${(trace.byteLength - 64) / 64} events, ${trace.byteLength} bytes`);
}
