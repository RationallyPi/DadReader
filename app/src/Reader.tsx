import { memo, useCallback, useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import * as engine from "./engine";
import type { Doc, Mark, PageHits } from "./engine";
import { Marks, place } from "./Marks";
import { change, markAt, markWords, ON_WORDS, useMarks, type Tool } from "./marking";
import { sheetAt, useSelection, type Box, type Piece, type Unit } from "./select";
import { useZoom } from "./zoom";

const MARGIN = 14;
/** A press that moves less than this is a click. */
const CLICK_PX = 4;
const DOUBLE_CLICK_MS = 400;
/** So close to the edge, selecting scrolls. A full-screen window has nothing beyond it. */
const EDGE_PX = 24;
const UNITS: Unit[] = ["letter", "word", "paragraph"];

interface Props {
  doc: Doc;
  /** The page to show. Changes when another result is picked. */
  page: number;
  /** Goes up to show the same page again. */
  visit?: number;
  /** What the left button does, and the colour it does it in. */
  tool: Tool;
  color: string;
  /** The library search that led here. */
  query: string;
  onPage: (page: number) => void;
  /** With two papers open, keys go to the active one. */
  active: boolean;
  onActive: () => void;
  /** Given when there are two, to close this one. */
  onClose?: () => void;
  /** A right click on a page. Passages are there if text is selected. */
  onMenu: (page: number, passages: Piece[]) => void;
  onError: (message: string) => void;
}

/** What was typed into the paper's own search box, and the pages it is on. */
interface Finding {
  text: string;
  pages: number[];
}

const FIND_AFTER_MS = 120;

export function Reader(props: Props) {
  const { doc, page, query: searched, onPage, active, onActive, onClose, onMenu, onError } = props;
  const { visit, tool, color } = props;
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
  }, [ready, doc.id, page, query, typing, visit]);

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

  // The left button selects on words and moves the page elsewhere. The right button
  // always moves it, and opens a menu if it is let go in the same place.
  const { selected, load, at, start, extend, clear, boxesOn, passages, wordless } = useSelection(
    sheets,
    doc.id,
  );
  const [holding, setHolding] = useState<"page" | "text" | "draw" | "box" | "erase" | "write">();

  const marks = useMarks(doc.id, onError);
  /** Being drawn or moved right now. */
  const [draft, setDraft] = useState<Mark>();
  const [writing, setWriting] = useState<Mark>();
  /** What the eraser went over, or the text that was picked up. */
  const touched = useRef<Mark[]>([]);
  const byPage = useMemo(() => {
    const pages = new Map<number, Mark[]>();
    const all = draft ? [...marks.filter((m) => !m.id || m.id !== draft.id), draft] : marks;
    for (const m of all) pages.set(m.page, [...(pages.get(m.page) ?? []), m]);
    return pages;
  }, [marks, draft]);
  const tell = (e: unknown) => onError(String(e));

  /** A place on screen as a place on its page. */
  const spotAt = (clientX: number, clientY: number, on?: number) => {
    const pane = sheets.current!;
    const sheet = on
      ? pane.querySelector<HTMLElement>(`[data-page="${on}"]`)
      : sheetAt(pane, clientY);
    if (!sheet) return;
    const box = sheet.getBoundingClientRect();
    const [x, y] = [(clientX - box.left) / box.width, (clientY - box.top) / box.height];
    const within = x >= 0 && x <= 1 && y >= 0 && y <= 1;
    const fit = (n: number) => Math.round(Math.max(0, Math.min(1, n)) * 1e5) / 1e5;
    return { sheet, within, page: Number(sheet.dataset.page), point: [fit(x), fit(y)] };
  };
  const erase = (x: number, y: number) => {
    const sheet = spotAt(x, y)?.sheet;
    const hit =
      sheet &&
      markAt(
        sheet,
        marks.filter((m) => !touched.current.includes(m)),
        x,
        y,
      );
    if (!hit) return;
    touched.current.push(hit);
    change(doc.id, [{ before: hit }]).catch(tell);
  };
  /** Starts what the tool does. Answers false if it does nothing here. */
  const useTool = (x: number, y: number) => {
    const spot = spotAt(x, y);
    if (!spot?.within) return false;
    const { page, point, sheet } = spot;
    const fresh = { id: 0, page, color, text: "" };
    touched.current = [];
    if (tool === "eraser") {
      erase(x, y);
      setHolding("erase");
    } else if (tool === "pen") {
      setDraft({ ...fresh, kind: "pen", shape: [point] });
      setHolding("draw");
    } else if (tool === "text") {
      const texts = marks.filter((m) => m.kind === "text");
      const hit = markAt(sheet, texts, x, y);
      if (hit) touched.current = [hit];
      setHolding("write");
    } else if (tool === "highlight" && wordless(page)) {
      // A scan has no words to follow, so an area is marked instead.
      setDraft({ ...fresh, kind: tool, shape: [[...point, ...point]] });
      setHolding("box");
    } else return false;
    return true;
  };
  const dragTool = (x: number, y: number) => {
    const from = press.current;
    if (holding === "erase") return erase(x, y);
    if (holding === "write") {
      const [text] = touched.current;
      const spot = text && spotAt(x, y, text.page);
      if (!spot) return;
      const box = spot.sheet.getBoundingClientRect();
      const [left, top] = text.shape[0]!;
      const moved = [
        Math.max(0, Math.min(0.97, left! + (x - from.x) / box.width)),
        Math.max(0, Math.min(0.98, top! + (y - from.y) / box.height)),
      ];
      return setDraft({ ...text, shape: [moved] });
    }
    setDraft((old) => {
      const point = old && spotAt(x, y, old.page)?.point;
      if (!point) return old;
      if (old.kind === "pen") return { ...old, shape: [...old.shape, point] };
      const start = spotAt(from.x, from.y, old.page)!.point;
      const [a, b] = [start, point];
      const box = [
        Math.min(a[0]!, b[0]!),
        Math.min(a[1]!, b[1]!),
        Math.max(a[0]!, b[0]!),
        Math.max(a[1]!, b[1]!),
      ];
      return { ...old, shape: [box] };
    });
  };
  const dropTool = (moved: boolean) => {
    const [text] = touched.current;
    if (holding === "write" && !moved) {
      const spot = spotAt(press.current.x, press.current.y)!;
      const fresh = { id: 0, page: spot.page, kind: "text", color, shape: [spot.point], text: "" };
      return setWriting(text ?? fresh);
    }
    if (!draft || (draft.kind === "highlight" && !moved)) return setDraft(undefined);
    change(doc.id, [{ before: text, after: draft }])
      .catch(tell)
      .finally(() => setDraft(undefined));
  };
  const written = useCallback(
    (text: string) => {
      setWriting(undefined);
      if (!writing || text === writing.text) return;
      const before = writing.id ? writing : undefined;
      const after = text ? { ...writing, text } : undefined;
      change(doc.id, [{ before, after }]).catch((e) => onError(String(e)));
    },
    [writing, doc.id, onError],
  );
  const press = useRef({ x: 0, y: 0, left: 0, top: 0, right: false, moved: false });
  const clicks = useRef({ x: 0, y: 0, at: 0, count: 0 });
  const pointer = useRef({ x: 0, y: 0 });

  const down = (e: PointerEvent<HTMLDivElement>) => {
    const pane = e.currentTarget;
    const box = pane.getBoundingClientRect();
    const onScrollbar =
      e.clientX >= box.left + pane.clientWidth || e.clientY >= box.top + pane.clientHeight;
    // Touch screens already scroll by dragging.
    if (e.button === 1 || e.pointerType === "touch" || onScrollbar) return;
    e.preventDefault();
    pane.focus({ preventScroll: true });
    pane.setPointerCapture(e.pointerId);
    const [x, y] = [e.clientX, e.clientY];
    const right = e.button === 2 || e.ctrlKey;
    press.current = { x, y, left: pane.scrollLeft, top: pane.scrollTop, right, moved: false };
    pointer.current = { x, y };
    if (!right && useTool(x, y)) return;
    const found = right ? undefined : at(x, y);
    if (!found?.onWords) {
      if (!right) clear();
      setHolding("page");
      return;
    }
    const last = clicks.current;
    const again =
      e.timeStamp - last.at < DOUBLE_CLICK_MS && Math.hypot(x - last.x, y - last.y) < CLICK_PX;
    const count = again ? last.count + 1 : 0;
    clicks.current = { x, y, at: e.timeStamp, count };
    if (e.shiftKey && selected) extend(found.spot);
    else start(found.spot, UNITS[count % UNITS.length]!);
    setHolding("text");
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const pane = e.currentTarget;
    const [x, y] = [e.clientX, e.clientY];
    if (!holding) {
      const words = tool === "select" || ON_WORDS.includes(tool);
      pane.classList.toggle("on-words", words && !!at(x, y)?.onWords);
      return;
    }
    const from = press.current;
    pointer.current = { x, y };
    if (!from.moved && Math.hypot(x - from.x, y - from.y) < CLICK_PX) return;
    from.moved = true;
    if (holding === "page") {
      pane.scrollLeft = from.left + from.x - x;
      pane.scrollTop = from.top + from.y - y;
    } else if (holding === "text") {
      const found = at(x, y);
      if (found) extend(found.spot);
    } else dragTool(x, y);
  };
  const up = () => {
    const { right, moved } = press.current;
    setHolding(undefined);
    if (holding === "text" && ON_WORDS.includes(tool)) {
      passages()
        .then((all) => {
          clear();
          return markWords(doc.id, tool, color, all);
        })
        .catch(tell);
      return;
    }
    if (holding && holding !== "page" && holding !== "text") return dropTool(moved);
    if (holding && right && !moved) {
      const from = at(press.current.x, press.current.y)?.spot.page ?? visible;
      passages().then(
        (all) => onMenu(from, all),
        (e) => onError(String(e)),
      );
    }
  };
  // Selecting near the top or bottom, or past it, scrolls along.
  useEffect(() => {
    if (holding !== "text") return;
    let frame = requestAnimationFrame(function step() {
      const pane = sheets.current!;
      const box = pane.getBoundingClientRect();
      const { x, y } = pointer.current;
      const past = Math.min(0, y - box.top - EDGE_PX) + Math.max(0, y - box.bottom + EDGE_PX);
      if (past !== 0 && press.current.moved) {
        pane.scrollTop += Math.max(-30, Math.min(30, past / 3));
        const found = at(x, Math.max(box.top + 1, Math.min(box.bottom - 1, y)));
        if (found) extend(found.spot);
      }
      frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [holding, at, extend]);

  useEffect(() => {
    if (!active || !selected) return;
    const writing = (e: Event) =>
      e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
    const copy = (e: Event) => {
      if (writing(e)) return;
      e.preventDefault();
      passages()
        .then((all) => engine.copyPassages(doc.id, all))
        .catch((e) => onError(String(e)));
    };
    const key = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "c") copy(e);
      if (e.key === "Escape" && !writing(e)) clear();
    };
    // Lets the system's own Copy menu item work on the selection.
    const allow = (e: Event) => !writing(e) && e.preventDefault();
    window.addEventListener("keydown", key);
    document.addEventListener("copy", copy);
    document.addEventListener("beforecopy", allow);
    return () => {
      window.removeEventListener("keydown", key);
      document.removeEventListener("copy", copy);
      document.removeEventListener("beforecopy", allow);
    };
  }, [active, selected, doc.id, passages, clear, onError]);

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
      const inSearch = e.target instanceof HTMLInputElement && e.target.type === "search";
      const typing =
        e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
      // From the search box, Enter steps through matches as in a browser's find bar.
      if (inSearch && e.key === "Enter") {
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
              {position >= 0 ? (
                <>
                  <span className="word">Match </span>
                  {position + 1} of {matches.length}
                </>
              ) : (
                `${matches.length} ${matches.length === 1 ? "match" : "matches"}`
              )}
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
          <span className="word">
            Page {visible} of {doc.page_count}
          </span>
          <span className="short">
            p. {visible}/{doc.page_count}
          </span>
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
          <button
            className="close"
            title="Close this side"
            aria-label="Close this side"
            onClick={onClose}
          >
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
        className={`sheets tool-${tool}${holding ? ` holding-${holding}` : ""}`}
        ref={sheets}
        onScroll={onScroll}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onLostPointerCapture={() => setHolding(undefined)}
        onPointerCancel={() => setDraft(undefined)}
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
              tall={h / w}
              pixels={pixels}
              selected={boxesOn(i + 1)}
              onNear={load}
              marks={byPage.get(i + 1)}
              writing={writing?.page === i + 1 ? writing : undefined}
              onWritten={written}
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
  /** Height to width. */
  tall: number;
  /** How wide to draw it. */
  pixels: number;
  /** Selected lines. */
  selected?: Box[];
  /** Called when the page is about to be seen. */
  onNear: (page: number) => void;
  marks?: Mark[];
  /** Text being written on this page. */
  writing?: Mark;
  onWritten: (text: string) => void;
}

/** One page. Draws itself only while near the visible part of the document. */
const Sheet = memo(function Sheet(props: SheetProps) {
  const { doc, page, query, typing, tall, pixels, selected, onNear } = props;
  const { marks = [], writing, onWritten } = props;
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
    if (near) onNear(page);
  }, [near, page, onNear]);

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
    <div className="sheet" data-page={page} ref={box} style={{ aspectRatio: `1 / ${tall}` }}>
      {image && <img src={image} alt={`Page ${page}`} draggable={false} />}
      {error && <p className="problem">{error}</p>}
      <Marks marks={marks} tall={tall} writing={writing} onWritten={onWritten} />
      {image && hits?.areas.map((area, i) => <span key={i} className="hit" style={place(area)} />)}
      {selected?.map((area, i) => (
        <span key={i} className="selected" style={place(area)} />
      ))}
    </div>
  );
});
