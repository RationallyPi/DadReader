import { useEffect, useRef, useState, type PointerEvent } from "react";
import {
  EraserIcon,
  HighlightIcon,
  PenIcon,
  PointerIcon,
  RedoIcon,
  StrikeIcon,
  TextIcon,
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

function start(): { x: number; y: number } {
  const [x, y] = (localStorage.getItem("palette") ?? "").split(",").map(Number);
  return x && y
    ? { x, y }
    : { x: document.querySelector("main")!.getBoundingClientRect().right - 80, y: 110 };
}

/** The marking tools. Floats over the window; drag its top to move it. */
export function Palette(props: Props) {
  const { tool, color, doc, onTool, onColor, onUndo, onRedo, onClose } = props;
  const { canUndo, canRedo } = useSteps(doc);
  const [spot, setSpot] = useState(start);
  const box = useRef<HTMLDivElement>(null);
  const grip = useRef({ x: 0, y: 0 });

  const moveTo = (x: number, y: number) => {
    const { offsetWidth, offsetHeight } = box.current!;
    const within = (n: number, room: number) => Math.round(Math.max(GAP, Math.min(room - GAP, n)));
    setSpot({
      x: within(x, window.innerWidth - offsetWidth),
      y: within(y, window.innerHeight - offsetHeight),
    });
  };
  const latest = useRef(() => {});
  latest.current = () => moveTo(spot.x, spot.y);
  // Keeps it inside when the window gets smaller.
  useEffect(() => {
    const fit = () => latest.current();
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, []);
  useEffect(() => localStorage.setItem("palette", `${spot.x},${spot.y}`), [spot]);

  return (
    <div
      ref={box}
      className="palette"
      role="toolbar"
      aria-label="Marking tools"
      aria-orientation="vertical"
      style={{ left: spot.x, top: spot.y }}
    >
      <div
        className="grip"
        title="Drag to move"
        onPointerDown={(e: PointerEvent) => {
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
          grip.current = { x: e.clientX - spot.x, y: e.clientY - spot.y };
        }}
        onPointerMove={(e) => {
          if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
          moveTo(e.clientX - grip.current.x, e.clientY - grip.current.y);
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
      <button className="icon" aria-label="Close" title="Close" onClick={onClose}>
        ×
      </button>
    </div>
  );
}
