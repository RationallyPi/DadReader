/** A line between two parts of the window that can be dragged. */
export function Edge(props: { label: string; onDrag: (x: number) => void; onReset: () => void }) {
  return (
    <div
      className="edge"
      role="separator"
      aria-orientation="vertical"
      aria-label={props.label}
      onPointerDown={(e) => {
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) props.onDrag(e.clientX);
      }}
      onDoubleClick={props.onReset}
    />
  );
}
