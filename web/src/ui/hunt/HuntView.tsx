import { lazy, Suspense } from "react";
import type { MutationName } from "../../engine/sim/params.ts";

// The view's code loads on first use, so it stays out of the initial bundle.
const Page = lazy(() => import("./HuntPage.tsx").then((m) => ({ default: m.HuntPage })));

/** Searches seeds for an injected bug; see HuntPage. */
export function HuntView({ preset }: { readonly preset: MutationName | null }) {
  return (
    <Suspense fallback={<p className="p-4 text-muted">Loading</p>}>
      <Page preset={preset} />
    </Suspense>
  );
}
