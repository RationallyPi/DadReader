import { memo, useCallback, useEffect, useRef, useState, type PointerEvent } from "react";
import * as engine from "./engine";
import type { Doc, PageHits } from "./engine";
import { useZoom } from "./zoom";

const MARGIN = 14;

interface Props {
  doc: Doc;
  /** The page to show. Changes when another result is picked. */
  page: number;
  /** The library search that led here. */
  query: string;
  onPage: (page: number) => void;
  /** With two papers open, keys go to the active one. */
  active: boolean;
  onActive: () => void;
  /** Given when there are two, to close this one. */
  onClose?: () => void;
}

/** What was typed into the paper's own search box, and the pages it is on. */
interface Finding {
  text: string;
  pages: number[];
}

const FIND_AFTER_MS = 120;

export function Reader({ doc, page, query: searched, onPage, active, onActive, onClose }: Props) {
  const [sizes, setSizes] = useState<[number, number][]>();
  const [error, setError] = useState("");
  const [visible, setVisible] = useState(page);
  const sheets = useRef<HTMLDivElement>(null);
  const { percent, pixels, zoomBy, zoomTo } = useZoom(sheets, MARGIN, active);

  // The paper's own search, while there is one, takes the place of the library's.
  const [typed, setTyped] = useState("");
  const [finding, setFinding] = useState<Finding>();
  const findBox = useRef<HTMLInputElement>(null);
  const query = finding?.text ?? searched;
  const typing = !!finding;
  const matches = finding?.pages ?? doc.pages;
  const now = useRef({ visible, onPage });
  now.current = { visible, onPage };
  useEffect(() => {
    let current = true;
    const text = typed.trim() ? typed : "";
    const timer = setTimeout(
      async () => {
        const pages = text ? await engine.findIn(doc.id, text) : [];
        if (!current) return;
        const { visible, onPage } = now.current;
        setFinding((was) => {
          if (!text && !was) return was;
          return text ? { text, pages } : undefined;
        });
        if (text) onPage(pages.find((p) => p >= visible) ?? pages[0] ?? visible);
      },
      text ? FIND_AFTER_MS : 0,
    );
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [doc.id, typed]);
  // A new library search takes over again.
  useEffect(() => setTyped(""), [searched]);

  useEffect(() => {
    engine.pageSizes(doc.id).then(setSizes, (e) => setError(String(e)));
  }, [doc.id]);

  // Bring the chosen page into view, down to its match if that is further down the page.
  const ready = !!sizes && pixels > 0;
  useEffect(() => {
    if (!ready) return;
    let current = true;
    const pane = sheets.current!;
    const show = (focusTop: number) => {
      const sheet = pane.querySelector<HTMLElement>(`[data-page="${page}"]`);
      if (!sheet) return;
      const down = focusTop * sheet.offsetHeight - pane.clientHeight * 0.35;
      pane.scrollTop = sheet.offsetTop - pane.offsetTop - MARGIN + Math.max(0, down);
    };
    show(0);
    engine.pageHits(doc.id, page, query, typing).then(
      (hits) => current && hits.focus && show(hits.focus[1]),
      () => {},
    );
    return () => {
      current = false;
    };
  }, [ready, doc.id, page, query, typing]);

  const onScroll = () => {
    const pane = sheets.current!;
    const middle = pane.scrollTop + pane.clientHeight / 2 + pane.offsetTop;
    let now = 1;
    for (const sheet of pane.children) {
      if ((sheet as HTMLElement).offsetTop > middle) break;
      now = Number((sheet as HTMLElement).dataset.page ?? now);
    }
    setVisible(now);
  };

  // Hold the left button and move to push the page around.
  const grip = useRef({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const grab = (e: PointerEvent<HTMLDivElement>) => {
    const pane = e.currentTarget;
    const box = pane.getBoundingClientRect();
    const onScrollbar =
      e.clientX >= box.left + pane.clientWidth || e.clientY >= box.top + pane.clientHeight;
    // Touch screens already scroll by dragging.
    if (e.button !== 0 || e.ctrlKey || e.pointerType === "touch" || onScrollbar) return;
    e.preventDefault();
    pane.focus({ preventScroll: true });
    pane.setPointerCapture(e.pointerId);
    grip.current = { x: pane.scrollLeft + e.clientX, y: pane.scrollTop + e.clientY };
    setDragging(true);
  };
  const drag = (e: PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    e.currentTarget.scrollLeft = grip.current.x - e.clientX;
    e.currentTarget.scrollTop = grip.current.y - e.clientY;
  };

  const previous = matches.findLast((p) => p < visible);
  const next = matches.find((p) => p > visible);
  const position = matches.indexOf(visible);

  // Going to the page last asked for must still scroll there after wandering off.
  const go = useCallback(
    (to: number) => {
      if (to !== page) return onPage(to);
      const sheet = sheets.current!.querySelector(`[data-page="${to}"]`);
      sheet?.scrollIntoView();
    },
    [page, onPage],
  );

  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        findBox.current?.select();
        return;
      }
      const typing = e.target instanceof HTMLInputElement;
      // From the search box, Enter steps through matches as in a browser's find bar.
      if (typing && e.key === "Enter") {
        const to = e.shiftKey ? previous : next;
        if (to) go(to);
        return;
      }
      if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "ArrowLeft" && previous) go(previous);
      if (e.key === "ArrowRight" && next) go(next);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, previous, next, go]);

  return (
    <section
      className={active && onClose ? "reader active" : "reader"}
      aria-label={doc.name}
      onPointerDownCapture={onActive}
      onFocusCapture={onActive}
    >
      <div className="toolbar">
        <span className="title" title={doc.name}>
          {doc.name}
        </span>
        <input
          ref={findBox}
          type="search"
          className="find"
          spellCheck={false}
          placeholder="Find in this paper"
          aria-label="Find in this paper"
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          onKeyDown={(e) => e.key === "Escape" && setTyped("")}
        />
        {finding && matches.length === 0 && <span role="status">No matches</span>}
        {matches.length > 0 && (
          <span className="group">
            <button
              title="Previous match"
              aria-label="Previous match"
              disabled={!previous}
              onClick={() => previous && go(previous)}
            >
              ‹
            </button>
            <span role="status">
              {position >= 0
                ? <><span className="word">Match </span>{position + 1} of {matches.length}</>
                : `${matches.length} ${matches.length === 1 ? "match" : "matches"}`}
            </span>
            <button
              title="Next match"
              aria-label="Next match"
              disabled={!next}
              onClick={() => next && go(next)}
            >
              ›
            </button>
          </span>
        )}
        <span>
          <span className="word">Page {visible} of {doc.page_count}</span>
          <span className="short">p. {visible}/{doc.page_count}</span>
        </span>
        <span className="group">
          <button aria-label="Zoom out" onClick={() => zoomBy(0.8)}>
            −
          </button>
          <button
            className="percent"
            title="Fit to width"
            aria-label="Fit to width"
            onClick={() => zoomTo(1)}
          >
            {percent}%
          </button>
          <button aria-label="Zoom in" onClick={() => zoomBy(1.25)}>
            +
          </button>
        </span>
        {onClose && (
          <button className="close" title="Close this side" aria-label="Close this side" onClick={onClose}>
            ×
          </button>
        )}
      </div>
      {error && (
        <p className="notice bad" role="alert">
          {error}
        </p>
      )}
      <div
        className={dragging ? "sheets dragging" : "sheets"}
        ref={sheets}
        onScroll={onScroll}
        onPointerDown={grab}
        onPointerMove={drag}
        onLostPointerCapture={() => setDragging(false)}
        tabIndex={0}
      >
        {ready &&
          sizes.map(([w, h], i) => (
            <Sheet
              key={i}
              doc={doc.id}
              page={i + 1}
              query={query}
              typing={typing}
              ratio={`${w} / ${h}`}
              pixels={pixels}
            />
          ))}
      </div>
    </section>
  );
}

interface SheetProps {
  doc: number;
  page: number;
  query: string;
  typing: boolean;
  /** Width to height. */
  ratio: string;
  /** How wide to draw it. */
  pixels: number;
}

/** One page. Draws itself only while near the visible part of the document. */
const Sheet = memo(function Sheet({ doc, page, query, typing, ratio, pixels }: SheetProps) {
  const [near, setNear] = useState(false);
  const [image, setImage] = useState("");
  const [hits, setHits] = useState<PageHits>();
  const [error, setError] = useState("");
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const watch = new IntersectionObserver((seen) => setNear(seen.at(-1)!.isIntersecting), {
      root: box.current!.parentElement,
      rootMargin: "60% 0px",
    });
    watch.observe(box.current!);
    return () => watch.disconnect();
  }, []);

  useEffect(() => {
    if (!near) {
      setImage("");
      return;
    }
    let current = true;
    // The pause skips pages that are only flying past.
    const timer = setTimeout(() => {
      engine.pageImage(doc, page, pixels).then(
        (png) => {
          if (!current) return;
          setError("");
          setImage(URL.createObjectURL(new Blob([png], { type: "image/png" })));
        },
        (e) => current && setError(String(e)),
      );
    }, 60);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [near, doc, page, pixels]);
  useEffect(() => () => URL.revokeObjectURL(image), [image]);

  useEffect(() => {
    if (!near) return;
    let current = true;
    engine.pageHits(doc, page, query, typing).then(
      (h) => current && setHits(h),
      () => {},
    );
    return () => {
      current = false;
    };
  }, [near, doc, page, query, typing]);

  return (
    <div className="sheet" data-page={page} ref={box} style={{ aspectRatio: ratio }}>
      {image && <img src={image} alt={`Page ${page}`} draggable={false} />}
      {error && <p className="problem">{error}</p>}
      {image &&
        hits?.areas.map(([left, top, right, bottom], i) => (
          <span
            key={i}
            className="hit"
            style={{
              left: `${left * 100}%`,
              top: `${top * 100}%`,
              width: `${(right - left) * 100}%`,
              height: `${(bottom - top) * 100}%`,
            }}
          />
        ))}
    </div>
  );
});
