// Entry point of a simulator worker. The first worker compiles sim.wasm and
// the others receive the compiled module from the main thread; each starts
// the Go runtime (wasm_exec.js from the Go distribution, copied by
// scripts/build-wasm.sh) and answers requests with SimWorkerHost.
import { compileWasm } from "./compile.ts";
import type { GoSimApi, WorkerRequest, WorkerResponse } from "./protocol.ts";
import { SimWorkerHost } from "./workerHost.ts";

// Defines globalThis.Go. A glob import, so that a build without the
// WebAssembly files still compiles and reports the missing file at run time.
import.meta.glob("../../wasm/wasm_exec.js", { eager: true });

interface GoRuntime {
  readonly importObject: WebAssembly.Imports;
  run(instance: WebAssembly.Instance): Promise<void>;
}

interface WorkerGlobal {
  Go?: new () => GoRuntime;
  switchyard?: GoSimApi;
  onmessage: ((e: MessageEvent<WorkerRequest>) => void) | null;
  postMessage(msg: WorkerResponse, transfer: Transferable[]): void;
}

const scope = globalThis as unknown as WorkerGlobal;

async function loadApi(module: WebAssembly.Module): Promise<GoSimApi> {
  const Go = scope.Go;
  if (Go === undefined) throw new Error("wasm_exec.js is not in this build (run make wasm)");
  const go = new Go();
  const instance = await WebAssembly.instantiate(module, go.importObject);
  // run() settles only when the Go program exits, which it does not do. main
  // registers the API before it blocks, so the API exists once run() returns.
  go.run(instance).catch(() => undefined);
  const api = scope.switchyard;
  if (api === undefined) throw new Error("the simulator did not register its API");
  return api;
}

const host = new SimWorkerHost(
  (msg, transfer) => {
    scope.postMessage(msg, transfer);
  },
  loadApi,
  (url) => compileWasm(url, (u) => fetch(u)),
);

scope.onmessage = (e) => {
  void host.handle(e.data);
};
