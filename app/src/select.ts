// Selecting the text of drawn pages.
//
// Pages are pictures, so the selection is kept as positions in each page's text, and
// drawn over the picture from where the letters are printed.
import { useCallback, useRef, useState, type RefObject } from "react";
import * as engine from "./engine";
import type { Passage } from "./engine";

/** Left, top, right, bottom, as fractions of the page. */
export type Box = [number, number, number, number];

interface Line {
  from: number;
  /** One past its last letter. */
  to: number;
  box: Box;
  /** Lines of one paragraph share a number. */
  block: number;
  /** Left and right of the whole paragraph. */
  sides: [number, number];
}
interface Letters {
  chars: string[];
  boxes: Box[];
  lines: Line[];
}
interface Spot {
  page: number;
  index: number;
}
/** Selected text of one page and where it is printed. */
export interface Piece extends Passage {
  boxes: Box[];
}
interface Range {
  anchor: Spot;
  focus: Spot;
}
export type Unit = "letter" | "word" | "paragraph";

const SLACK_PX = 3;
const UNIT = 10_000;
const join = (a: Box, b: Box): Box => [
  Math.min(a[0], b[0]),
  Math.min(a[1], b[1]),
  Math.max(a[2], b[2]),
  Math.max(a[3], b[3]),
];

function arrange({ text, areas }: engine.PageText): Letters {
  const chars = Array.from(text);
  const boxes = areas.map((a) => a.map((n) => n / UNIT) as Box);
  const lines: Line[] = [];
  let [from, block] = [0, 0];
  chars.forEach((c, i) => {
    if (c !== "\n") return;
    if (i === from) block++;
    const box = boxes.slice(from, i).filter((b) => b[2] > b[0]);
    if (box.length > 0) {
      const line = box.reduce(join);
      lines.push({ from, to: i, box: line, block, sides: [line[0], line[2]] });
    }
    from = i + 1;
  });
  const blocks = new Map<number, [number, number]>();
  for (const { block, sides } of lines) {
    const [left, right] = blocks.get(block) ?? sides;
    blocks.set(block, [Math.min(left, sides[0]), Math.max(right, sides[1])]);
  }
  for (const line of lines) line.sides = blocks.get(line.block)!;
  return { chars, boxes, lines };
}

/** The closest line to a place on a sheet, and how far away it is in pixels. */
function closest({ lines }: Letters, x: number, y: number, width: number, height: number) {
  let best: { line: Line; away: number; rank: number } | undefined;
  for (const line of lines) {
    const [left, top, right, bottom] = line.box;
    const across = Math.max(left - x, 0, x - right) * width;
    const down = Math.max(top - y, 0, y - bottom) * height;
    const away = Math.hypot(across, down);
    // Beside a short line, but within its paragraph, still means that line.
    const [start, end] = line.sides;
    const beside = Math.max(start - x, 0, x - end) * width;
    // The boxes of neighbouring lines can overlap: then the middle decides.
    const rank = Math.hypot(beside, down * 2) + Math.abs((top + bottom) / 2 - y);
    if (!best || rank < best.rank) best = { line, away, rank };
  }
  return best;
}

/** The sheet at a height on screen, or the one above if it is between two. */
export function sheetAt(pane: HTMLElement, clientY: number) {
  let sheet: HTMLElement | undefined;
  for (const el of pane.children) {
    if (sheet && el.getBoundingClientRect().top > clientY) break;
    sheet = el as HTMLElement;
  }
  return sheet;
}

/** One box for each line of a part of a page. */
function outline(letters: Letters, [from, to]: [number, number]): Box[] {
  return letters.lines.flatMap((line) => {
    if (line.to <= from || line.from >= to) return [];
    const some = letters.boxes
      .slice(Math.max(line.from, from), Math.min(line.to, to))
      .filter((b) => b[2] > b[0]);
    if (some.length === 0) return [];
    const [left, , right] = some.reduce(join);
    return [[left, line.box[1], right, line.box[3]] as Box];
  });
}

const before = (a: Spot, b: Spot) => a.page < b.page || (a.page === b.page && a.index < b.index);
const ordered = ({ anchor, focus }: Range) =>
  before(focus, anchor) ? ([focus, anchor] as const) : ([anchor, focus] as const);
/** Which letters of a page are in the range. */
function part(range: Range, page: number, letters: Letters): [number, number] | undefined {
  const [start, end] = ordered(range);
  if (page < start.page || page > end.page) return;
  const from = page === start.page ? start.index : 0;
  const to = page === end.page ? end.index : letters.chars.length;
  return to > from ? [from, to] : undefined;
}

export function useSelection(pane: RefObject<HTMLDivElement | null>, doc: number) {
  const pages = useRef(new Map<number, Promise<Letters>>());
  const ready = useRef(new Map<number, Letters>());
  const [range, setRange] = useState<Range>();
  const now = useRef<Range>(undefined);
  const set = useCallback((next: Range | undefined) => {
    const empty =
      !next || (next.anchor.page === next.focus.page && next.anchor.index === next.focus.index);
    now.current = next;
    setRange(empty ? undefined : next);
  }, []);

  /** Gets the text of a page, once. */
  const load = useCallback(
    (page: number) => {
      let letters = pages.current.get(page);
      if (!letters) {
        letters = engine.pageText(doc, page).then(arrange);
        letters.then(
          (l) => ready.current.set(page, l),
          () => pages.current.delete(page),
        );
        pages.current.set(page, letters);
      }
      return letters;
    },
    [doc],
  );

  /** The letter at a place on screen, and whether that place is on printed words. */
  const at = useCallback(
    (clientX: number, clientY: number) => {
      const sheet = sheetAt(pane.current!, clientY);
      const page = Number(sheet?.dataset.page);
      const letters = ready.current.get(page);
      if (!sheet || !letters) return;
      const box = sheet.getBoundingClientRect();
      const [x, y] = [(clientX - box.left) / box.width, (clientY - box.top) / box.height];
      const found = closest(letters, x, y, box.width, box.height);
      if (!found) return;
      const { from, to } = found.line;
      let index = from;
      while (index < to) {
        const [left, , right] = letters.boxes[index]!;
        if (right > left && (left + right) / 2 > x) break;
        index++;
      }
      return { spot: { page, index }, onWords: found.away <= SLACK_PX };
    },
    [pane],
  );

  const start = useCallback(
    (spot: Spot, unit: Unit) => {
      const letters = ready.current.get(spot.page);
      if (unit === "letter" || !letters) return set({ anchor: spot, focus: spot });
      let [from, to] = [spot.index, spot.index];
      if (unit === "word") {
        const inWord = (i: number) => /[\p{L}\p{N}\p{M}'’-]/u.test(letters.chars[i] ?? "");
        while (inWord(from - 1)) from--;
        while (inWord(to)) to++;
      } else {
        const on = letters.lines.find((l) => spot.index >= l.from && spot.index <= l.to);
        const block = letters.lines.filter((l) => l.block === on?.block);
        if (block.length > 0) [from, to] = [block[0]!.from, block.at(-1)!.to];
      }
      set({ anchor: { page: spot.page, index: from }, focus: { page: spot.page, index: to } });
    },
    [set],
  );
  const extend = useCallback(
    (spot: Spot) => now.current && set({ anchor: now.current.anchor, focus: spot }),
    [set],
  );
  const clear = useCallback(() => set(undefined), [set]);

  /** What to draw over a page. */
  const boxesOn = (page: number): Box[] | undefined => {
    const letters = range && ready.current.get(page);
    const within = letters && part(range, page, letters);
    return within && outline(letters, within);
  };

  /** The selected text, page by page. */
  const passages = useCallback(async (): Promise<Piece[]> => {
    const range = now.current;
    if (!range) return [];
    const [start, end] = ordered(range);
    const out: Piece[] = [];
    for (let page = start.page; page <= end.page; page++) {
      const letters = await load(page);
      const within = part(range, page, letters);
      if (!within) continue;
      const text = letters.chars.slice(...within).join("");
      if (text.trim()) out.push({ page, text, boxes: outline(letters, within) });
    }
    return out;
  }, [load]);

  /** Whether a page that is on screen has no words, as in a scan. */
  const wordless = useCallback((page: number) => ready.current.get(page)?.lines.length === 0, []);

  return { selected: !!range, load, at, start, extend, clear, boxesOn, passages, wordless };
}
