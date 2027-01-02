import { useEffect, useRef, useState } from "react";
import type { Mark } from "./engine";
import { colorsOf } from "./marking";

/** Left, top, right, bottom as fractions, to a place on the sheet. */
export const place = ([left, top, right, bottom]: number[]) => ({
  left: `${left! * 100}%`,
  top: `${top! * 100}%`,
  width: `${(right! - left!) * 100}%`,
  height: `${(bottom! - top!) * 100}%`,
});

const WIDE = 1000;
/** A smooth line through the points. */
function path(points: number[][], tall: number) {
  const at = points.map(([x, y]) => [x! * WIDE, y! * tall] as const);
  const [first] = at;
  if (!first) return "";
  let d = `M${first[0]} ${first[1]}`;
  at.forEach(([x, y], i) => {
    const next = at[i + 1] ?? [x, y];
    d += `Q${x} ${y} ${(x + next[0]) / 2} ${(y + next[1]) / 2}`;
  });
  return d;
}

interface Props {
  marks: Mark[];
  /** Height to width of the page. */
  tall: number;
  /** The text being written, which may not be in `marks` yet. */
  writing?: Mark;
  onWritten: (text: string) => void;
}

/** Everything drawn on one page. */
export function Marks({ marks, tall, writing, onWritten }: Props) {
  return (
    <>
      {marks.map((m, i) => {
        const { pale, strong } = colorsOf(m);
        const key = m.id || `new ${i}`;
        if (m.id && m.id === writing?.id) return null;
        if (m.kind === "pen") {
          return (
            <svg key={key} className="ink" viewBox={`0 0 ${WIDE} ${WIDE * tall}`}>
              <path d={path(m.shape, WIDE * tall)} stroke={strong} />
            </svg>
          );
        }
        if (m.kind === "text") {
          const [x, y] = m.shape[0]!;
          return (
            <span
              key={key}
              data-mark={m.id}
              className="written"
              style={{ left: `${x! * 100}%`, top: `${y! * 100}%`, color: strong }}
            >
              {m.text}
            </span>
          );
        }
        return m.shape.map((b, j) => (
          <span
            key={`${key} ${j}`}
            className={`on-${m.kind}`}
            style={{
              ...place(b),
              background: m.kind === "highlight" ? pale : undefined,
              color: strong,
            }}
          />
        ));
      })}
      {writing && (
        <Writing key={`${writing.id} ${writing.shape}`} mark={writing} onDone={onWritten} />
      )}
    </>
  );
}

function Writing({ mark, onDone }: { mark: Mark; onDone: (text: string) => void }) {
  const [text, setText] = useState(mark.text);
  const area = useRef<HTMLTextAreaElement>(null);
  // Focus after the press that put it here is over.
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const el = area.current!;
      el.focus({ preventScroll: true });
      el.setSelectionRange(el.value.length, el.value.length);
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  const [x, y] = mark.shape[0]!;
  return (
    <span
      className="written grow"
      data-value={text}
      style={{ left: `${x! * 100}%`, top: `${y! * 100}%`, color: colorsOf(mark).strong }}
      onPointerDown={(e) => e.stopPropagation()}
      onPointerUp={(e) => e.stopPropagation()}
    >
      <textarea
        ref={area}
        rows={1}
        aria-label="Text on the page"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => e.key === "Escape" && e.currentTarget.blur()}
        onBlur={() => onDone(text.trim())}
      />
    </span>
  );
}
