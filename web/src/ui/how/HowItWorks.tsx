import { lazy, Suspense } from "react";

export { REPO } from "./links.ts";

// The view's code loads on first use, so it stays out of the initial bundle.
const Page = lazy(() => import("./HowPage.tsx").then((m) => ({ default: m.HowPage })));

/** The protocol, the switch state machine, and the invariants; see HowPage. */
export function HowItWorks() {
  return (
    <Suspense fallback={<p className="p-4 text-muted">Loading</p>}>
      <Page />
    </Suspense>
  );
}
