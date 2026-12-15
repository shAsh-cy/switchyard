import { describe, expect, it } from "vitest";
import { compileWasm } from "./compile.ts";

const EMPTY_WASM = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);

function serve(type: string, status = 200): { fetchFn: (url: string) => Promise<Response>; urls: string[] } {
  const urls: string[] = [];
  return {
    urls,
    fetchFn: (url) => {
      urls.push(url);
      return Promise.resolve(new Response(status === 200 ? EMPTY_WASM : "missing", { status, headers: { "content-type": type } }));
    },
  };
}

describe("compileWasm", () => {
  for (const type of ["application/wasm", "application/wasm; charset=binary", "application/octet-stream", ""]) {
    it(`fetches once and compiles with content type "${type}"`, async () => {
      const s = serve(type);
      const m = await compileWasm("/sim.wasm", s.fetchFn);
      expect(WebAssembly.Module.exports(m)).toEqual([]);
      expect(s.urls).toEqual(["/sim.wasm"]);
    });
  }

  it("reports the HTTP status of a failed fetch, without fetching again", async () => {
    const s = serve("text/plain", 404);
    await expect(compileWasm("/sim.wasm", s.fetchFn)).rejects.toThrow("sim.wasm: HTTP 404");
    expect(s.urls).toEqual(["/sim.wasm"]);
  });
});
