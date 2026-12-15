import { YardLegend } from "../model/yardLegendStage.ts";
import { transitionStories, type TransitionStory } from "../model/transitionStories.ts";
import type { SimEngine } from "../sim/engine.ts";
import { Store } from "./store.ts";

/**
 * What the How it works page reads from the bundled stories: the story
 * that takes each switch transition, and the yard legend's moments. One
 * load() reads both from the engine, which serves the bundled traces from
 * memory once they are loaded (ADR 0030).
 */
export class HowSession {
  /** The bundled story that takes each transition, by transitionKey; null while loading, empty when it failed. */
  readonly transitions = new Store<ReadonlyMap<string, TransitionStory> | null>(null);
  readonly legend: YardLegend;
  private readonly engine: SimEngine;
  private done = false;

  constructor(engine: SimEngine) {
    this.engine = engine;
    this.legend = new YardLegend(engine);
  }

  /** Loads the stories, once; a load aborted by signal is started again by the next call. */
  async load(signal?: AbortSignal): Promise<void> {
    if (this.done) return;
    const stories = this.engine.stories();
    const found = transitionStories(stories, async (s) => (await this.engine.replay(s, signal)).trace).then(
      (m) => m,
      () => new Map<string, TransitionStory>(),
    );
    const [map] = await Promise.all([found, this.legend.load(signal)]);
    if (signal?.aborted === true) return;
    this.transitions.set(map);
    this.done = true;
  }
}
