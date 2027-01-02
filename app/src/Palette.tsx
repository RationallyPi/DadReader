import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  CloseIcon,
  EraserIcon,
  HighlightIcon,
  PenIcon,
  PointerIcon,
  RedoIcon,
  StrikeIcon,
  TextIcon,
  TurnIcon,
  UnderlineIcon,
  UndoIcon,
} from "./Icons";
import { COLORS, useSteps, type Tool } from "./marking";

const TOOLS = [
  { tool: "select", title: "Select text", Icon: PointerIcon },
  { tool: "highlight", title: "Highlight: drag over words", Icon: HighlightIcon },
  { tool: "underline", title: "Underline: drag over words", Icon: UnderlineIcon },
  { tool: "strike", title: "Strike out: drag over words", Icon: StrikeIcon },
  { tool: "pen", title: "Pen: draw anywhere", Icon: PenIcon },
  { tool: "text", title: "Text: click where to write", Icon: TextIcon },
  { tool: "eraser", title: "Eraser: click or drag over marks", Icon: EraserIcon },
] as const;
const GAP = 8;
const SIZE = { start: 1.3, min: 0.8, max: 2.2 };

interface Props {
  tool: Tool;
  color: string;
  /** The paper that undo works on. */
  doc?: number;
  onTool: (tool: Tool) => void;
  onColor: (color: string) => void;
  onUndo: () => void;
  onRedo: () => void;
  onClose: () => void;
}

interface Place {
  x: number;
  y: number;
  /** 1 is the smallest. */
  size: number;
  flat: boolean;
}

/** Upright at the right of the papers, or flat in the middle above them. */
function spot(flat: boolean, length = 0) {
  const { left, right } = document.querySelector("main")!.getBoundingClientRect();
  return { x: flat ? (left + right - length) / 2 : right - 90, y: 110 };
}

function start(): Place {
  const normal = { ...spot(false), size: SIZE.start, flat: false };
  return { ...normal, ...JSON.parse(localStorage.getItem("marking-tools") ?? "{}") };
}

/** The marking tools. They float over the window, and can be moved, turned and resized. */
export function Palette(props: Props) {
  const { tool, color, doc, onTool, onColor, onUndo, onRedo, onClose } = props;
  const { canUndo, canRedo } = useSteps(doc);
  const [place, setPlace] = useState(start);
  const { x, y, size, flat } = place;
  const box = useRef<HTMLDivElement>(null);
  const grip = useRef({ x: 0, y: 0 });
  const held = useRef({ at: 0, length: 0, size: 0 });

  /** Keeps the tools inside the window, smaller if there is no other way. */
  const fit = useCallback(() => {
    const { offsetWidth, offsetHeight } = box.current!;
    const within = (n: number, room: number) => Math.round(Math.max(GAP, Math.min(room - GAP, n)));
    setPlace((old) => {
      const room = (old.flat ? window.innerWidth : window.innerHeight) - 2 * GAP;
      const length = old.flat ? offsetWidth : offsetHeight;
      const next = {
        ...old,
        x: within(old.x, window.innerWidth - offsetWidth),
        y: within(old.y, window.innerHeight - offsetHeight),
        size: length > room ? Math.max(0.5, (old.size * (room - 2)) / length) : old.size,
      };
      const same = next.x === old.x && next.y === old.y && next.size === old.size;
      return same ? old : next;
    });
  }, []);
  useLayoutEffect(fit, [fit, place]);
  useEffect(() => {
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [fit]);
  useEffect(() => localStorage.setItem("marking-tools", JSON.stringify(place)), [place]);

  return (
    <div
      ref={box}
      className={flat ? "palette flat" : "palette"}
      role="toolbar"
      aria-label="Marking tools"
      aria-orientation={flat ? "horizontal" : "vertical"}
      style={{ left: x, top: y, fontSize: 10 * size }}
    >
      <div
        className="grip"
        title="Drag to move"
        onPointerDown={(e) => {
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
          grip.current = { x: e.clientX - x, y: e.clientY - y };
        }}
        onPointerMove={(e) => {
          if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
          const { clientX, clientY } = e;
          setPlace({ ...place, x: clientX - grip.current.x, y: clientY - grip.current.y });
        }}
      />
      {TOOLS.map(({ tool: t, title, Icon }) => (
        <button
          key={t}
          className="icon"
          aria-pressed={t === tool}
          aria-label={title}
          title={title}
          onClick={() => onTool(t)}
        >
          <Icon />
        </button>
      ))}
      <hr />
      <div className="colors">
        {Object.entries(COLORS).map(([name, { pale, strong }]) => (
          <button
            key={name}
            aria-pressed={name === color}
            aria-label={name}
            title={name[0]!.toUpperCase() + name.slice(1)}
            style={{ background: pale, borderColor: strong }}
            onClick={() => onColor(name)}
          />
        ))}
      </div>
      <hr />
      <button className="icon" aria-label="Undo" title="Undo" disabled={!canUndo} onClick={onUndo}>
        <UndoIcon />
      </button>
      <button className="icon" aria-label="Redo" title="Redo" disabled={!canRedo} onClick={onRedo}>
        <RedoIcon />
      </button>
      <hr />
      <button
        className="icon"
        aria-label="Turn"
        title={flat ? "Turn upright" : "Lay flat"}
        onClick={() =>
          setPlace({ size, flat: !flat, ...spot(!flat, box.current!.offsetHeight * 1.08) })
        }
      >
        <TurnIcon />
      </button>
      <button className="icon" aria-label="Close" title="Close" onClick={onClose}>
        <CloseIcon />
      </button>
      <div
        className="resize"
        title="Drag to resize. Double-click for the normal size."
        onPointerDown={(e) => {
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
          const { offsetWidth, offsetHeight } = box.current!;
          held.current = {
            at: flat ? e.clientX : e.clientY,
            length: flat ? offsetWidth : offsetHeight,
            size,
          };
        }}
        onPointerMove={(e) => {
          if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
          const { at, length, size } = held.current;
          const room = (flat ? window.innerWidth : window.innerHeight) - 2 * GAP;
          const wanted = length + (flat ? e.clientX : e.clientY) - at;
          const next = (size * Math.min(wanted, room - 2)) / length;
          setPlace({ ...place, size: Math.max(SIZE.min, Math.min(SIZE.max, next)) });
        }}
        onDoubleClick={() => setPlace({ ...place, size: SIZE.start })}
      />
    </div>
  );
}
