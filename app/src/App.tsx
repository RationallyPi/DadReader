import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { ask, open } from "@tauri-apps/plugin-dialog";
import { useCallback, useEffect, useRef, useState, type PointerEvent } from "react";
import { About } from "./About";
import { Browse } from "./Browse";
import * as engine from "./engine";
import { Folders } from "./Folders";
import { childrenOf, nameOf } from "./paths";
import { docMenu } from "./menu";
import { Reader } from "./Reader";
import { Removed } from "./Removed";
import { Results } from "./Results";
import { announce, papers, Toasts, type News, type Toast } from "./Toasts";
import type { Doc, DocInfo, Folder, Progress, Removed as Gone, Results as Found, Stats } from "./engine";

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

interface FoundIn {
  query: string;
  folder: string;
  results: Found;
}
const keyOf = (f: FoundIn) => JSON.stringify([f.query, f.folder]);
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
  const [about, setAbout] = useState(false);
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
    say([{ text: `${what} removed from the library.`, undo: () => void restore(ids).catch(fail) }]);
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
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "f") return;
      // Without Shift, the open paper's own search takes it.
      if (reading && !e.shiftKey) return;
      e.preventDefault();
      setPanel(true);
      requestAnimationFrame(() => searchBox.current?.select());
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [reading]);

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
      onMoved: changed,
      onRemove: () => void remove(docs).catch(fail),
      onError: fail,
    });
  const empty = stats?.documents === 0;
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
          disabled={empty}
          onClick={() => setPanel(!panel)}
        >
          <PanelIcon />
        </button>
        <button onClick={() => void pick(true).catch(fail)} disabled={!!progress}>
          Add folder
        </button>
        <button onClick={() => void pick(false).catch(fail)} disabled={!!progress}>
          Add PDFs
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
        <button className="icon" aria-label="About" title="About" onClick={() => setAbout(true)}>
          <AboutIcon />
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

      {empty && folders.length === 0 && removed.length === 0 ? (
        <main className="welcome">
          <h1>Add your papers</h1>
          <p>Choose a folder of PDFs, or drag one in. Your originals stay where they are.</p>
        </main>
      ) : (
        <div className="body">
          <Panel hidden={!panel}>
            <div className="where">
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
                found={
                  found && [...found.results.same_page, ...found.results.across_pages]
                }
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
                  onOpen={(doc) =>
                    openPage({
                      doc: { ...doc, pages: [], reference_pages: [], best_page: 1 },
                      page: 1,
                      query: "",
                    })
                  }
                  onMenu={menu}
                  onError={fail}
                />
              )}
            </div>
          </Panel>
          {sides.map((at) => {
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
                active={active}
                onActive={() => setSide(at)}
                onClose={close}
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
          })}
        </div>
      )}
      {about && (
        <About
          version={version}
          onClose={() => setAbout(false)}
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

function PanelIcon() {
  return (
    <svg width="18" height="14" viewBox="0 0 18 14" fill="none" stroke="currentColor" aria-hidden="true">
      <rect x="0.75" y="0.75" width="16.5" height="12.5" rx="2.5" strokeWidth="1.5" />
      <path d="M6.5 1v12" strokeWidth="1.5" />
    </svg>
  );
}

function SplitIcon() {
  return (
    <svg width="18" height="14" viewBox="0 0 18 14" fill="none" stroke="currentColor" aria-hidden="true">
      <rect x="0.75" y="0.75" width="6.5" height="12.5" rx="1.5" strokeWidth="1.5" />
      <rect x="10.75" y="0.75" width="6.5" height="12.5" rx="1.5" strokeWidth="1.5" />
    </svg>
  );
}

function AboutIcon() {
  return (
    <svg width="18" height="16" viewBox="0 0 18 16" fill="none" stroke="currentColor" aria-hidden="true">
      <circle cx="9" cy="8" r="7" strokeWidth="1.5" />
      <path d="M9 7.3v4M9 4.6v.1" strokeWidth="1.7" strokeLinecap="round" />
    </svg>
  );
}

function UpdateIcon() {
  return (
    <svg width="18" height="16" viewBox="0 0 18 16" fill="none" stroke="currentColor" aria-hidden="true">
      <path d="M9 1.5v8.500M5.500 6.700 9 10.200l3.500-3.500M2.500 11v3h13v-3" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function Importing({ progress }: { progress: Progress & { doing?: string } }) {
  const { done, total, doing = "Adding" } = progress;
  return (
    <span className="importing" role="status">
      {total ? `${doing}: ${done.toLocaleString()} of ${total.toLocaleString()}` : "Looking for PDFs"}
      <progress value={total ? done : undefined} max={total || undefined} />
    </span>
  );
}
