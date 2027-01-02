import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { ask, open } from "@tauri-apps/plugin-dialog";
import { useCallback, useEffect, useRef, useState, type PointerEvent } from "react";
import { Browse } from "./Browse";
import * as engine from "./engine";
import { Folders } from "./Folders";
import { childrenOf, nameOf } from "./paths";
import { LibraryIcon, NotesIcon, PanelIcon, SettingsIcon, SplitIcon, UpdateIcon } from "./Icons";
import { docMenu, pageMenu, popup } from "./menu";
import { NoteEditor, NoteList, titleOf } from "./Notes";
import { Reader } from "./Reader";
import { Removed } from "./Removed";
import { Results } from "./Results";
import { Settings } from "./Settings";
import { announce, papers, Toasts, type News, type Toast } from "./Toasts";
import type {
  Doc,
  DocInfo,
  Folder,
  Note,
  Passage,
  Progress,
  Removed as Gone,
  Results as Found,
  Stats,
} from "./engine";

/** Wait for a pause in typing before opening a paper, so they don't flash past. */
const OPEN_AFTER_MS = 250;
const PANEL = { start: 360, min: 260, max: 720 };

/** The page being read, and the search it came from. */
interface Reading {
  doc: Doc;
  page: number;
  query: string;
}

/** Two papers can be open side by side. */
type Side = 0 | 1;
type Readings = [Reading | undefined, Reading | undefined];
const other = (side: Side): Side => (side === 0 ? 1 : 0);

/** What the window is being used for. Switched at the bottom of the panel. */
type Workspace = "library" | "notes";
const WORKSPACES = [
  { name: "library", title: "Library", Icon: LibraryIcon },
  { name: "notes", title: "Notes", Icon: NotesIcon },
] as const;

const unsearched = (doc: DocInfo): Doc => ({
  ...doc,
  pages: [],
  reference_pages: [],
  best_page: 1,
});

interface FoundIn {
  query: string;
  folder: string;
  results: Found;
}
const keyOf = (f: FoundIn) => JSON.stringify([f.query, f.folder]);
const MOD = navigator.userAgent.includes("Mac") ? "⌘" : "Ctrl+";
let nextToast = 1;

export function App() {
  const [stats, setStats] = useState<Stats>();
  const [folders, setFolders] = useState<Folder[]>([]);
  /** Goes up whenever the library changes, so that everything shown is asked for again. */
  const [version, setVersion] = useState(0);
  const [query, setQuery] = useState("");
  const [folder, setFolder] = useState("");
  const [found, setFound] = useState<FoundIn>();
  const [readings, setReadings] = useState<Readings>([undefined, undefined]);
  const [split, setSplit] = useState(false);
  /** The side that papers open in. */
  const [side, setSide] = useState<Side>(0);
  const reading = readings[side];
  const [removed, setRemoved] = useState<Gone[]>([]);
  const [showRemoved, setShowRemoved] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [progress, setProgress] = useState<Progress & { doing?: string }>();
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [dragging, setDragging] = useState(false);
  const [settings, setSettings] = useState(false);
  const [workspace, setWorkspace] = useState<Workspace>(() =>
    localStorage.getItem("workspace") === "notes" ? "notes" : "library",
  );
  useEffect(() => localStorage.setItem("workspace", workspace), [workspace]);
  const [notes, setNotes] = useState<Note[]>([]);
  const [noteQuery, setNoteQuery] = useState("");
  /** The note being written. `edit` goes up when its text was changed from outside. */
  const [writing, setWriting] = useState<{ id: number; edit: number }>();
  /** The paper next to the note. */
  const [source, setSource] = useState<Reading>();
  const saveNote = useRef(async () => {});
  const [updating, setUpdating] = useState("");
  const [panel, setPanel] = useState(true);
  const importing = useRef(false);
  const searchBox = useRef<HTMLInputElement>(null);

  const say = useCallback((news: News[]) => {
    const said = news.map((t) => ({ ...t, id: nextToast++ }));
    setToasts((old) => [...old, ...said].slice(-4));
  }, []);
  const fail = useCallback((e: unknown) => say([{ text: String(e), bad: true }]), [say]);
  const closeToast = useCallback(
    (id: number) => setToasts((old) => old.filter((t) => t.id !== id)),
    [],
  );
  const changed = useCallback(() => setVersion((v) => v + 1), []);

  const show = useCallback(
    (at: Side, next: Reading | undefined) =>
      setReadings((old) => (at === 0 ? [next, old[1]] : [old[0], next])),
    [],
  );

  useEffect(() => {
    engine.removed().then(setRemoved, fail);
    engine.stats().then(setStats, fail);
    engine.folders().then(setFolders, fail);
    engine.notes().then(setNotes, fail);
  }, [version, fail]);

  // Papers that arrive through the watched folder.
  useEffect(() => {
    const hear = async () => {
      const news = await engine.watchNews();
      if (news.length === 0) return;
      if (!importing.current) setProgress(undefined);
      say(news.flatMap(announce));
      changed();
    };
    const arriving = listen<Progress>("watch-progress", (e) => {
      if (!importing.current && e.payload.total > 1) setProgress(e.payload);
    });
    const news = listen("watch-news", () => void hear());
    void news.then(hear); // Whatever was imported while the window was loading.
    return () => void Promise.all([arriving, news]).then((all) => all.forEach((stop) => stop()));
  }, [changed, say]);

  // After a new version of the app, older papers are read again for their headings.
  useEffect(() => {
    const working = listen<Progress>("upgrade-progress", (e) => {
      if (!importing.current) setProgress({ ...e.payload, doing: "Improving search" });
    });
    const done = listen("upgrade-done", () => {
      if (!importing.current) setProgress(undefined);
      changed();
    });
    return () => void Promise.all([working, done]).then((all) => all.forEach((stop) => stop()));
  }, [changed]);

  // Searches as you type. A slow answer to an old search is dropped.
  useEffect(() => {
    if (!query.trim()) {
      setFound(undefined);
      return;
    }
    let current = true;
    const timer = setTimeout(() => {
      engine.search(query, folder).then(
        (results) => current && setFound({ query, folder, results }),
        (e) => current && fail(e),
      );
    }, 80);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [query, folder, version, fail]);

  // Each new search opens its best page. The same search run again, as after an
  // import, leaves the reader where it is, and so does a search that finds nothing.
  const opened = useRef("");
  const target = useRef(side);
  target.current = side;
  useEffect(() => {
    const best = found && (found.results.same_page[0] ?? found.results.across_pages[0]);
    if (!best) {
      opened.current = "";
      return;
    }
    if (keyOf(found) === opened.current) return;
    const timer = setTimeout(() => {
      opened.current = keyOf(found);
      show(target.current, { doc: best, page: best.best_page, query: found.query });
    }, OPEN_AFTER_MS);
    return () => clearTimeout(timer);
  }, [found, show]);

  const openPage = (next: Reading) => {
    opened.current = found ? keyOf(found) : "";
    show(side, next);
  };

  const toggleSplit = () => {
    if (!split) setSide(1);
    else closeSide(other(side));
    setSplit(!split);
  };
  /** The paper that stays takes up the whole width. */
  const closeSide = (closing: Side) => {
    setReadings([readings[other(closing)], undefined]);
    setSide(0);
    setSplit(false);
  };

  const remove = async (docs: DocInfo[]) => {
    const ids = docs.map((d) => d.id);
    await engine.removeDocuments(ids);
    setReadings(([a, b]) => [
      a && ids.includes(a.doc.id) ? undefined : a,
      b && ids.includes(b.doc.id) ? undefined : b,
    ]);
    setSource((old) => (old && ids.includes(old.doc.id) ? undefined : old));
    const what = docs.length === 1 ? `“${docs[0]!.name}” was` : `${papers(docs.length)} were`;
    say([
      {
        text: `${what} removed from the library.`,
        action: { text: "Undo", run: () => void restore(ids).catch(fail) },
      },
    ]);
    changed();
  };
  const restore = async (ids: number[]) => {
    await engine.restoreDocuments(ids);
    changed();
  };

  /** Looks for papers whose files were deleted in Finder, and asks before removing them. */
  const refresh = async () => {
    setRefreshing(true);
    try {
      const { checked, gone, moved, unreachable } = await engine.missing();
      const news: News[] = [];
      if (moved > 0) news.push({ text: `${papers(moved)} found again in a new place.` });
      if (unreachable > 0) {
        news.push({
          bad: true,
          text: `${papers(unreachable)} left alone: the drive with the original files isn't connected.`,
        });
      }
      if (gone.length > 0) {
        const names = gone.slice(0, 5).map((d) => `• ${d.name}`);
        if (gone.length > 5) names.push(`and ${(gone.length - 5).toLocaleString()} more`);
        const them = gone.length === 1 ? "it" : "them";
        const sure = await ask(
          `${names.join("\n")}\n\nRemove ${them} from DadReader too? You can restore ${them} for 30 days.`,
          {
            title: `The original ${gone.length === 1 ? "file of 1 paper is" : `files of ${papers(gone.length)} are`} gone`,
            okLabel: "Remove",
            cancelLabel: "Keep",
          },
        );
        if (sure) await remove(gone);
      } else if (news.length === 0) {
        news.push({ text: `Everything is up to date. ${papers(checked)} checked.` });
      }
      say(news);
      changed();
    } catch (e) {
      fail(e);
    }
    setRefreshing(false);
  };

  const openNote = (note: Note, paper?: Reading) => {
    setWriting((old) => (old?.id === note.id ? old : { id: note.id, edit: 0 }));
    setWorkspace("notes");
    if (paper) return setSource(paper);
    setSource((old) => {
      if (note.doc === null || old?.doc.id === note.doc) return note.doc === null ? undefined : old;
      const doc = { id: note.doc, name: note.doc_name!, folder: "", page_count: note.doc_pages! };
      return { doc: unsearched(doc), page: 1, query: "" };
    });
  };
  const loadNotes = async () => setNotes(await engine.notes());
  const openInNotes = async (paper: Reading) => {
    await saveNote.current();
    const note = await engine.noteFor(paper.doc.id);
    await loadNotes();
    openNote(note, paper);
  };
  const newNote = async () => {
    await saveNote.current();
    const note = await engine.createNote();
    await loadNotes();
    setNoteQuery("");
    openNote(note);
  };
  const quote = async (paper: Reading, passages: Passage[]) => {
    await saveNote.current();
    const note = await engine.quote(paper.doc.id, passages);
    await loadNotes();
    if (writing?.id === note.id) setWriting({ id: note.id, edit: writing.edit + 1 });
    if (workspace === "notes" && writing?.id === note.id) return;
    say([
      {
        text: "Added to your notes.",
        action: { text: "Open", run: () => openNote(note, paper) },
      },
    ]);
  };
  const deleteNote = async (note: Note) => {
    if (note.body.trim()) {
      const sure = await ask("This can't be undone.", {
        title: `Delete the note “${titleOf(note)}”?`,
        okLabel: "Delete",
        cancelLabel: "Keep",
      });
      if (!sure) return;
    }
    await saveNote.current();
    await engine.deleteNote(note.id);
    if (writing?.id === note.id) {
      setWriting(undefined);
      setSource(undefined);
    }
    await loadNotes();
  };
  const noteSaved = useCallback((id: number, title: string, body: string) => {
    const changed_at = Date.now() / 1000;
    setNotes((old) => {
      const note = old.find((n) => n.id === id);
      if (!note) return old;
      return [{ ...note, title, body, changed_at }, ...old.filter((n) => n !== note)];
    });
  }, []);

  const add = useCallback(
    async (paths: string[]) => {
      if (importing.current || paths.length === 0) return;
      importing.current = true;
      setProgress({ done: 0, total: 0 });
      try {
        say(announce(await engine.importPaths(paths, folder, setProgress)));
      } catch (e) {
        fail(e);
      } finally {
        importing.current = false;
        setProgress(undefined);
        changed();
      }
    },
    [folder, changed, say, fail],
  );

  const pick = async (directory: boolean) => {
    const chosen = await open({
      directory,
      multiple: true,
      filters: directory ? undefined : [{ name: "PDF", extensions: ["pdf"] }],
    });
    if (chosen) await add(chosen);
  };
  const importMenu = () =>
    popup([
      { text: "PDFs…", action: () => void pick(false).catch(fail) },
      { text: "A folder of PDFs…", action: () => void pick(true).catch(fail) },
    ]).catch(fail);

  useEffect(() => {
    const listening = getCurrentWebview().onDragDropEvent(({ payload }) => {
      if (payload.type === "enter") setDragging(true);
      if (payload.type === "leave" || payload.type === "drop") setDragging(false);
      if (payload.type === "drop") void add(payload.paths);
    });
    return () => void listening.then((stop) => stop());
  }, [add]);

  const beside = workspace === "library" ? reading : source;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      const to = WORKSPACES[Number(e.key) - 1];
      if (to) {
        e.preventDefault();
        setWorkspace(to.name);
      }
      if (e.key.toLowerCase() !== "f") return;
      // Without Shift, the open paper's own search takes it.
      if (beside && !e.shiftKey) return;
      e.preventDefault();
      setPanel(true);
      requestAnimationFrame(() => searchBox.current?.select());
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [beside]);

  const update = async () => {
    setUpdating("Checking…");
    try {
      const restarting = await engine.update((n) =>
        setUpdating(n < 100 ? `Updating ${n}%` : "Restarting…"),
      );
      if (!restarting) say([{ text: "You already have the newest version." }]);
    } catch (e) {
      fail(e);
    }
    setUpdating("");
  };

  const menu = (docs: DocInfo[]) =>
    docMenu({
      docs,
      folders,
      onNote: () => void openInNotes({ doc: unsearched(docs[0]!), page: 1, query: "" }).catch(fail),
      onMoved: changed,
      onRemove: () => void remove(docs).catch(fail),
      onError: fail,
    });
  const menuOn = (paper: Reading) => (page: number, passages: Passage[]) => {
    const some = passages.length > 0;
    pageMenu({
      doc: paper.doc.id,
      onCopy: some ? () => void engine.copyPassages(paper.doc.id, passages).catch(fail) : undefined,
      onQuote: some ? () => void quote(paper, passages).catch(fail) : undefined,
      onNote: () => void openInNotes({ ...paper, page }).catch(fail),
      onError: fail,
    });
  };
  const note = notes.find((n) => n.id === writing?.id);
  const empty = stats?.documents === 0;
  const blank = empty && folders.length === 0 && removed.length === 0;
  const pickFolder = (path: string) => {
    setShowRemoved(false);
    setFolder(path);
  };
  const sorted = childrenOf(folders, "").reduce((n, f) => n + f.documents, 0);
  const loose = (stats?.documents ?? 0) - sorted;
  const sides: Side[] = split ? [0, 1] : [0];

  return (
    <>
      <header>
        <button
          className="icon"
          aria-label={panel ? "Hide the list" : "Show the list"}
          title={panel ? "Hide the list" : "Show the list"}
          aria-pressed={panel}
          onClick={() => setPanel(!panel)}
        >
          <PanelIcon />
        </button>
        <button onClick={() => void importMenu()} disabled={!!progress}>
          Import
        </button>
        {progress && <Importing progress={progress} />}
        <span className="gap" />
        <button
          className="icon toggle"
          aria-pressed={split}
          aria-label="Split screen"
          title={split ? "Back to one paper" : "Split screen: read two papers side by side"}
          disabled={empty || workspace === "notes"}
          onClick={toggleSplit}
        >
          <SplitIcon />
        </button>
        <button
          className="icon"
          aria-label="Settings"
          title="Settings"
          onClick={() => setSettings(true)}
        >
          <SettingsIcon />
        </button>
        <button
          className="icon"
          aria-label="Update"
          title="Update to the newest version"
          disabled={!!updating}
          onClick={() => void update()}
        >
          <UpdateIcon />
          {updating && <span role="status">{updating}</span>}
        </button>
      </header>

      <div className="body">
        <Panel hidden={!panel}>
          <div className="where">
            {workspace === "library" ? (
              <input
                key="library"
                ref={searchBox}
                type="search"
                autoFocus
                spellCheck={false}
                placeholder={folder ? `Search in ${nameOf(folder)}` : "Search every page"}
                aria-label={folder ? `Search in ${nameOf(folder)}` : "Search every page"}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            ) : (
              <input
                key="notes"
                ref={searchBox}
                type="search"
                spellCheck={false}
                placeholder="Search your notes"
                aria-label="Search your notes"
                value={noteQuery}
                onChange={(e) => setNoteQuery(e.target.value)}
              />
            )}
          </div>
          <div className="list" hidden={workspace !== "library"}>
            <Folders
              folders={folders}
              current={folder}
              found={found && [...found.results.same_page, ...found.results.across_pages]}
              onPick={pickFolder}
              removed={removed.length}
              showingRemoved={showRemoved && !found}
              onShowRemoved={() => setShowRemoved(true)}
              refreshing={refreshing}
              onRefresh={() => void refresh()}
              onChanged={(path) => {
                pickFolder(path);
                changed();
              }}
              onError={fail}
            />
            {found ? (
              <Results
                key={keyOf(found)}
                query={found.query}
                folder={found.folder}
                results={found.results}
                openDoc={reading?.doc.id}
                openPage={reading?.page}
                onOpen={(doc, page) => openPage({ doc, page, query: found.query })}
                onMenu={menu}
                onSearchAll={() => setFolder("")}
              />
            ) : showRemoved ? (
              <Removed papers={removed} onRestore={(ids) => void restore(ids).catch(fail)} />
            ) : !folder && loose === 0 ? null : (
              <Browse
                hasFolders={childrenOf(folders, folder).length > 0 && !!folder}
                key={folder}
                folder={folder}
                version={version}
                openDoc={reading?.doc.id}
                onOpen={(doc) => openPage({ doc: unsearched(doc), page: 1, query: "" })}
                onMenu={menu}
                onError={fail}
              />
            )}
          </div>
          <div className="list" hidden={workspace !== "notes"}>
            <NoteList
              notes={notes}
              query={noteQuery}
              open={writing?.id}
              onOpen={(n) => openNote(n)}
              onNew={() => void newNote().catch(fail)}
              onMenu={(n) =>
                void popup([
                  { text: "Delete note", action: () => void deleteNote(n).catch(fail) },
                ]).catch(fail)
              }
            />
          </div>
          <div className="workspaces" role="group" aria-label="Workspaces">
            {WORKSPACES.map(({ name, title, Icon }, i) => (
              <button
                key={name}
                className="icon plain"
                aria-pressed={workspace === name}
                title={`${title} (${MOD}${i + 1})`}
                onClick={() => setWorkspace(name)}
              >
                <Icon />
                {title}
              </button>
            ))}
          </div>
        </Panel>
        <div className="stack">
          {/* Both stay laid out, so that papers keep their place while the other one is used. */}
          <main className="workspace" inert={workspace !== "library"}>
            {blank ? (
              <div className="welcome">
                <h1>Add your papers</h1>
                <p>Import PDFs or drag them in. Your originals stay where they are.</p>
                <button onClick={() => void importMenu()} disabled={!!progress}>
                  Import
                </button>
              </div>
            ) : (
              sides.map((at) => {
                const open = readings[at];
                const active = at === side;
                const close = split ? () => closeSide(at) : undefined;
                return open ? (
                  <Reader
                    key={`${at} ${open.doc.id}`}
                    doc={open.doc}
                    page={open.page}
                    query={open.query}
                    onPage={(page) => show(at, { ...open, page })}
                    active={active && workspace === "library"}
                    onActive={() => setSide(at)}
                    onClose={close}
                    onMenu={menuOn(open)}
                    onError={fail}
                  />
                ) : (
                  <section
                    key={`${at} empty`}
                    className={split && active ? "reader nothing active" : "reader nothing"}
                    onPointerDown={() => setSide(at)}
                  >
                    {split
                      ? active
                        ? "Search or choose a paper on the left to open it on this side."
                        : "Click here to open a paper on this side."
                      : "Choose a paper to read it here."}
                  </section>
                );
              })
            )}
          </main>
          <main className="workspace" inert={workspace !== "notes"}>
            {note && source && (
              <Reader
                key={source.doc.id}
                doc={source.doc}
                page={source.page}
                query={source.query}
                onPage={(page) => setSource({ ...source, page })}
                active={workspace === "notes"}
                onActive={() => {}}
                onClose={() => setSource(undefined)}
                onMenu={menuOn(source)}
                onError={fail}
              />
            )}
            {note && writing ? (
              <NoteEditor
                key={`${writing.id} ${writing.edit}`}
                note={note}
                atEnd={writing.edit > 0}
                flush={saveNote}
                onSaved={noteSaved}
                onShowPaper={note.doc !== null && !source ? () => openNote(note) : undefined}
                onDelete={() => void deleteNote(note).catch(fail)}
                onError={fail}
              />
            ) : (
              <section className="reader nothing">
                Choose a note, or right-click a paper in your library and choose Open in notes.
              </section>
            )}
          </main>
        </div>
      </div>
      {settings && (
        <Settings
          version={version}
          target={folder && nameOf(folder)}
          busy={!!progress}
          onImport={(directory) => void pick(directory).catch(fail)}
          onClose={() => setSettings(false)}
          onChanged={changed}
          onError={fail}
        />
      )}
      <Toasts toasts={toasts} onClose={closeToast} />
      {dragging && (
        <div className="drop">
          {folder
            ? `Drop PDFs or folders to add them to ${nameOf(folder)}`
            : "Drop PDFs or folders to add them"}
        </div>
      )}
    </>
  );
}

/** The left side. Drag its edge to resize it; the width is remembered. */
function Panel({ hidden, children }: { hidden: boolean; children: React.ReactNode }) {
  const [width, setWidth] = useState(() => Number(localStorage.getItem("panel")) || PANEL.start);
  useEffect(() => localStorage.setItem("panel", String(width)), [width]);
  const clamp = (w: number) =>
    Math.round(Math.min(PANEL.max, window.innerWidth * 0.6, Math.max(PANEL.min, w)));
  const drag = (e: PointerEvent) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) setWidth(clamp(e.clientX));
  };
  return (
    <>
      <aside className="panel" style={{ width }} hidden={hidden}>
        {children}
      </aside>
      {!hidden && (
        <div
          className="edge"
          role="separator"
          aria-orientation="vertical"
          onPointerDown={(e) => {
            e.preventDefault();
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={drag}
          onDoubleClick={() => setWidth(PANEL.start)}
        />
      )}
    </>
  );
}

function Importing({ progress }: { progress: Progress & { doing?: string } }) {
  const { done, total, doing = "Adding" } = progress;
  return (
    <span className="importing" role="status">
      {total
        ? `${doing}: ${done.toLocaleString()} of ${total.toLocaleString()}`
        : "Looking for PDFs"}
      <progress value={total ? done : undefined} max={total || undefined} />
    </span>
  );
}
