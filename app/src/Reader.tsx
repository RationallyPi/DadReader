import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import * as engine from "./engine";
import type { Doc, PageHits } from "./engine";

const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4];
const MARGIN = 14;

interface Props {
  doc: Doc;
  /** The page to show. Changes when another result is picked. */
  page: number;
  query: string;
  onPage: (page: number) => void;
  onClose: () => void;
}

export function Reader({ doc, page, query, onPage, onClose }: Props) {
  const [sizes, setSizes] = useState<[number, number][]>();
  const [error, setError] = useState("");
  const [room, setRoom] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [visible, setVisible] = useState(page);
  const sheets = useRef<HTMLDivElement>(null);

  useEffect(() => {
    engine.pageSizes(doc.id).then(setSizes, (e) => setError(String(e)));
  }, [doc.id]);

  // Pages fit the width of the pane at normal zoom.
  useLayoutEffect(() => {
    const pane = sheets.current!;
    const watch = new ResizeObserver(() => setRoom(pane.clientWidth - 2 * MARGIN));
    watch.observe(pane);
    return () => watch.disconnect();
  }, []);

  // Bring the chosen page into view, down to its match if that is further down the page.
  const width = Math.round(Math.max(room, 200) * zoom);
  const ready = !!sizes && room > 0;
  const latestWidth = useRef(width);
  latestWidth.current = width;
  useEffect(() => {
    if (!ready) return;
    let current = true;
    const pane = sheets.current!;
    const show = (focusTop: number) => {
      const sheet = pane.querySelector<HTMLElement>(`[data-page="${page}"]`);
      if (!sheet) return;
      const [w, h] = sizes![page - 1]!;
      const down = focusTop * ((latestWidth.current * h) / w);
      const spare = pane.clientHeight * 0.35;
      pane.scrollTop = sheet.offsetTop - pane.offsetTop - MARGIN + Math.max(0, down - spare);
    };
    show(0);
    engine.pageHits(doc.id, page, query).then(
      (hits) => current && hits.focus && show(hits.focus[1]),
      () => {},
    );
    return () => {
      current = false;
    };
  }, [ready, sizes, doc.id, page, query]);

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

  // Keep the same spot in view when the zoom or window changes.
  const lastWidth = useRef(width);
  useLayoutEffect(() => {
    const pane = sheets.current!;
    pane.scrollTop *= width / lastWidth.current;
    lastWidth.current = width;
  }, [width]);

  const previous = doc.pages.findLast((p) => p < visible);
  const next = doc.pages.find((p) => p > visible);
  const position = doc.pages.indexOf(visible);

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
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLInputElement;
      // From the search box, Enter steps through matches as in a browser's find bar.
      if (typing && e.key === "Enter") {
        const to = e.shiftKey ? previous : next;
        if (to) go(to);
        return;
      }
      if (e.key === "Escape" && !typing) onClose();
      if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "ArrowLeft" && previous) go(previous);
      if (e.key === "ArrowRight" && next) go(next);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [previous, next, go, onClose]);

  const step = ZOOMS.indexOf(zoom);
  return (
    <section className="reader" aria-label={doc.name}>
      <div className="toolbar">
        <span className="title" title={doc.name}>
          {doc.name}
        </span>
        {doc.pages.length > 0 && (
          <>
            <button disabled={!previous} onClick={() => previous && go(previous)}>
              ‹ Previous match
            </button>
            <button disabled={!next} onClick={() => next && go(next)}>
              Next match ›
            </button>
          </>
        )}
        <span role="status">
          Page {visible} of {doc.page_count}
          {position >= 0 && ` · match ${position + 1} of ${doc.pages.length}`}
        </span>
        <span className="gap" />
        <button
          aria-label="Zoom out"
          disabled={step === 0}
          onClick={() => setZoom(ZOOMS[step - 1]!)}
        >
          −
        </button>
        <button aria-label="Fit width" onClick={() => setZoom(1)}>
          {Math.round(zoom * 100)}%
        </button>
        <button
          aria-label="Zoom in"
          disabled={step === ZOOMS.length - 1}
          onClick={() => setZoom(ZOOMS[step + 1]!)}
        >
          +
        </button>
        <button onClick={onClose}>Close</button>
      </div>
      {error && (
        <p className="notice bad" role="alert">
          {error}
        </p>
      )}
      <div className="sheets" ref={sheets} onScroll={onScroll} tabIndex={0}>
        {ready &&
          sizes.map(([w, h], i) => (
            <Sheet
              key={i}
              doc={doc.id}
              page={i + 1}
              query={query}
              width={width}
              height={Math.round((width * h) / w)}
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
  width: number;
  height: number;
}

/** One page. Draws itself only while near the visible part of the document. */
function Sheet({ doc, page, query, width, height }: SheetProps) {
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
    // The pause skips pages that are only flying past, and in-between window sizes.
    const timer = setTimeout(() => {
      const pixels = Math.round(width * window.devicePixelRatio);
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
  }, [near, doc, page, width]);
  useEffect(() => () => URL.revokeObjectURL(image), [image]);

  useEffect(() => {
    if (!near) return;
    let current = true;
    engine.pageHits(doc, page, query).then(
      (h) => current && setHits(h),
      () => {},
    );
    return () => {
      current = false;
    };
  }, [near, doc, page, query]);

  return (
    <div className="sheet" data-page={page} ref={box} style={{ width, height }}>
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
}
