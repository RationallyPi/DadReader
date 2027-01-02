import { useCallback, useEffect, useRef, useState, type TextareaHTMLAttributes } from "react";
import * as engine from "./engine";
import type { Clip, Note, NotePaper } from "./engine";

const SAVE_AFTER_MS = 300;
/** More papers than this start folded away. */
const FEW_PAPERS = 4;

export const UNTITLED = "Untitled";
export const titleOf = (note: Note) => note.title.trim() || UNTITLED;
/** Tells notes without a title apart. */
const beginning = (note: Note) =>
  note.body.trim().split("\n")[0] || note.clips[0]?.passage || note.papers[0]?.name || "";
/** One line for a menu. */
export function labelOf(note: Note) {
  const start = note.title.trim() ? "" : beginning(note);
  const all = start ? `${UNTITLED}: ${start}` : titleOf(note);
  return all.length > 60 ? `${all.slice(0, 59).trimEnd()}…` : all;
}

const day = (seconds: number) =>
  new Date(seconds * 1000).toLocaleDateString(undefined, { dateStyle: "medium" });
const count = (n: number, one: string) => `${n.toLocaleString()} ${one}${n === 1 ? "" : "s"}`;
const pagesOf = ({ page, last_page }: Clip) =>
  last_page > page ? `pp. ${page}–${last_page}` : `p. ${page}`;

const drafts = new Set<() => Promise<void>>();
/** Saves everything that was typed and isn't saved yet. */
export const saveDrafts = () => Promise.all([...drafts].map((save) => save()));

/** Text that saves itself shortly after typing, and when it goes away. */
function useDraft<T>(
  initial: T,
  save: (value: T) => Promise<void>,
  onError: (message: string) => void,
) {
  const [value, setValue] = useState(initial);
  const draft = useRef(initial);
  const dirty = useRef(false);
  const timer = useRef(0);
  const latest = useRef({ save, onError });
  latest.current = { save, onError };

  const flush = useCallback(async () => {
    window.clearTimeout(timer.current);
    if (!dirty.current) return;
    dirty.current = false;
    try {
      await latest.current.save(draft.current);
    } catch (e) {
      dirty.current = true;
      latest.current.onError(String(e));
    }
  }, []);
  const write = (next: T) => {
    draft.current = next;
    dirty.current = true;
    setValue(next);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void flush(), SAVE_AFTER_MS);
  };
  useEffect(() => {
    drafts.add(flush);
    const leave = () => void flush();
    window.addEventListener("blur", leave);
    return () => {
      drafts.delete(flush);
      window.removeEventListener("blur", leave);
      leave();
    };
  }, [flush]);
  return [value, write] as const;
}

/** A text box as tall as its text. */
function Grow({ value, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <div className="grow" data-value={value}>
      <textarea rows={1} value={value} {...rest} />
    </div>
  );
}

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
    const all = [
      titleOf(n),
      n.body,
      ...n.papers.map((p) => p.name),
      ...n.clips.flatMap((c) => [c.passage, c.comment]),
    ];
    const text = all.join("\n").toLowerCase();
    return words.every((w) => text.includes(w));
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
              {beginning(n) && <span className="meta one-line">{beginning(n)}</span>}
              <span className="meta">
                {day(n.changed_at)}
                {n.papers.length > 0 && ` · ${count(n.papers.length, "paper")}`}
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
  onSaved: (id: number, title: string, body: string) => void;
  /** Shows a paper next to the note, at a passage if one is given. */
  onShow: (paper: NotePaper, clip?: Clip) => void;
  onRemovePaper: (paper: NotePaper) => void;
  onRemoveClip: (clip: Clip) => void;
  /** Something else about the note was saved. */
  onChanged: () => void;
  onDelete: () => void;
  onError: (message: string) => void;
}

/** One note: its papers, your own words, and the passages collected in it. */
export function NoteEditor(props: EditorProps) {
  const { note, onSaved, onShow, onRemovePaper, onRemoveClip, onChanged, onDelete, onError } =
    props;
  const [{ title, body }, write] = useDraft(
    { title: note.title, body: note.body },
    async (next) => {
      await engine.saveNote(note.id, next.title, next.body);
      onSaved(note.id, next.title, next.body);
    },
    onError,
  );
  const box = useRef<HTMLDivElement>(null);
  const [folded, setFolded] = useState(note.papers.length > FEW_PAPERS);

  useEffect(() => {
    const area = box.current!.querySelector("textarea")!;
    area.focus({ preventScroll: true });
    area.setSelectionRange(area.value.length, area.value.length);
  }, []);
  // A passage that was just added comes into view.
  const clips = useRef(note.clips.length);
  useEffect(() => {
    if (note.clips.length > clips.current) {
      box.current!.querySelector(".clip:last-of-type")?.scrollIntoView({ block: "nearest" });
    }
    clips.current = note.clips.length;
  }, [note.clips.length]);

  const used = new Set(note.clips.map((c) => c.paper));
  const paperOf = (clip: Clip) => note.papers.find((p) => p.paper === clip.paper);
  return (
    <section className="note" aria-label="Note">
      <div className="toolbar">
        <input
          type="text"
          className="title"
          placeholder={UNTITLED}
          aria-label="Title"
          value={title}
          onChange={(e) => write({ title: e.target.value, body })}
        />
        <button onClick={onDelete}>Delete</button>
      </div>
      <div className="writing" ref={box}>
        {note.papers.length > 0 && (
          <div className="sources">
            <button
              className="plain heading"
              aria-expanded={!folded}
              onClick={() => setFolded(!folded)}
            >
              {folded ? "›" : "⌄"} {count(note.papers.length, "paper")}
            </button>
            {!folded && (
              <ul>
                {note.papers.map((p) => (
                  <li key={p.paper}>
                    <button
                      className="plain"
                      disabled={p.doc === null}
                      title={p.doc === null ? "No longer in your library" : `Open ${p.name}`}
                      onClick={() => onShow(p)}
                    >
                      {p.name}
                    </button>
                    {!used.has(p.paper) && (
                      <button
                        className="plain"
                        title="Take this paper off the note"
                        aria-label={`Take ${p.name} off the note`}
                        onClick={() => onRemovePaper(p)}
                      >
                        ×
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        <Grow
          className="body"
          placeholder="Write here. It saves by itself."
          aria-label="Note text"
          value={body}
          onChange={(e) => write({ title, body: e.target.value })}
        />
        {note.clips.map((clip) => (
          <ClipCard
            key={clip.id}
            clip={clip}
            onShow={() => {
              const paper = paperOf(clip);
              if (paper) onShow(paper, clip);
            }}
            onRemove={() => onRemoveClip(clip)}
            onChanged={onChanged}
            onError={onError}
          />
        ))}
      </div>
    </section>
  );
}

interface ClipProps {
  clip: Clip;
  onShow: () => void;
  onRemove: () => void;
  onChanged: () => void;
  onError: (message: string) => void;
}

function ClipCard({ clip, onShow, onRemove, onChanged, onError }: ClipProps) {
  const [comment, write] = useDraft(
    clip.comment,
    async (next) => {
      await engine.saveComment(clip.id, next);
      onChanged();
    },
    onError,
  );
  const gone = clip.doc === null;
  return (
    <article className="clip">
      <blockquote>{clip.passage}</blockquote>
      <div className="source">
        <button
          className="plain"
          disabled={gone}
          title={gone ? "No longer in your library" : "Show this in the paper"}
          onClick={onShow}
        >
          {clip.name}
        </button>
        <span className="meta">
          {pagesOf(clip)} · added {day(clip.added_at)}
        </span>
        <button
          className="plain remove"
          title="Remove this passage"
          aria-label="Remove this passage"
          onClick={onRemove}
        >
          ×
        </button>
      </div>
      <Grow
        placeholder="Add a comment"
        aria-label="Comment"
        value={comment}
        onChange={(e) => write(e.target.value)}
      />
    </article>
  );
}
