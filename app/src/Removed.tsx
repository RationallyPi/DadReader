import type { Removed as Paper } from "./engine";

const KEPT_DAYS = 30;

interface Props {
  papers: Paper[];
  onRestore: (ids: number[]) => void;
}

/** Papers taken out of the library, until they are deleted for good. */
export function Removed({ papers, onRestore }: Props) {
  const left = (p: Paper) =>
    Math.max(0, Math.ceil(KEPT_DAYS - (Date.now() / 1000 - p.removed_at) / 86400));
  return (
    <>
      <p className="summary">
        Kept for {KEPT_DAYS} days, then deleted from DadReader. Your own files are never deleted.
      </p>
      {papers.length > 1 && (
        <button className="more" onClick={() => onRestore(papers.map((p) => p.id))}>
          Restore all
        </button>
      )}
      <ul className="papers">
        {papers.map((p) => (
          <li key={p.id} className="removed-paper">
            <span>
              {p.name}
              <span className="meta">
                {left(p)} {left(p) === 1 ? "day" : "days"} left{p.folder && ` · ${p.folder}`}
              </span>
            </span>
            <button onClick={() => onRestore([p.id])}>Restore</button>
          </li>
        ))}
      </ul>
    </>
  );
}
