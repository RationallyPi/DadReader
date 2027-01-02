// What the reader draws on top of pages: kept per paper, shared by every place that shows
// it, and with undo.
import { useEffect, useSyncExternalStore } from "react";
import * as engine from "./engine";
import type { Mark } from "./engine";
import type { Box } from "./select";

export type Tool = "select" | "highlight" | "underline" | "strike" | "pen" | "text" | "eraser";
/** Tools that mark the words dragged over. */
export const ON_WORDS: Tool[] = ["highlight", "underline", "strike"];

/** Pale for highlights, strong for lines and text. */
export const COLORS: Record<string, { pale: string; strong: string }> = {
  yellow: { pale: "#f7f26a", strong: "#b57f00" },
  green: { pale: "#a9ecb0", strong: "#1c7f3c" },
  blue: { pale: "#a8dcff", strong: "#1763c6" },
  pink: { pale: "#ffbfdd", strong: "#c2266f" },
  red: { pale: "#ffb9a8", strong: "#c8281c" },
};
export const colorsOf = (mark: Mark) => COLORS[mark.color] ?? COLORS.yellow!;

interface Change {
  doc: number;
  before?: Mark;
  after?: Mark;
}

const NONE: Mark[] = [];
const kept = new Map<number, Mark[]>();
const watchers = new Set<() => void>();
/** Each step is about one paper. */
let done: Change[][] = [];
let undone: Change[][] = [];

const tell = () => watchers.forEach((w) => w());
const watch = (w: () => void) => {
  watchers.add(w);
  return () => void watchers.delete(w);
};

// One at a time, so that answers can't overtake each other.
let last: Promise<unknown> = Promise.resolve();
function queue<T>(work: () => Promise<T>): Promise<T> {
  const next = last.then(work);
  last = next.catch(() => {});
  return next;
}

async function apply({ doc, before, after }: Change) {
  if (after) after.id = await engine.saveMark(doc, after);
  else if (before) await engine.removeMark(before.id);
  const gone = after?.id ?? before?.id;
  const rest = (kept.get(doc) ?? NONE).filter((m) => m.id !== gone);
  kept.set(doc, after ? [...rest, after].sort((a, b) => a.id - b.id) : rest);
}

export function useMarks(doc: number, onError: (message: string) => void) {
  useEffect(() => {
    queue(async () => {
      kept.set(doc, await engine.marks(doc));
      tell();
    }).catch((e) => onError(String(e)));
  }, [doc, onError]);
  return useSyncExternalStore(watch, () => kept.get(doc) ?? NONE);
}

/** Makes one step that can be undone. */
export function change(doc: number, changes: Omit<Change, "doc">[]) {
  return queue(async () => {
    const step = changes.map((c) => ({ doc, ...c }));
    for (const c of step) await apply(c);
    done = [...done, step];
    undone = undone.filter((s) => s[0]?.doc !== doc);
    tell();
  });
}

const latest = (steps: Change[][], doc?: number) => steps.findLast((s) => s[0]?.doc === doc);

/** Takes back the last step on a paper. */
export function undo(doc: number) {
  return queue(async () => {
    const step = latest(done, doc);
    if (!step) return;
    for (const { before, after } of step.toReversed()) {
      await apply({ doc, before: after, after: before });
    }
    done = done.filter((s) => s !== step);
    undone = [...undone, step];
    tell();
  });
}

export function redo(doc: number) {
  return queue(async () => {
    const step = latest(undone, doc);
    if (!step) return;
    for (const c of step) await apply(c);
    undone = undone.filter((s) => s !== step);
    done = [...done, step];
    tell();
  });
}

/** When another library is opened, its papers have other numbers. */
export function forgetSteps() {
  done = [];
  undone = [];
  tell();
}

export const useSteps = (doc?: number) => ({
  canUndo: useSyncExternalStore(watch, () => !!latest(done, doc)),
  canRedo: useSyncExternalStore(watch, () => !!latest(undone, doc)),
});

const EDGE = 0.002;
const inside = (a: number[], b: number[]) =>
  a[0]! >= b[0]! - EDGE && a[1]! >= b[1]! - EDGE && a[2]! <= b[2]! + EDGE && a[3]! <= b[3]! + EDGE;

/** Adds marks on words. Ones of the same kind that they cover are replaced. */
export function markWords(
  doc: number,
  kind: Tool,
  color: string,
  pieces: { page: number; text: string; boxes: Box[] }[],
) {
  const old = kept.get(doc) ?? NONE;
  const changes = pieces.flatMap(({ page, text, boxes }): Omit<Change, "doc">[] => {
    const covered = old.filter(
      (m) =>
        m.page === page && m.kind === kind && m.shape.every((a) => boxes.some((b) => inside(a, b))),
    );
    return [
      ...covered.map((before) => ({ before })),
      { after: { id: 0, page, kind, color, shape: boxes, text } },
    ];
  });
  return changes.length > 0 ? change(doc, changes) : Promise.resolve();
}

const REACH_PX = 6;
/** How far a point is from a line between two others. */
function distance([x, y]: number[], [ax, ay]: number[], [bx, by]: number[]) {
  const [dx, dy] = [bx! - ax!, by! - ay!];
  const length = dx * dx + dy * dy;
  const t = length ? Math.max(0, Math.min(1, ((x! - ax!) * dx + (y! - ay!) * dy) / length)) : 0;
  return Math.hypot(x! - ax! - t * dx, y! - ay! - t * dy);
}

/** The topmost mark at a place on screen. */
export function markAt(sheet: HTMLElement, marks: Mark[], clientX: number, clientY: number) {
  const page = sheet.getBoundingClientRect();
  const here = [clientX - page.left, clientY - page.top];
  const px = (p: number[]) => [p[0]! * page.width, p[1]! * page.height];
  const within = (left: number, top: number, right: number, bottom: number) =>
    here[0]! >= left - 2 && here[0]! <= right + 2 && here[1]! >= top - 2 && here[1]! <= bottom + 2;
  return marks.findLast((m) => {
    if (m.page !== Number(sheet.dataset.page)) return false;
    if (m.kind === "pen") {
      const points = m.shape.map(px);
      return points.some((p, i) => distance(here, points[i - 1] ?? p, p) < REACH_PX);
    }
    if (m.kind === "text") {
      const el = sheet.querySelector(`[data-mark="${m.id}"]`)?.getBoundingClientRect();
      if (!el) return false;
      const [x, y] = [el.left - page.left, el.top - page.top];
      return within(x, y, x + el.width, y + el.height);
    }
    return m.shape.some((b) => {
      const [left, top] = px(b);
      const [right, bottom] = px(b.slice(2));
      return within(left!, top!, right!, bottom!);
    });
  });
}
