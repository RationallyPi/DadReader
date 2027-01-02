import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import * as engine from "./engine";
import type { Note } from "./engine";

const SAVE_AFTER_MS = 300;

export const titleOf = (note: Note) =>
  note.title.trim() || note.body.trim().split("\n")[0]!.slice(0, 80) || "New note";
const day = (seconds: number) =>
  new Date(seconds * 1000).toLocaleDateString(undefined, { dateStyle: "medium" });

interface ListProps {
  notes: Note[];
  query: string;
  open?: number;
  onOpen: (note: Note) => void;
  onNew: () => void;
  onMenu: (note: Note) => void;
}

/** The notes that have every word of the search. */
export function NoteList({ notes, query, open, onOpen, onNew, onMenu }: ListProps) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = notes.filter((n) => {
    const all = `${n.title}\n${n.body}\n${n.doc_name ?? ""}`.toLowerCase();
    return words.every((w) => all.includes(w));
  });
  return (
    <>
      <nav className="crumbs">
        <button className="plain" aria-current>
          Notes
        </button>
        <span className="gap" />
        <button className="plain" title="New note" aria-label="New note" onClick={onNew}>
          +
        </button>
      </nav>
      {shown.length === 0 && (
        <p className="summary">
          {words.length > 0
            ? "No notes have those words."
            : "No notes yet. Press + for a new one, or right-click a paper and choose Open in notes."}
        </p>
      )}
      <ul className="papers">
        {shown.map((n) => (
          <li key={n.id}>
            <button
              aria-current={open === n.id}
              onClick={() => onOpen(n)}
              onContextMenu={(e) => {
                e.preventDefault();
                onMenu(n);
              }}
            >
              <span>{titleOf(n)}</span>
              <span className="meta">
                {day(n.changed_at)}
                {n.doc_name && n.doc_name !== n.title && ` · ${n.doc_name}`}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

interface EditorProps {
  note: Note;
  /** Start at the end, where a passage was just added. */
  atEnd: boolean;
  /** Filled with a way to save right now. */
  flush: RefObject<() => Promise<void>>;
  onSaved: (id: number, title: string, body: string) => void;
  /** Given when the note is about a paper that isn't shown next to it. */
  onShowPaper?: () => void;
  onDelete: () => void;
  onError: (message: string) => void;
}

/** Saves by itself while you write. */
export function NoteEditor(props: EditorProps) {
  const { note, atEnd, flush, onSaved, onShowPaper, onDelete, onError } = props;
  const [title, setTitle] = useState(note.title);
  const [body, setBody] = useState(note.body);
  const area = useRef<HTMLTextAreaElement>(null);
  const draft = useRef({ title, body });
  const saved = useRef({ title, body });
  const timer = useRef(0);

  const save = useCallback(async () => {
    window.clearTimeout(timer.current);
    const { title, body } = draft.current;
    if (title === saved.current.title && body === saved.current.body) return;
    const before = saved.current;
    saved.current = { title, body };
    try {
      await engine.saveNote(note.id, title, body);
      onSaved(note.id, title, body);
    } catch (e) {
      saved.current = before;
      onError(String(e));
    }
  }, [note.id, onSaved, onError]);
  const write = (next: { title: string; body: string }) => {
    draft.current = next;
    setTitle(next.title);
    setBody(next.body);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void save(), SAVE_AFTER_MS);
  };

  useEffect(() => {
    flush.current = save;
    const leave = () => void save();
    window.addEventListener("blur", leave);
    return () => {
      window.removeEventListener("blur", leave);
      flush.current = async () => {};
      leave();
    };
  }, [flush, save]);

  useEffect(() => {
    const el = area.current!;
    el.focus({ preventScroll: true });
    el.setSelectionRange(el.value.length, el.value.length);
    if (atEnd) el.scrollTop = el.scrollHeight;
  }, [atEnd]);

  return (
    <section className="note" aria-label="Note">
      <div className="toolbar">
        <input
          type="text"
          className="title"
          placeholder="Title"
          aria-label="Title"
          value={title}
          onChange={(e) => write({ title: e.target.value, body })}
        />
        {onShowPaper && <button onClick={onShowPaper}>Show paper</button>}
        <button onClick={onDelete}>Delete</button>
      </div>
      <textarea
        ref={area}
        placeholder="Write here. It saves by itself."
        aria-label="Note text"
        value={body}
        onChange={(e) => write({ title, body: e.target.value })}
      />
    </section>
  );
}
