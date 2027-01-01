// Smooth zooming of the pages in a scrolling pane.
//
// The page width lives in the CSS variable --w, so a zoom step moves the pages
// without React. They are stretched while zooming and drawn sharply afterwards.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

const MIN = 0.4;
const MAX = 5;
/** How quickly the page catches up with the wheel, in ms. */
const EASE = 45;
const SHARPEN_AFTER_MS = 140;
/** Wider pictures than this take too long to draw. */
const MAX_PIXELS = 3600;

const clamp = (zoom: number) => Math.min(MAX, Math.max(MIN, zoom));
/** Kept from one paper to the next. */
let remembered = 1;

/** Safari's pinch events, which TypeScript doesn't know. */
interface Pinch extends Event {
  scale: number;
  clientX: number;
  clientY: number;
}

/** A spot on a page, and where on screen it has to stay. */
interface Anchor {
  sheet: HTMLElement;
  across: number;
  down: number;
  x: number;
  y: number;
}

/** Zoom keys only work in the `active` pane, the wheel in any. */
export function useZoom(pane: RefObject<HTMLDivElement | null>, margin: number, active: boolean) {
  const [percent, setPercent] = useState(Math.round(remembered * 100));
  /** The width to draw pages at, in real pixels. 0 until the pane has a size. */
  const [pixels, setPixels] = useState(0);
  const now = useRef(remembered);
  const target = useRef(remembered);
  const anchor = useRef<Anchor>(undefined);
  const frame = useRef(0);
  const sharpen = useRef(0);

  const hold = useCallback(
    (x: number, y: number) => {
      let sheet: HTMLElement | undefined;
      for (const el of pane.current!.children) {
        if (sheet && el.getBoundingClientRect().top > y) break;
        sheet = el as HTMLElement;
      }
      if (!sheet) return (anchor.current = undefined);
      const box = sheet.getBoundingClientRect();
      const [across, down] = [(x - box.left) / box.width, (y - box.top) / box.height];
      anchor.current = { sheet, across, down, x, y };
    },
    [pane],
  );

  const apply = useCallback(
    (zoom: number) => {
      const el = pane.current!;
      const width = Math.max(200, el.clientWidth - 2 * margin) * zoom;
      now.current = zoom;
      el.style.setProperty("--w", `${width}px`);
      const held = anchor.current;
      if (held?.sheet.isConnected) {
        const box = held.sheet.getBoundingClientRect();
        el.scrollLeft += box.left + held.across * box.width - held.x;
        el.scrollTop += box.top + held.down * box.height - held.y;
      }
      setPercent(Math.round(zoom * 100));
      window.clearTimeout(sharpen.current);
      const sharp = () =>
        setPixels(Math.min(MAX_PIXELS, Math.round(width * window.devicePixelRatio)));
      sharpen.current = window.setTimeout(sharp, SHARPEN_AFTER_MS);
    },
    [pane, margin],
  );

  const zoomTo = useCallback(
    (zoom: number, x?: number, y?: number) => {
      const box = pane.current!.getBoundingClientRect();
      x ??= box.left + box.width / 2;
      y ??= box.top + box.height / 2;
      const held = anchor.current;
      // Measured once per gesture: measuring every frame would let rounding add up.
      if (!frame.current || !held || Math.hypot(held.x - x, held.y - y) > 3) hold(x, y);
      target.current = remembered = clamp(zoom);
      if (frame.current) return;
      let last = performance.now();
      const step = (time: number) => {
        const left = Math.log(target.current / now.current);
        const part = 1 - Math.exp(-Math.max(1, time - last) / EASE);
        last = time;
        const done = Math.abs(left) < 0.002;
        apply(done ? target.current : now.current * Math.exp(left * part));
        frame.current = done ? 0 : requestAnimationFrame(step);
      };
      frame.current = requestAnimationFrame(step);
    },
    [pane, hold, apply],
  );
  const zoomBy = useCallback(
    (factor: number, x?: number, y?: number) => zoomTo(target.current * factor, x, y),
    [zoomTo],
  );

  // Pages fit the width of the pane at 100%, also after it changes size.
  useLayoutEffect(() => {
    const el = pane.current!;
    const watch = new ResizeObserver(() => {
      const box = el.getBoundingClientRect();
      hold(box.left + box.width / 2, box.top + box.height / 3);
      apply(now.current);
    });
    apply(now.current);
    watch.observe(el);
    return () => {
      watch.disconnect();
      cancelAnimationFrame(frame.current);
      frame.current = 0;
      window.clearTimeout(sharpen.current);
    };
  }, [pane, hold, apply]);

  useEffect(() => {
    const el = pane.current!;
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const delta = e.deltaY * (e.deltaMode === WheelEvent.DOM_DELTA_LINE ? 40 : 1);
      zoomBy(Math.exp(-Math.max(-120, Math.min(120, delta)) * 0.002), e.clientX, e.clientY);
    };
    let from = 1;
    const pinch = (e: Event) => {
      e.preventDefault();
      const { type, scale, clientX, clientY } = e as Pinch;
      if (type === "gesturestart") from = now.current;
      else zoomTo(from * scale, clientX, clientY);
    };
    el.addEventListener("wheel", wheel, { passive: false });
    el.addEventListener("gesturestart", pinch);
    el.addEventListener("gesturechange", pinch);
    return () => {
      el.removeEventListener("wheel", wheel);
      el.removeEventListener("gesturestart", pinch);
      el.removeEventListener("gesturechange", pinch);
    };
  }, [pane, zoomBy, zoomTo]);

  useEffect(() => {
    if (!active) return;
    const key = (e: KeyboardEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      if (e.key === "+" || e.key === "=") zoomBy(1.25);
      else if (e.key === "-") zoomBy(0.8);
      else if (e.key === "0") zoomTo(1);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [active, zoomBy, zoomTo]);

  return { percent, pixels, zoomBy, zoomTo };
}
