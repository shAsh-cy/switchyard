import { Store } from "../session/store.ts";
import type { UrlState, UrlStore, View } from "./urlState.ts";

/**
 * One name per view, in the navigation, the bottom tab bar it becomes on a
 * phone (each fits a fifth of 360 px), and the document's title.
 */
export const VIEW_NAMES: Readonly<Record<View, string>> = {
  recorder: "Recorder",
  hunt: "Hunt",
  bugs: "Bugs",
  sandbox: "Sandbox",
  how: "Guide",
};

/** The document's title for a view: the view first, so a tab or a history entry says where it leads. */
export function titleOf(view: View): string {
  return `${VIEW_NAMES[view]}, Switchyard`;
}

/** The current route, kept in step with the address bar and named in the document's title. */
export class AppNavigator {
  readonly route: Store<UrlState>;
  private readonly url: UrlStore;

  /** `title` receives the document's title for the first route and for every change of view. */
  constructor(url: UrlStore, title: (text: string) => void = () => undefined) {
    this.url = url;
    this.route = new Store(url.read());
    let view = this.route.get().view;
    title(titleOf(view));
    this.route.subscribe(() => {
      const next = this.route.get().view;
      if (next === view) return;
      view = next;
      title(titleOf(view));
    });
    url.subscribe((s) => {
      this.route.set(s);
    });
  }

  /** Changes the route. "push" adds a history entry; "replace" does not. */
  go(next: Partial<UrlState>, mode: "push" | "replace" = "push"): void {
    const s = { ...this.route.get(), ...next };
    this.route.set(s);
    this.url.write(s, mode);
  }

  href(s: UrlState): string {
    return this.url.href(s);
  }
}
