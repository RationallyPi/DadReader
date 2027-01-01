import { useEffect, useState } from "react";
import * as engine from "./engine";
import type { Doc, DocInfo, Extract, Results as Found } from "./engine";
import { nameOf } from "./paths";

const DOCS_AT_ONCE = 30;
const EXTRACTS_PER_DOC = 3;

export const count = (n: number, noun: string) =>
  `${n.toLocaleString()} ${noun}${n === 1 ? "" : "s"}`;

interface Opening {
  query: string;
  /** The document and page being read. */
  openDoc?: number;
  openPage?: number;
  onOpen: (doc: Doc, page: number) => void;
  onMenu: (docs: DocInfo[]) => void;
}

interface Props extends Opening {
  folder: string;
  results: Found;
  onSearchAll: () => void;
}

export function Results({ folder, results, onSearchAll, ...opening }: Props) {
  const { same_page, across_pages } = results;
  const pages = same_page.reduce((n, d) => n + d.pages.length, 0);
  if (same_page.length + across_pages.length === 0) {
    return (
      <>
        <p className="summary">
          Nothing found for “{opening.query.trim()}”{folder && ` in ${nameOf(folder)}`}.
        </p>
        {folder && <button onClick={onSearchAll}>Search all papers</button>}
      </>
    );
  }
  return (
    <>
      <p className="summary">
        {count(pages, "page")} in {count(same_page.length, "paper")}
      </p>
      <Docs docs={same_page} {...opening} />
      {across_pages.length > 0 && (
        <>
          <h2>Words found, but on different pages</h2>
          <Docs docs={across_pages} {...opening} />
        </>
      )}
    </>
  );
}

function Docs({ docs, ...opening }: { docs: Doc[] } & Opening) {
  const [shown, setShown] = useState(DOCS_AT_ONCE);
  return (
    <>
      {docs.slice(0, shown).map((doc) => (
        <DocCard key={doc.id} doc={doc} {...opening} />
      ))}
      {docs.length > shown && (
        <button className="more" onClick={() => setShown(shown + DOCS_AT_ONCE)}>
          Show more ({(docs.length - shown).toLocaleString()} left)
        </button>
      )}
    </>
  );
}

/** The best page and the first few others, in reading order. */
function fewPages(doc: Doc) {
  const others = doc.pages.filter((p) => p !== doc.best_page);
  return [doc.best_page, ...others.slice(0, EXTRACTS_PER_DOC - 1)].sort((a, b) => a - b);
}

function DocCard({ doc, query, openDoc, openPage, onOpen, onMenu }: { doc: Doc } & Opening) {
  const [all, setAll] = useState(false);
  const [extracts, setExtracts] = useState<Extract[]>([]);
  useEffect(() => {
    let current = true;
    const pages = all ? doc.pages : fewPages(doc);
    engine.extracts(doc.id, pages, query).then(
      (e) => current && setExtracts(e),
      () => {},
    );
    return () => {
      current = false;
    };
  }, [doc, query, all]);
  const hidden = doc.pages.length - EXTRACTS_PER_DOC;

  return (
    <article onContextMenu={() => onMenu([doc])}>
      <h3>{doc.name}</h3>
      <p className="meta">
        {count(doc.pages.length, "matching page")} of {doc.page_count.toLocaleString()}
        {doc.folder && ` · ${nameOf(doc.folder)}`}
      </p>
      <ol>
        {extracts.map((e) => (
          <li key={e.page}>
            <button
              className="extract"
              aria-current={openDoc === doc.id && openPage === e.page}
              onClick={() => onOpen(doc, e.page)}
            >
              <span className="page">p. {e.page}</span>
              <span>
                {e.parts.map((p, i) => (p.hit ? <mark key={i}>{p.text}</mark> : p.text))}
              </span>
            </button>
          </li>
        ))}
      </ol>
      {hidden > 0 && !all && (
        <button className="more" onClick={() => setAll(true)}>
          Show {count(hidden, "more page")}
        </button>
      )}
    </article>
  );
}
