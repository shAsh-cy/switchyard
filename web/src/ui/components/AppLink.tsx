import type { MouseEvent, ReactNode } from "react";
import type { UrlState } from "../../engine/url/urlState.ts";
import { useServices } from "../services.ts";

export interface AppLinkProps {
  /** The route the link opens; what it leaves out is kept from the current route. */
  readonly to: Partial<UrlState>;
  readonly children: ReactNode;
  readonly className?: string;
}

/** Whether a click on a link is a plain one, which the app handles, rather than one that opens a new tab or window. */
export function plainClick(e: MouseEvent): boolean {
  return e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
}

/**
 * A link to another view of the app. Its href is the view's URL (nav.href),
 * so it opens in a new tab as any link does; a plain click changes the view
 * with nav.go instead of reloading the page.
 */
export function AppLink({ to, children, className }: AppLinkProps) {
  const { nav } = useServices();
  return (
    <a
      className={className}
      href={nav.href({ ...nav.route.get(), ...to })}
      onClick={(e) => {
        if (!plainClick(e)) return;
        e.preventDefault();
        nav.go(to);
      }}
    >
      {children}
    </a>
  );
}
