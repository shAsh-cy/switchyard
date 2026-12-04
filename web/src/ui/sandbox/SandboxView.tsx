import { lazy, Suspense } from "react";

// The view's code loads on first use, so it stays out of the initial bundle.
const Page = lazy(() => import("./SandboxPage.tsx").then((m) => ({ default: m.SandboxPage })));

/** The client of the sandbox API; see SandboxPage. */
export function SandboxView() {
  return (
    <Suspense fallback={<p className="p-4 text-muted">Loading</p>}>
      <Page />
    </Suspense>
  );
}
