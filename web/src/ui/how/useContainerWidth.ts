import { useLayoutEffect, useRef, useState, type RefObject } from "react";

/**
 * The content width of an element in CSS px, kept current with a
 * ResizeObserver; 0 until the first layout, or where there is no layout
 * (jsdom). Diagrams use it to draw at their natural size, so their text
 * keeps its font size instead of scaling with the container.
 */
export function useContainerWidth<T extends HTMLElement>(): [RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el === null) return;
    setWidth(Math.floor(el.clientWidth));
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      setWidth(Math.floor(el.clientWidth));
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
    };
  }, []);
  return [ref, width];
}
