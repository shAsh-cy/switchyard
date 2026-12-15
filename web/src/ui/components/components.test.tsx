// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Board, BottomSheet, Button, Card, Checkbox, Chip, Flap, Hotspot, Icon, ICON_NAMES, IconButton, Lamp, Loading, Nameplate, ScrollFade, Segmented, Select, Stat, Tabs, TextButton, TextInput, Tooltip, ViolationMarker } from "./index.ts";
import { hasMoreBelow } from "./ScrollFade.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLDivElement | null = null;

function render(node: React.ReactNode): HTMLDivElement {
  const el = document.createElement("div");
  document.body.append(el);
  host = el;
  const r = createRoot(el);
  root = r;
  act(() => {
    r.render(node);
  });
  return el;
}

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  host?.remove();
  root = null;
  host = null;
  vi.useRealTimers();
});

function key(el: Element, k: string, init: KeyboardEventInit = {}) {
  act(() => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, ...init }));
  });
}

function q(el: ParentNode, selector: string): HTMLElement;
function q<T extends Element>(el: ParentNode, selector: string, type: abstract new () => T): T;
function q(el: ParentNode, selector: string, type: abstract new () => Element = HTMLElement): Element {
  const found = el.querySelector(selector);
  if (!(found instanceof type)) throw new Error(`no ${selector} of the expected type`);
  return found;
}

beforeAll(() => {
  // jsdom has no top layer; model showModal and close by their observable effects.
  const proto = HTMLDialogElement.prototype;
  proto.showModal = function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  proto.close = function (this: HTMLDialogElement) {
    if (!this.hasAttribute("open")) return;
    this.removeAttribute("open");
    this.dispatchEvent(new Event("close"));
  };
});

describe("Button", () => {
  it("renders each variant as a typed button with an optional icon", () => {
    const el = render(
      <>
        <Button variant="primary" icon="play">Run</Button>
        <Button>Share</Button>
        <Button variant="ghost" size="sm">More</Button>
      </>,
    );
    const [primary, secondary, ghost] = [...el.querySelectorAll("button")];
    expect(primary?.className).toContain("ui-btn-primary");
    expect(primary?.getAttribute("type")).toBe("button");
    expect(primary?.querySelector("svg[aria-hidden='true'][data-icon='play']")).not.toBeNull();
    expect(primary?.textContent).toBe("Run");
    expect(secondary?.className).toContain("ui-btn-secondary");
    expect(ghost?.className).toContain("ui-btn-ghost");
    expect(ghost?.className).toContain("ui-btn-sm");
  });

  it("submits a form only when type is submit, and not when disabled", () => {
    const onSubmit = vi.fn((e: React.SyntheticEvent) => {
      e.preventDefault();
    });
    const el = render(
      <form onSubmit={onSubmit}>
        <Button>Plain</Button>
        <Button type="submit">Go</Button>
      </form>,
    );
    const [plain, go] = [...el.querySelectorAll("button")];
    act(() => plain?.click());
    expect(onSubmit).not.toHaveBeenCalled();
    act(() => go?.click());
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("exposes the pressed state", () => {
    const el = render(<Button aria-pressed>Playing</Button>);
    expect(q(el, "button").getAttribute("aria-pressed")).toBe("true");
  });
});

describe("IconButton", () => {
  it("is named by its label, shows it as a tooltip, and exposes the shortcut", () => {
    const onClick = vi.fn();
    const el = render(<IconButton icon="step-forward" label="Next event" shortcut={{ keys: "Right", aria: "ArrowRight" }} onClick={onClick} />);
    const b = q(el, "button");
    expect(b.getAttribute("aria-label")).toBe("Next event");
    expect(b.getAttribute("aria-keyshortcuts")).toBe("ArrowRight");
    expect(b.textContent).toBe("");
    // The tooltip repeats the name, so it does not also describe the button.
    expect(b.hasAttribute("aria-describedby")).toBe(false);
    const tip = q(el, "[role='tooltip']");
    expect(tip.hidden).toBe(true);
    act(() => {
      b.focus();
    });
    expect(tip.hidden).toBe(false);
    expect(tip.textContent).toBe("Next eventRight");
    act(() => { b.click(); });
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});

describe("TextButton", () => {
  it("is a real button", () => {
    const onClick = vi.fn();
    const el = render(<TextButton onClick={onClick}>#12</TextButton>);
    const b = q(el, "button");
    expect(b.getAttribute("type")).toBe("button");
    act(() => { b.click(); });
    expect(onClick).toHaveBeenCalled();
  });
});

describe("Icon", () => {
  it("draws every icon the app needs, hidden from assistive technology", () => {
    const needed = ["play", "pause", "step-back", "step-forward", "jump-start", "jump-end", "prev-payment", "next-payment", "zoom-in", "zoom-out", "zoom-fit", "share", "copy", "theme", "help", "close", "filter", "chevron-down"];
    for (const n of needed) expect(ICON_NAMES).toContain(n);
    const el = render(<>{ICON_NAMES.map((n) => <Icon key={n} name={n} />)}</>);
    const svgs = el.querySelectorAll("svg");
    expect(svgs).toHaveLength(ICON_NAMES.length);
    for (const s of svgs) {
      expect(s.getAttribute("aria-hidden")).toBe("true");
      expect(s.getAttribute("focusable")).toBe("false");
      expect(s.childElementCount).toBeGreaterThan(0);
    }
  });
});

describe("Tooltip", () => {
  it("describes its trigger, shows on hover after a delay, and Escape dismisses it", () => {
    vi.useFakeTimers();
    const el = render(
      <Tooltip content="Copies a link to this frame">
        <button type="button">Share</button>
      </Tooltip>,
    );
    const b = q(el, "button");
    const tip = q(el, "[role='tooltip']");
    expect(b.getAttribute("aria-describedby")).toBe(tip.id);
    expect(tip.hidden).toBe(true);
    act(() => {
      b.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" }));
    });
    expect(tip.hidden).toBe(true);
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(tip.hidden).toBe(false);
    key(document.body, "Escape");
    expect(tip.hidden).toBe(true);
  });

  it("shows at once on keyboard focus and hides on blur", () => {
    const el = render(
      <Tooltip content="More">
        <button type="button">X</button>
      </Tooltip>,
    );
    const b = q(el, "button");
    const tip = q(el, "[role='tooltip']");
    act(() => {
      b.focus();
    });
    expect(tip.hidden).toBe(false);
    act(() => {
      b.blur();
    });
    expect(tip.hidden).toBe(true);
  });

  it("keeps the trigger's own handlers", () => {
    const onFocus = vi.fn();
    const el = render(
      <Tooltip content="t">
        <button type="button" onFocus={onFocus}>X</button>
      </Tooltip>,
    );
    act(() => {
      q(el, "button").focus();
    });
    expect(onFocus).toHaveBeenCalled();
  });
});

describe("Select and TextInput", () => {
  it("label their control and keep native behaviour", () => {
    const onChange = vi.fn();
    const el = render(
      <>
        <Select label="Fault profile" value="calm" onChange={onChange}>
          <option value="calm">calm</option>
          <option value="swarm">swarm</option>
        </Select>
        <TextInput label="Seed" mono value="1" readOnly aria-invalid={false} />
      </>,
    );
    const select = q(el, "select", HTMLSelectElement);
    const label = q(el, "label", HTMLLabelElement);
    expect(label.textContent).toBe("Fault profile");
    expect(label.htmlFor).toBe(select.id);
    expect(select.className).toContain("ui-field");
    act(() => {
      select.value = "swarm";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(onChange).toHaveBeenCalled();
    const input = q(el, "input", HTMLInputElement);
    expect(input.type).toBe("text");
    expect(input.className).toContain("num");
    expect(q(el, `label[for='${input.id}']`, HTMLLabelElement).textContent).toBe("Seed");
  });

  it("puts an inline label beside the control", () => {
    const el = render(
      <Select label="Speed" layout="inline" defaultValue="1">
        <option value="1">1x</option>
      </Select>,
    );
    const select = q(el, "select", HTMLSelectElement);
    expect(q(el, "label", HTMLLabelElement).htmlFor).toBe(select.id);
  });

  it("checkbox is labelled by its text", () => {
    const el = render(<Checkbox label="Highlight on timeline" defaultChecked />);
    const label = q(el, "label");
    expect(label.textContent).toBe("Highlight on timeline");
    expect(q(label, "input", HTMLInputElement).checked).toBe(true);
  });
});

function TabsHarness() {
  const [v, setV] = useState<"a" | "b" | "c">("a");
  return (
    <Tabs
      label="Inspector"
      items={[
        { id: "a", label: "Ledger" },
        { id: "b", label: "Event" },
        { id: "c", label: "Invariants" },
      ]}
      value={v}
      onChange={setV}
    >
      {(id) => <p>panel {id}</p>}
    </Tabs>
  );
}

describe("Tabs", () => {
  it("follows the WAI-ARIA tabs pattern", () => {
    const el = render(<TabsHarness />);
    const list = q(el, "[role='tablist']");
    expect(list.getAttribute("aria-label")).toBe("Inspector");
    const tabs = () => [...el.querySelectorAll<HTMLButtonElement>("[role='tab']")];
    const panel = () => q(el, "[role='tabpanel']");
    expect(tabs().map((t) => t.getAttribute("aria-selected"))).toEqual(["true", "false", "false"]);
    expect(tabs().map((t) => t.tabIndex)).toEqual([0, -1, -1]);
    expect(panel().getAttribute("aria-labelledby")).toBe(tabs()[0]?.id);
    expect(tabs().map((t) => t.getAttribute("aria-controls"))).toEqual([panel().id, null, null]);

    act(() => {
      tabs()[0]?.focus();
    });
    key(tabs()[0] ?? el, "ArrowRight");
    expect(panel().textContent).toBe("panel b");
    expect(document.activeElement).toBe(tabs()[1]);
    key(tabs()[1] ?? el, "End");
    expect(panel().textContent).toBe("panel c");
    key(tabs()[2] ?? el, "ArrowRight");
    expect(panel().textContent).toBe("panel a");
    key(tabs()[0] ?? el, "ArrowLeft");
    expect(panel().textContent).toBe("panel c");
    key(tabs()[2] ?? el, "Home");
    expect(panel().textContent).toBe("panel a");
    act(() => tabs()[1]?.click());
    expect(panel().textContent).toBe("panel b");
    expect(tabs().map((t) => t.getAttribute("aria-controls"))).toEqual([null, panel().id, null]);
  });

  it("stops arrow keys from reaching the page shortcuts", () => {
    const onKey = vi.fn();
    window.addEventListener("keydown", onKey);
    const el = render(<TabsHarness />);
    key(q(el, "[role='tab']"), "ArrowRight");
    window.removeEventListener("keydown", onKey);
    expect(onKey).not.toHaveBeenCalled();
  });
});

describe("Card, Stat, Chip", () => {
  it("card renders the requested element with its attributes", () => {
    const el = render(
      <Card as="article" edge="violation" aria-label="Result" data-testid="c">
        body
      </Card>,
    );
    const card = q(el, "article");
    expect(card.getAttribute("aria-label")).toBe("Result");
    expect(card.dataset.testid).toBe("c");
    expect(card.className).toContain("ui-card");
    expect(card.className).toContain("ui-card-violation");
  });

  it("stat reads as label then value and unit", () => {
    const el = render(
      <dl>
        <Stat label="Elapsed" value="5.05" unit="s" />
      </dl>,
    );
    expect(q(el, "dt").textContent).toBe("Elapsed");
    expect(q(el, "dd").textContent).toBe("5.05s");
    expect(el.textContent).toBe("Elapsed5.05s");
  });

  it("chip carries its tone and, when asked, a shape", () => {
    const el = render(
      <Chip tone="violation" shape>
        violated
      </Chip>,
    );
    const chip = q(el, ".ui-chip");
    expect(chip.dataset.tone).toBe("violation");
    expect(chip.className).toContain("ui-tone-violation");
    expect(chip.querySelector("svg[aria-hidden='true']")).not.toBeNull();
    expect(chip.textContent).toBe("violated");
  });
});

describe("ViolationMarker", () => {
  it("is a named button at its position", () => {
    const onClick = vi.fn();
    const el = render(<ViolationMarker left="40%" label="Jump to the violation at event 7" onClick={onClick} />);
    const b = q(el, "button");
    expect(b.getAttribute("aria-label")).toBe("Jump to the violation at event 7");
    act(() => { b.click(); });
    expect(onClick).toHaveBeenCalled();
  });
});

function SheetHarness({ onClose }: { readonly onClose: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => {
          setOpen(true);
        }}
      >
        open
      </button>
      <BottomSheet
        open={open}
        title="Keyboard shortcuts"
        onClose={() => {
          onClose();
          setOpen(false);
        }}
      >
        <p>content</p>
      </BottomSheet>
    </>
  );
}

describe("BottomSheet", () => {
  it("opens as a labelled modal dialog and closes from its close button", () => {
    const onClose = vi.fn();
    const el = render(<SheetHarness onClose={onClose} />);
    const dialog = q(el, "dialog", HTMLDialogElement);
    expect(dialog.open).toBe(false);
    act(() => { q(el, "button").click(); });
    expect(dialog.open).toBe(true);
    const title = q(dialog, "h2");
    expect(dialog.getAttribute("aria-labelledby")).toBe(title.id);
    expect(title.textContent).toBe("Keyboard shortcuts");
    const close = q(dialog, "button[aria-label='Close']");
    act(() => { close.click(); });
    expect(onClose).toHaveBeenCalled();
    expect(dialog.open).toBe(false);
  });

  it("reports a close by the browser (Escape) to its owner", () => {
    const onClose = vi.fn();
    const el = render(<SheetHarness onClose={onClose} />);
    const dialog = q(el, "dialog", HTMLDialogElement);
    act(() => { q(el, "button").click(); });
    act(() => {
      dialog.close();
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("closes on a tap on the scrim but not inside the sheet", () => {
    const onClose = vi.fn();
    const el = render(<SheetHarness onClose={onClose} />);
    const dialog = q(el, "dialog", HTMLDialogElement);
    act(() => { q(el, "button").click(); });
    act(() => { q(dialog, "p").click(); });
    expect(onClose).not.toHaveBeenCalled();
    act(() => { dialog.click(); });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("Segmented", () => {
  it("presses exactly the current option and reports a change", () => {
    const picked: string[] = [];
    const el = render(
      <Segmented
        label="Traffic"
        options={[
          { id: "one", label: "Only txn 1" },
          { id: "all", label: "All traffic" },
        ]}
        value="one"
        onChange={(id) => picked.push(id)}
        data-testid="seg"
      />,
    );
    expect(q(el, "[role='group']").getAttribute("aria-label")).toBe("Traffic");
    expect(q(el, "[data-testid='seg-one']").getAttribute("aria-pressed")).toBe("true");
    expect(q(el, "[data-testid='seg-all']").getAttribute("aria-pressed")).toBe("false");
    act(() => {
      q(el, "[data-testid='seg-one']").click();
      q(el, "[data-testid='seg-all']").click();
    });
    expect(picked).toEqual(["all"]);
  });
});

describe("ScrollFade", () => {
  it("knows when content continues below the visible part", () => {
    expect(hasMoreBelow({ scrollTop: 0, clientHeight: 100, scrollHeight: 300 })).toBe(true);
    expect(hasMoreBelow({ scrollTop: 200, clientHeight: 100, scrollHeight: 300 })).toBe(false);
    expect(hasMoreBelow({ scrollTop: 0, clientHeight: 100, scrollHeight: 100.5 })).toBe(false);
  });

  it("hides its cue when everything fits", () => {
    const el = render(<ScrollFade>short</ScrollFade>);
    expect(q(el, "[data-testid='more-below']").hidden).toBe(true);
    expect(el.textContent).toContain("short");
  });
});

describe("railway panel parts", () => {
  it("sets a nameplate on the element asked for, keeping its words as written", () => {
    const el = render(<Nameplate as="h1" size="lg" id="t">Bug gallery</Nameplate>);
    const h = q(el, "h1");
    expect(h.textContent).toBe("Bug gallery");
    expect(h.className).toBe("ui-plate ui-plate-lg");
    expect(h.id).toBe("t");
  });

  it("draws a board as the element asked for, with its own attributes", () => {
    const el = render(<Board as="figure" aria-label="Evidence" className="p-3">x</Board>);
    const b = q(el, "figure");
    expect(b.className).toBe("ui-board p-3");
    expect(b.getAttribute("aria-label")).toBe("Evidence");
  });

  it("lays a hotspot over its box and shows it on pointer, focus, and tap", () => {
    const shown: string[] = [];
    const el = render(
      <Hotspot
        box={{ x: 10, y: 20, w: 30, h: 40 }}
        label="Station: switch"
        describedBy="d"
        selected
        layer={2}
        onShow={() => shown.push("x")}
        onPoint={() => shown.push("point")}
        data-testid="spot"
      />,
    );
    const b = q(el, "[data-testid='spot']", HTMLButtonElement);
    expect(b.type).toBe("button");
    expect(b.getAttribute("aria-label")).toBe("Station: switch");
    expect(b.getAttribute("aria-describedby")).toBe("d");
    expect(b.dataset.selected).toBe("true");
    expect(b.dataset.point).toBe("true");
    expect([b.style.left, b.style.top, b.style.width, b.style.height, b.style.zIndex]).toEqual(["10px", "20px", "30px", "40px", "3"]);
    act(() => {
      b.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
    });
    expect(shown).toEqual(["point"]);
    act(() => {
      b.focus();
      b.click();
    });
    expect(shown.slice(1)).toEqual(["x", "x"]);
  });

  it("tells a chosen hotspot from one pointed at or focused", () => {
    const calls: string[] = [];
    const el = render(
      <Hotspot box={{ x: 0, y: 0, w: 20, h: 20 }} label="Car" selected={false} layer={0} onShow={() => calls.push("show")} onChoose={() => calls.push("choose")} data-testid="spot" />,
    );
    const b = q(el, "[data-testid='spot']", HTMLButtonElement);
    act(() => {
      b.focus();
    });
    expect(calls).toEqual(["show"]);
    act(() => {
      b.click();
    });
    expect(calls).toEqual(["show", "show", "choose"]);
  });

  it("leaves pointing to the view: without onPoint a pointer moving onto a hotspot shows nothing", () => {
    const calls: string[] = [];
    const el = render(<Hotspot box={{ x: 0, y: 0, w: 20, h: 20 }} label="Car" selected={false} layer={0} onShow={() => calls.push("show")} data-testid="spot" />);
    act(() => {
      q(el, "[data-testid='spot']").dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
      q(el, "[data-testid='spot']").dispatchEvent(new PointerEvent("pointerenter"));
    });
    expect(calls).toEqual([]);
    // Nor is it outlined under the pointer (components.css).
    expect(q(el, "[data-testid='spot']").dataset.point).toBeUndefined();
  });

  it("writes a lamp's word beside its aspect", () => {
    const el = render(<Lamp aspect="danger" title="why">Not detected</Lamp>);
    const lamp = q(el, ".ui-lamp");
    expect(lamp.dataset.aspect).toBe("danger");
    expect(lamp.title).toBe("why");
    expect(lamp.textContent).toBe("Not detected");
    expect(q(lamp, ".ui-lamp-glass").getAttribute("aria-hidden")).toBe("true");
  });

  it("puts each word of a figure on one flap, so a number is never split, and reads as the figure", () => {
    const el = render(<Flap value="16 of 29.3" />);
    expect(el.textContent).toBe("16 of 29.3");
    // Read whole: the flaps are hidden, a copy of the figure is not.
    expect([...el.querySelectorAll(".ui-flap-cell")].map((c) => [c.getAttribute("aria-hidden"), c.getAttribute("data-ch")])).toEqual(
      ["16", "of", "29.3"].map((w) => ["true", w]),
    );
    expect(q(el, ".ui-flap .sr-only").textContent).toBe("16 of 29.3");
  });

  it("announces a view that is loading by name", () => {
    const el = render(<Loading name="Hunt" />);
    const s = q(el, "[role='status']");
    expect(s.textContent).toBe("HuntLoading");
    expect(q(s, ".ui-loading-lamps").getAttribute("aria-hidden")).toBe("true");
  });
});
