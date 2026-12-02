import { Store } from "../session/store.ts";
import type { UrlState, UrlStore } from "./urlState.ts";

/** The current route, kept in step with the address bar. */
export class AppNavigator {
  readonly route: Store<UrlState>;
  private readonly url: UrlStore;

  constructor(url: UrlStore) {
    this.url = url;
    this.route = new Store(url.read());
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
