import { useEffect, useRef, useState, type MouseEvent } from "react";
import * as engine from "./engine";
import type { DocInfo } from "./engine";

interface Props {
  folder: string;
  /** Goes up whenever the library changes. */
  version: number;
  openDoc?: number;
  onOpen: (doc: DocInfo) => void;
  onMenu: (docs: DocInfo[]) => void;
  onError: (message: string) => void;
}

/** Every paper in a folder, by name. */
export function Browse({ folder, version, openDoc, onOpen, onMenu, onError }: Props) {
  const [docs, setDocs] = useState<DocInfo[]>();
  const [picked, setPicked] = useState<ReadonlySet<number>>(new Set());
  const anchor = useRef(0);
  useEffect(() => {
    let current = true;
    engine.documents(folder).then(
      (d) => {
        if (!current) return;
        setDocs(d);
        setPicked(new Set());
      },
      (e) => current && onError(String(e)),
    );
    return () => {
      current = false;
    };
  }, [folder, version, onError]);

  if (!docs) return null;
  if (docs.length === 0) {
    return (
      <p className="summary">
        No papers here yet. Add PDFs while this folder is open, or right-click a paper and choose
        Move to.
      </p>
    );
  }

  const click = (e: MouseEvent, doc: DocInfo, i: number) => {
    if (e.shiftKey) {
      const [from, to] = [Math.min(anchor.current, i), Math.max(anchor.current, i)];
      setPicked(new Set(docs.slice(from, to + 1).map((d) => d.id)));
      return;
    }
    anchor.current = i;
    if (e.metaKey || e.ctrlKey) {
      const next = new Set(picked);
      if (!next.delete(doc.id)) next.add(doc.id);
      setPicked(next);
      return;
    }
    setPicked(new Set([doc.id]));
    onOpen(doc);
  };
  const menu = (e: MouseEvent, doc: DocInfo, i: number) => {
    e.preventDefault();
    if (picked.has(doc.id)) return onMenu(docs.filter((d) => picked.has(d.id)));
    anchor.current = i;
    setPicked(new Set([doc.id]));
    onMenu([doc]);
  };

  return (
    <>
      <p className="summary">
        {docs.length.toLocaleString()} {docs.length === 1 ? "paper" : "papers"}
        {picked.size > 1 && ` · ${picked.size.toLocaleString()} selected`}
      </p>
      <ul className="papers">
        {docs.map((doc, i) => (
          <li key={doc.id}>
            <button
              className={picked.has(doc.id) ? "picked" : undefined}
              aria-current={openDoc === doc.id}
              onClick={(e) => click(e, doc, i)}
              onContextMenu={(e) => menu(e, doc, i)}
            >
              <span>{doc.name}</span>
              <span className="meta">
                {doc.page_count.toLocaleString()} {doc.page_count === 1 ? "page" : "pages"}
                {doc.folder && doc.folder !== folder && ` · ${doc.folder.slice(folder ? folder.length + 1 : 0)}`}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}
