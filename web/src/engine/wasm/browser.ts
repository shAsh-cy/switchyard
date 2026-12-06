// Browser wiring of the WebAssembly engine: the URL of sim.wasm and real Web
// Workers. sim.wasm is imported through Vite, so the production build gives
// it a content-hashed name. It is a glob import so that a build without
// `make wasm` still succeeds; the engine then reports that the file is
// missing and the app falls back to the bundled traces.
import type { WorkerPort } from "./client.ts";
import type { WorkerRequest, WorkerResponse } from "./protocol.ts";

const wasmUrls = import.meta.glob<string>("../../wasm/sim.wasm", { query: "?url", import: "default", eager: true });

/**
 * URL of sim.wasm, or undefined when this build has none. Absolute, as the
 * simulator worker that fetches it resolves a relative URL against its own.
 */
const wasmPath = Object.values(wasmUrls)[0];
export const simWasmUrl: string | undefined = wasmPath === undefined ? undefined : new URL(wasmPath, document.baseURI).href;

export function createWorkerPort(): WorkerPort {
  const worker = new Worker(new URL("./simWorker.ts", import.meta.url), { type: "module", name: "switchyard-sim" });
  return {
    post: (msg: WorkerRequest) => {
      worker.postMessage(msg);
    },
    onResponse: (listener) => {
      worker.addEventListener("message", (e: MessageEvent<WorkerResponse>) => {
        listener(e.data);
      });
    },
    onError: (listener) => {
      worker.addEventListener("error", (e) => {
        listener(e.message === "" ? "the simulator worker failed to load" : e.message);
      });
      worker.addEventListener("messageerror", () => {
        listener("a message from the simulator worker could not be read");
      });
    },
    terminate: () => {
      worker.terminate();
    },
  };
}
