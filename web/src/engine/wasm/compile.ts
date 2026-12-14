/**
 * Fetches sim.wasm once and compiles it. compileStreaming needs the
 * application/wasm content type; a server that sends another gets its bytes
 * compiled instead, from the same response, so the module is never
 * downloaded twice. A simulator worker calls it (SimWorkerHost), so that
 * neither the download nor the compilation runs on the page's main thread.
 */
export async function compileWasm(url: string, fetchFn: (url: string) => Promise<Response>): Promise<WebAssembly.Module> {
  const res = await fetchFn(url);
  if (!res.ok) throw new Error(`sim.wasm: HTTP ${res.status}`);
  // Streaming compilation accepts exactly this type and nothing else.
  if (res.headers.get("content-type") === "application/wasm") return WebAssembly.compileStreaming(res);
  return WebAssembly.compile(await res.arrayBuffer());
}
