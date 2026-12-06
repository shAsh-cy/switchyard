/**
 * Compiles sim.wasm from its URL with streaming compilation. compileStreaming
 * needs the application/wasm content type; some servers send another, so
 * on failure it compiles from the bytes instead, reporting HTTP errors. A
 * simulator worker calls it (SimWorkerHost), so that neither the download
 * nor the compilation runs on the page's main thread.
 */
export async function compileWasm(url: string, fetchFn: (url: string) => Promise<Response>): Promise<WebAssembly.Module> {
  try {
    return await WebAssembly.compileStreaming(fetchFn(url));
  } catch {
    const res = await fetchFn(url);
    if (!res.ok) throw new Error(`sim.wasm: HTTP ${res.status}`);
    return WebAssembly.compile(await res.arrayBuffer());
  }
}
