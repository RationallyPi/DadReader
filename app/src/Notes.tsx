import { useCallback, useEffect, useRef, useState, type TextareaHTMLAttributes } from "react";
import * as engine from "./engine";
import type { Clip, Note, NotePaper } from "./engine";
import { NameBox } from "./Folders";
import { FolderIcon } from "./Icons";
import { clipMenu, noteMenu, popup } from "./menu";

const SAVE_AFTER_MS = 300;
/** More papers than this start folded away. */
const FEW_PAPERS = 12;
/** Hues that are easy to tell apart. */
const HUES = [160, 30, 260, 85, 340, 215, 125, 300, 0, 55];
/** A colour for each paper in a note. After the first ten they get closer together. */
function inkOf(color: number) {
  const hue = HUES[color % HUES.length]!;
  const round = Math.floor(color / HUES.length);
  return `oklch(${round % 2 ? 0.5 : 0.7} 0.15 ${hue + 15 * Math.ceil(round / 2)})`;
}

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
  onOpen: (note: Note) => void;
  onNew: (folder: string) => void;
  onMove: (note: Note, folder: string) => void;
  onRename: (from: string, to: string) => void;
  onDelete: (note: Note) => void;
  onError: (message: string) => void;
}

const FOLDED = "folded-notes";

/** All notes by folder. Ones without a folder come last. */
export function NoteList(props: ListProps) {
  const { notes, onOpen, onNew, onMove, onRename, onDelete, onError } = props;
  const [query, setQuery] = useState("");
  const [folded, setFolded] = useState<string[]>(() =>
    JSON.parse(localStorage.getItem(FOLDED) ?? "[]"),
  );
  useEffect(() => localStorage.setItem(FOLDED, JSON.stringify(folded)), [folded]);
  /** A folder that is being named: a new one for a note, or one that exists. */
  const [naming, setNaming] = useState<Note | string>();

  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = notes.filter((n) => {
    const all = [
      titleOf(n),
      n.body,
      n.folder,
      ...n.papers.map((p) => p.name),
      ...n.clips.flatMap((c) => [c.passage, c.comment]),
    ];
    const text = all.join("\n").toLowerCase();
    return words.every((w) => text.includes(w));
  });
  const names = (some: Note[]) =>
    [...new Set(some.map((n) => n.folder).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const folders = names(notes);
  const fail = (e: unknown) => onError(String(e));
  const named = (name: string) => {
    setNaming(undefined);
    if (!name.trim() || naming === undefined) return;
    if (typeof naming === "string") onRename(naming, name);
    else onMove(naming, name);
  };

  const list = (some: Note[]) => (
    <ul className="papers">
      {some.map((n) => (
        <li key={n.id}>
          <button
            onClick={() => onOpen(n)}
            onContextMenu={(e) => {
              e.preventDefault();
              noteMenu({
                note: n,
                folders,
                onMove: (folder) => onMove(n, folder),
                onNewFolder: () => setNaming(n),
                onDelete: () => onDelete(n),
              }).catch(fail);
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
  );
  return (
    <>
      <div className="where">
        <input
          type="search"
          spellCheck={false}
          placeholder="Search your notes"
          aria-label="Search your notes"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      <div className="list">
        <nav className="crumbs">
          <span className="heading">Notes</span>
          <span className="gap" />
          <button
            className="plain"
            title="New note"
            aria-label="New note"
            onClick={() => onNew("")}
          >
            +
          </button>
        </nav>
        {shown.length === 0 && (
          <p className="summary">
            {words.length > 0
              ? "No notes have those words."
              : "No notes yet. Press + for a new one, or select text in a paper, right-click and choose Add to note."}
          </p>
        )}
        {typeof naming === "object" && <NameBox start="" onDone={named} />}
        {names(shown).map((folder) => {
          const inside = shown.filter((n) => n.folder === folder);
          const open = words.length > 0 || !folded.includes(folder);
          return (
            <section key={folder}>
              {naming === folder ? (
                <NameBox start={folder} onDone={named} />
              ) : (
                <div className="note-folder">
                  <button
                    className="folder"
                    aria-expanded={open}
                    onClick={() =>
                      setFolded(open ? [...folded, folder] : folded.filter((f) => f !== folder))
                    }
                    onContextMenu={(e) => {
                      e.preventDefault();
                      popup([{ text: "Rename folder", action: () => setNaming(folder) }]).catch(
                        fail,
                      );
                    }}
                  >
                    <FolderIcon />
                    <span className="name">{folder}</span>
                    <span className="count">
                      {inside.length} {open ? "⌄" : "›"}
                    </span>
                  </button>
                  <button
                    className="plain"
                    title={`New note in ${folder}`}
                    aria-label={`New note in ${folder}`}
                    onClick={() => onNew(folder)}
                  >
                    +
                  </button>
                </div>
              )}
              {open && list(inside)}
            </section>
          );
        })}
        {list(shown.filter((n) => !n.folder))}
      </div>
    </>
  );
}

interface EditorProps {
  note: Note;
  onSaved: (id: number, title: string, body: string) => void;
  /** Back to the list. */
  onBack: () => void;
  /** Opens a paper, at a passage if one is given. */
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
  const { note, onSaved, onBack, onShow, onRemovePaper, onRemoveClip } = props;
  const { onChanged, onDelete, onError } = props;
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

  /** The paper whose passage is pointed at. */
  const [pointed, setPointed] = useState<string>();
  const used = new Set(note.clips.map((c) => c.paper));
  const paperOf = (clip: Clip) => note.papers.find((p) => p.paper === clip.paper);
  return (
    <section className="note" aria-label="Note">
      <div className="toolbar">
        <button className="plain" title="All notes" aria-label="All notes" onClick={onBack}>
          ‹
        </button>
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
                  <li key={p.paper} className={p.paper === pointed ? "pointed" : undefined}>
                    <button
                      className="plain"
                      disabled={p.doc === null}
                      title={p.doc === null ? "No longer in your library" : `Open ${p.name}`}
                      onClick={() => onShow(p)}
                    >
                      <span className="swatch" style={{ background: inkOf(p.color) }} />
                      <span className="one-line">{p.name}</span>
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
            ink={inkOf(paperOf(clip)?.color ?? 0)}
            onPoint={(on) => setPointed(on ? clip.paper : undefined)}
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
  /** The colour of its paper. */
  ink: string;
  onPoint: (on: boolean) => void;
  onShow: () => void;
  onRemove: () => void;
  onChanged: () => void;
  onError: (message: string) => void;
}

function ClipCard(props: ClipProps) {
  const { clip, ink, onPoint, onShow, onRemove, onChanged, onError } = props;
  const [comment, write] = useDraft(
    clip.comment,
    async (next) => {
      await engine.saveComment(clip.id, next);
      onChanged();
    },
    onError,
  );
  return (
    <article
      className="clip"
      onPointerEnter={() => onPoint(true)}
      onPointerLeave={() => onPoint(false)}
    >
      <blockquote
        style={{ borderColor: ink }}
        title={`${clip.name}\n${pagesOf(clip)} · added ${day(clip.added_at)}`}
        onContextMenu={(e) => {
          e.preventDefault();
          clipMenu(clip.doc !== null, onShow, onRemove).catch((e) => onError(String(e)));
        }}
      >
        {clip.passage}
      </blockquote>
      <Grow
        placeholder="Add a comment"
        aria-label="Comment"
        value={comment}
        onChange={(e) => write(e.target.value)}
      />
    </article>
  );
}
