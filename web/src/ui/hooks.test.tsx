// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { useMediaQuery } from "./hooks.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("useMediaQuery", () => {
  it("subscribes once per query however often the view renders, and follows its changes", () => {
    let matches = false;
    let adds = 0;
    const listeners = new Set<() => void>();
    window.matchMedia = ((media: string) => ({
      get matches() {
        return matches;
      },
      media,
      addEventListener: (_type: string, l: () => void) => {
        adds++;
        listeners.add(l);
      },
      removeEventListener: (_type: string, l: () => void) => {
        listeners.delete(l);
      },
    })) as unknown as typeof window.matchMedia;

    let rerender: () => void = () => undefined;
    function View() {
      const [n, setN] = useState(0);
      rerender = () => {
        setN(n + 1);
      };
      return <p>{useMediaQuery("(min-width: 1px) and (orientation: test)") ? "yes" : "no"}</p>;
    }
    const el = document.createElement("div");
    const root = createRoot(el);
    act(() => {
      root.render(<View />);
    });
    for (let i = 0; i < 5; i++) {
      act(() => {
        rerender();
      });
    }
    expect(adds).toBe(1);
    expect(el.textContent).toBe("no");
    act(() => {
      matches = true;
      for (const l of listeners) l();
    });
    expect(el.textContent).toBe("yes");
    act(() => {
      root.unmount();
    });
    expect(listeners.size).toBe(0);
  });
});
