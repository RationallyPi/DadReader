import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open } from "@tauri-apps/plugin-dialog";
import { useCallback, useEffect, useRef, useState, type PointerEvent } from "react";
import { About } from "./About";
import { Browse } from "./Browse";
import * as engine from "./engine";
import { Folders } from "./Folders";
import { nameOf } from "./paths";
import { docMenu } from "./menu";
import { Reader } from "./Reader";
import { Results } from "./Results";
import { announce, Toasts, type News, type Toast } from "./Toasts";
import type { Doc, DocInfo, Folder, Progress, Results as Found, Stats } from "./engine";

/** Wait for a pause in typing before opening a paper, so they don't flash past. */
const OPEN_AFTER_MS = 250;
const PANEL = { start: 360, min: 260, max: 720 };

/** The page being read, and the search it came from. */
interface Reading {
  doc: Doc;
  page: number;
  query: string;
}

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
  const [reading, setReading] = useState<Reading>();
  const [progress, setProgress] = useState<Progress>();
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

  useEffect(() => {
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
  useEffect(() => {
    const best = found && (found.results.same_page[0] ?? found.results.across_pages[0]);
    if (!best) {
      opened.current = "";
      return;
    }
    if (keyOf(found) === opened.current) return;
    const timer = setTimeout(() => {
      opened.current = keyOf(found);
      setReading({ doc: best, page: best.best_page, query: found.query });
    }, OPEN_AFTER_MS);
    return () => clearTimeout(timer);
  }, [found]);

  const openPage = (next: Reading) => {
    opened.current = found ? keyOf(found) : "";
    setReading(next);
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
      e.preventDefault();
      setPanel(true);
      requestAnimationFrame(() => searchBox.current?.select());
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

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
    docMenu({ docs, folders, onMoved: changed, onError: fail });
  const empty = stats?.documents === 0;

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
        <button onClick={() => setAbout(true)}>About</button>
        <button onClick={() => void update()} disabled={!!updating}>
          {updating || "Update"}
        </button>
      </header>

      {empty && folders.length === 0 ? (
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
                onPick={setFolder}
                onChanged={(path) => {
                  setFolder(path);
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
              ) : (
                <Browse
                  key={folder}
                  folder={folder}
                  version={version}
                  openDoc={reading?.doc.id}
                  onOpen={(doc) =>
                    openPage({ doc: { ...doc, pages: [], best_page: 1 }, page: 1, query: "" })
                  }
                  onMenu={menu}
                  onError={fail}
                />
              )}
            </div>
          </Panel>
          {reading ? (
            <Reader
              key={reading.doc.id}
              doc={reading.doc}
              page={reading.page}
              query={reading.query}
              onPage={(page) => setReading({ ...reading, page })}
            />
          ) : (
            <section className="reader nothing">Choose a paper to read it here.</section>
          )}
        </div>
      )}
      {about && <About version={version} onClose={() => setAbout(false)} onError={fail} />}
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

function Importing({ progress: { done, total } }: { progress: Progress }) {
  return (
    <span className="importing" role="status">
      {total ? `Adding ${done.toLocaleString()} of ${total.toLocaleString()}` : "Looking for PDFs"}
      <progress value={total ? done : undefined} max={total || undefined} />
    </span>
  );
}
