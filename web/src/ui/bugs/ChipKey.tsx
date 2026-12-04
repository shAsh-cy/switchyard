import { Chip } from "../components/index.ts";

/**
 * The key to the invariant chips of the bug gallery and How it works: the
 * accent chips are invariants the bug is expected to break, the muted ones
 * fired although it was not expected to, and (How it works only) "expected"
 * marks an expected invariant that never fired first.
 */
export function ChipKey({ expected = false, column = false }: { readonly expected?: boolean; readonly column?: boolean }) {
  const layout = column ? "flex flex-col gap-2" : "flex flex-wrap items-center gap-x-4 gap-y-1";
  return (
    <ul className={`${layout} text-xs text-muted`} aria-label="Chip key" data-testid="chip-key">
      <li className="flex items-center gap-2">
        <Chip tone="accent"><span className="num">n</span></Chip>
        fired first in n searches, and the bug should break it
      </li>
      <li className="flex items-center gap-2">
        <Chip tone="muted"><span className="num">n</span></Chip>
        fired first, though the bug was not expected to break it
      </li>
      {expected && (
        <li className="flex items-center gap-2">
          <Chip tone="warning">expected</Chip>
          should break it, but another invariant always fired first
        </li>
      )}
    </ul>
  );
}
