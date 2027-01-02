import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { ask, open } from "@tauri-apps/plugin-dialog";
import { useCallback, useEffect, useRef, useState } from "react";
import { Browse } from "./Browse";
import { Edge } from "./Edge";
import * as engine from "./engine";
import { Folders } from "./Folders";
import { childrenOf, nameOf } from "./paths";
import {
  MarkIcon,
  NotesIcon,
  PanelIcon,
  SearchIcon,
  SettingsIcon,
  SplitIcon,
  UpdateIcon,
} from "./Icons";
import { docMenu, pageMenu, popup } from "./menu";
import { forgetSteps, markWords, redo, undo, type Tool } from "./marking";
import { NoteEditor, NoteList, saveDrafts, titleOf } from "./Notes";
import { Palette } from "./Palette";
import { Reader } from "./Reader";
import { Removed } from "./Removed";
import { Results } from "./Results";
import { Settings } from "./Settings";
import { announce, papers, Toasts, type News, type Toast } from "./Toasts";
import type { Piece } from "./select";
import type {
  Clip,
  Doc,
  DocInfo,
  Folder,
  Note,
  NotePaper,
  Progress,
  Removed as Gone,
  Results as Found,
  Stats,
} from "./engine";

/** Wait for a pause in typing before opening a paper, so they don't flash past. */
const OPEN_AFTER_MS = 250;
const PANEL_MIN = 260;
const PANEL_MAX = 900;

/** The page being read, and the search it came from. */
interface Reading {
  doc: Doc;
  page: number;
  query: string;
  /** Another number shows the same page again. */
  visit?: number;
}

/** Two papers can be open side by side. */
type Side = 0 | 1;
type Readings = [Reading | undefined, Reading | undefined];
const other = (side: Side): Side => (side === 0 ? 1 : 0);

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
let nextToast = 1;
let visits = 1;

/** Words to look for to find a passage on its page. The outer ones may be cut off. */
function wordsOf({ passage }: Clip) {
  const words = passage.replaceAll(/["“”]/g, " ").split(/\s+/).filter(Boolean);
  const whole = words.length > 4 ? words.slice(1, -1) : words;
  return `"${whole.slice(0, 10).join(" ")}"`;
}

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
  const [showNotes, setShowNotes] = useState(() => localStorage.getItem("show-notes") === "yes");
  useEffect(() => localStorage.setItem("show-notes", showNotes ? "yes" : "no"), [showNotes]);
  const [notes, setNotes] = useState<Note[]>([]);
  /** The note in the sidebar. Without one, it lists them all. */
  const [writing, setWriting] = useState<number>();
  /** What the left button does on a page. Marking tools are only there while `marking`. */
  const [marking, setMarking] = useState(false);
  const [chosen, setTool] = useState<Tool>("highlight");
  const tool = marking ? chosen : "select";
  const [color, setColor] = useState("yellow");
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

  const note = notes.find((n) => n.id === writing);
  /** The note on screen, which is where things are added. */
  const current = showNotes ? note : undefined;
  const loadNotes = async () => {
    const all = await engine.notes();
    setNotes(all);
    return all;
  };
  const readingOf = (p: NotePaper | undefined): Reading | undefined =>
    p && p.doc !== null
      ? {
          doc: unsearched({
            id: p.doc,
            name: p.name,
            folder: p.folder ?? "",
            page_count: p.page_count ?? 0,
          }),
          page: 1,
          query: "",
        }
      : undefined;
  const openNote = (note: Note) => {
    setWriting(note.id);
    setShowNotes(true);
  };
  /** Opens a paper from a note, on the side where it already is if it is open. */
  const showPaper = (paper: NotePaper, clip?: Clip) => {
    const next = readingOf(paper);
    if (!next) return;
    const isOn = (at: Side) => readings[at]?.doc.id === paper.doc;
    const at = split && !isOn(side) && isOn(other(side)) ? other(side) : side;
    setSide(at);
    if (!clip && isOn(at)) return;
    opened.current = found ? keyOf(found) : "";
    show(at, clip ? { ...next, page: clip.page, query: wordsOf(clip), visit: visits++ } : next);
  };
  /** Changes a note, or a new one if none is given. */
  const changeNote = async (note: Note | undefined, act: (id: number) => Promise<unknown>) => {
    await saveDrafts();
    const id = note?.id ?? (await engine.createNote());
    await act(id);
    return (await loadNotes()).find((n) => n.id === id)!;
  };
  const openInNotes = async (paper: Reading, note?: Note) => {
    openNote(await changeNote(note, (id) => engine.addPapers(id, [paper.doc.id])));
    if (!readings.some((r) => r?.doc.id === paper.doc.id)) openPage(paper);
  };
  const newNote = async (folder: string) =>
    openNote(await changeNote(undefined, (id) => engine.moveNote(id, folder)));
  /** Shows a new note. For one that was there already, says where something went. */
  const added = (what: string, into: Note, isNew: boolean) => {
    if (into.id === current?.id) return;
    if (isNew || (showNotes && !current)) return openNote(into);
    say([
      {
        text: `${what} added to “${titleOf(into)}”.`,
        action: { text: "Open", run: () => openNote(into) },
      },
    ]);
  };
  const collect = async (doc: number, passages: Piece[], note?: Note) =>
    added("Passage", await changeNote(note, (id) => engine.addClip(id, doc, passages)), !note);
  const addPapers = async (docs: DocInfo[], note?: Note) => {
    const ids = docs.map((d) => d.id);
    added(papers(docs.length), await changeNote(note, (id) => engine.addPapers(id, ids)), !note);
  };
  const moveNote = async (note: Note, folder: string) => {
    await engine.moveNote(note.id, folder);
    await loadNotes();
  };
  const renameNoteFolder = async (from: string, to: string) => {
    await engine.renameNoteFolder(from, to);
    await loadNotes();
  };
  const removePaper = (note: Note, paper: NotePaper) =>
    changeNote(note, (id) => engine.removePaper(id, paper.paper));
  const removeClip = async (note: Note, clip: Clip) => {
    await saveDrafts();
    const now = (await engine.notes()).find((n) => n.id === note.id);
    const whole = now?.clips.find((c) => c.id === clip.id) ?? clip;
    await engine.removeClip(clip.id);
    await loadNotes();
    const undo = async () => {
      await engine.restoreClip(note.id, whole);
      await loadNotes();
    };
    say([
      {
        text: "Passage removed from the note.",
        action: { text: "Undo", run: () => void undo().catch(fail) },
      },
    ]);
  };
  const deleteNote = async (note: Note) => {
    await saveDrafts();
    const now = (await loadNotes()).find((n) => n.id === note.id) ?? note;
    if (now.title.trim() || now.body.trim() || now.clips.length > 0) {
      const sure = await ask("This can't be undone.", {
        title: `Delete the note “${titleOf(now)}”?`,
        okLabel: "Delete",
        cancelLabel: "Keep",
      });
      if (!sure) return;
    }
    await engine.deleteNote(note.id);
    if (writing === note.id) setWriting(undefined);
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

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing =
        e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
      if (e.key === "Escape" && !typing) setTool("select");
      if (!(e.metaKey || e.ctrlKey)) return;
      if (e.key.toLowerCase() === "z" && marking && reading && !typing) {
        e.preventDefault();
        (e.shiftKey ? redo : undo)(reading.doc.id).catch(fail);
      }
      if (e.key.toLowerCase() !== "f") return;
      // Without Shift, the open paper's own search takes it.
      if (reading && !e.shiftKey) return;
      e.preventDefault();
      setPanel(true);
      requestAnimationFrame(() => searchBox.current?.select());
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [reading, marking, fail]);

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
      notes,
      current,
      onNote: (n) =>
        void openInNotes({ doc: unsearched(docs[0]!), page: 1, query: "" }, n).catch(fail),
      onAdd: (n) => void addPapers(docs, n).catch(fail),
      onMoved: changed,
      onRemove: () => void remove(docs).catch(fail),
      onError: fail,
    });
  const menuOn = (paper: Reading) => (page: number, passages: Piece[]) => {
    const some = passages.length > 0;
    pageMenu({
      doc: paper.doc.id,
      onCopy: some ? () => void engine.copyPassages(paper.doc.id, passages).catch(fail) : undefined,
      onHighlight: some
        ? () => void markWords(paper.doc.id, "highlight", color, passages).catch(fail)
        : undefined,
      notes,
      current,
      onNote: (n) => void openInNotes({ ...paper, page }, n).catch(fail),
      onAdd: (n) =>
        void (some ? collect(paper.doc.id, passages, n) : addPapers([paper.doc], n)).catch(fail),
      onError: fail,
    });
  };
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
          disabled={empty}
          onClick={toggleSplit}
        >
          <SplitIcon />
        </button>
        <button
          className="icon toggle"
          aria-pressed={marking}
          aria-label="Marking tools"
          title={marking ? "Close the marking tools" : "Highlight, draw and write on the page"}
          disabled={empty}
          onClick={() => {
            if (!marking && chosen === "select") setTool("highlight");
            setMarking(!marking);
          }}
        >
          <MarkIcon />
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
        <button
          className="icon toggle"
          aria-pressed={showNotes}
          aria-label="Notes"
          title={showNotes ? "Hide your notes" : "Show your notes"}
          onClick={() => setShowNotes(!showNotes)}
        >
          <NotesIcon />
        </button>
      </header>

      <div className="body">
        <Panel name="panel" start={360} hidden={!panel}>
          <div className="where everywhere">
            <SearchIcon />
            <input
              ref={searchBox}
              type="search"
              autoFocus
              spellCheck={false}
              placeholder={folder ? `Search in ${nameOf(folder)}` : "Search every page"}
              aria-label={folder ? `Search in ${nameOf(folder)}` : "Search every page"}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <div className="list">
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
        </Panel>
        <main>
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
              return open ? (
                <Reader
                  key={`${at} ${open.doc.id}`}
                  doc={open.doc}
                  page={open.page}
                  query={open.query}
                  visit={open.visit}
                  tool={tool}
                  color={color}
                  onPage={(page) => show(at, { ...open, page })}
                  active={active}
                  onActive={() => setSide(at)}
                  paired={split}
                  onClose={() => closeSide(at)}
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
        {showNotes && (
          <Panel name="notes" start={340} right>
            {note ? (
              <NoteEditor
                key={note.id}
                note={note}
                onSaved={noteSaved}
                onBack={() => setWriting(undefined)}
                onShow={showPaper}
                onRemovePaper={(p) => void removePaper(note, p).catch(fail)}
                onRemoveClip={(c) => void removeClip(note, c).catch(fail)}
                onChanged={() => void loadNotes().catch(fail)}
                onDelete={() => void deleteNote(note).catch(fail)}
                onError={fail}
              />
            ) : (
              <NoteList
                notes={notes}
                onOpen={openNote}
                onNew={(folder) => void newNote(folder).catch(fail)}
                onMove={(n, folder) => void moveNote(n, folder).catch(fail)}
                onRename={(from, to) => void renameNoteFolder(from, to).catch(fail)}
                onDelete={(n) => void deleteNote(n).catch(fail)}
                onError={fail}
              />
            )}
          </Panel>
        )}
      </div>
      {settings && (
        <Settings
          version={version}
          target={folder && nameOf(folder)}
          busy={!!progress}
          onImport={(directory) => void pick(directory).catch(fail)}
          onClose={() => setSettings(false)}
          onChanged={() => {
            forgetSteps();
            changed();
          }}
          onError={fail}
        />
      )}
      {marking && !blank && (
        <Palette
          tool={tool}
          color={color}
          doc={reading?.doc.id}
          onTool={setTool}
          onColor={setColor}
          onUndo={() => reading && void undo(reading.doc.id).catch(fail)}
          onRedo={() => reading && void redo(reading.doc.id).catch(fail)}
          onClose={() => setMarking(false)}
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

interface PanelProps {
  /** What its width is remembered by. */
  name: string;
  start: number;
  right?: boolean;
  hidden?: boolean;
  children: React.ReactNode;
}

/** One of the sides of the window. Drag its edge to resize it; the width is remembered. */
function Panel({ name, start, right = false, hidden = false, children }: PanelProps) {
  const [width, setWidth] = useState(() => Number(localStorage.getItem(name)) || start);
  useEffect(() => localStorage.setItem(name, String(width)), [name, width]);
  const resize = (x: number) => {
    const wanted = right ? window.innerWidth - x : x;
    const most = Math.min(PANEL_MAX, window.innerWidth * 0.6);
    setWidth(Math.round(Math.min(most, Math.max(PANEL_MIN, wanted))));
  };
  const edge = !hidden && (
    <Edge
      label={right ? "Resize your notes" : "Resize the list"}
      onDrag={resize}
      onReset={() => setWidth(start)}
    />
  );
  return (
    <>
      {right && edge}
      <aside className="panel" style={{ width }} hidden={hidden}>
        {children}
      </aside>
      {!right && edge}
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
