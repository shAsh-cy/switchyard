import type { StoryInfo } from "../../fixtures/catalog.ts";
import type { FixtureSource } from "./fixtureEngine.ts";

/**
 * The data blocks that carry a story's trace in the page (web/vite.config.ts writes the first story's into
 * index.html): `<script type="application/octet-stream" data-story="clean">` holding the trace in base64. A data
 * block is never executed, so the page's script policy does not apply to it.
 */
export const CARRIED_TRACE_SELECTOR = "script[type='application/octet-stream'][data-story]";

/** What carriedTraces reads of a data block. */
export interface CarriedBlock {
  getAttribute(name: string): string | null;
  readonly textContent: string | null;
}

/** Decodes base64 text, ignoring white space, to bytes. */
export function base64Bytes(text: string): ArrayBuffer {
  const bin = atob(text.replace(/\s+/g, ""));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

/** The traces the page carries, by story id. A block that is not valid base64 is left out, and its story fetched. */
export function carriedTraces(blocks: Iterable<CarriedBlock>): Map<string, ArrayBuffer> {
  const traces = new Map<string, ArrayBuffer>();
  for (const b of blocks) {
    const id = b.getAttribute("data-story");
    if (id === null || id === "") continue;
    try {
      traces.set(id, base64Bytes(b.textContent ?? ""));
    } catch {
      continue;
    }
  }
  return traces;
}

/**
 * Serves the stories whose traces the page carries without a request, and loads the others from another source.
 * The first story's trace comes with the page, so the recorder can show its run in the page's first frame: on a
 * phone the first entry of the run's step list is the largest text on the first screen, and it paints with
 * everything else instead of a fetch later (ADR 0030).
 */
export class PageFixtureSource implements FixtureSource {
  private readonly inner: FixtureSource;
  private readonly carried: ReadonlyMap<string, ArrayBuffer>;

  constructor(inner: FixtureSource, carried: ReadonlyMap<string, ArrayBuffer>) {
    this.inner = inner;
    this.carried = carried;
  }

  load(story: StoryInfo): Promise<ArrayBuffer> {
    const bytes = this.carried.get(story.id);
    return bytes === undefined ? this.inner.load(story) : Promise.resolve(bytes);
  }
}
