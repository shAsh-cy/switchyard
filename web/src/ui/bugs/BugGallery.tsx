import { lazy, Suspense } from "react";

// The view's code loads on first use, so it stays out of the initial bundle.
const Page = lazy(() => import("./BugGalleryPage.tsx").then((m) => ({ default: m.BugGalleryPage })));

/** The injected bugs and what caught them; see BugGalleryPage. */
export function BugGallery() {
  return (
    <Suspense fallback={<p className="p-4 text-muted">Loading</p>}>
      <Page />
    </Suspense>
  );
}
