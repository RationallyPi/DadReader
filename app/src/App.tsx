import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open } from "@tauri-apps/plugin-dialog";
import { useCallback, useEffect, useRef, useState } from "react";
import { Browse } from "./Browse";
import * as engine from "./engine";
import { docMenu } from "./menu";
import { Reader } from "./Reader";
import { Sidebar } from "./Sidebar";
import { announce, Toasts, type Toast } from "./Toasts";
import type { Doc, DocInfo, Extract, Folder, Progress, Report, Results, Stats } from "./engine";

const DOCS_AT_ONCE = 30;
const EXTRACTS_PER_DOC = 3;
/** Wait for a pause in typing before opening a paper, so they don't flash past. */
const OPEN_AFTER_MS = 250;

/** The page being read, and the search it came from. */
interface Reading {
  doc: Doc;
  page: number;
  query: string;
}
type OpenPage = (reading: Reading) => void;
type DocMenu = (docs: DocInfo[]) => void;

interface FoundIn {
  query: string;
  folder: string;
  results: Results;
}
const keyOf = (f: FoundIn) => JSON.stringify([f.query, f.folder]);
const nameOf = (folder: string) => folder.slice(folder.lastIndexOf("/") + 1);

let nextToast = 1;
const count = (n: number, noun: string) => `${n.toLocaleString()} ${noun}${n === 1 ? "" : "s"}`;

export function App() {
  const [stats, setStats] = useState<Stats>();
  const [query, setQuery] = useState("");
  const [folder, setFolder] = useState("");
  const [folders, setFolders] = useState<Folder[]>([]);
  /** Goes up whenever the library changes, so that everything shown is asked for again. */
  const [version, setVersion] = useState(0);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [found, setFound] = useState<FoundIn>();
  const [progress, setProgress] = useState<Progress>();
  const [report, setReport] = useState<Report>();
  const [error, setError] = useState("");
  const [dragging, setDragging] = useState(false);
  const [reading, setReading] = useState<Reading>();
  const [closed, setClosed] = useState(false);
  const importing = useRef(false);

  const changed = useCallback(() => setVersion((v) => v + 1), []);
  useEffect(() => {
    const fail = (e: unknown) => setError(String(e));
    engine.stats().then(setStats, fail);
    engine.folders().then(setFolders, fail);
  }, [version]);

  // Papers that arrive through the watched folder.
  const [arriving, setArriving] = useState<Progress>();
  useEffect(() => {
    const hear = async () => {
      const news = await engine.watchNews();
      setArriving(undefined);
      if (news.length === 0) return;
      const said = news.flatMap(announce).map((t) => ({ ...t, id: nextToast++ }));
      setToasts((old) => [...old, ...said].slice(-4));
      changed();
    };
    const progress = listen<Progress>("watch-progress", (e) => setArriving(e.payload));
    const news = listen("watch-news", () => void hear());
    void news.then(hear); // Whatever was imported while the window was loading.
    return () => void Promise.all([progress, news]).then((all) => all.forEach((stop) => stop()));
  }, [changed]);
  const closeToast = useCallback(
    (id: number) => setToasts((old) => old.filter((t) => t.id !== id)),
    [],
  );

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
        (e) => current && setError(String(e)),
      );
    }, 80);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [query, folder, version]);

  // Each new search opens its best page. The same search run again, as after an
  // import, leaves the reader where it is.
  const opened = useRef("");
  useEffect(() => {
    const best = found && (found.results.same_page[0] ?? found.results.across_pages[0]);
    if (!best) {
      opened.current = "";
      setReading(undefined);
      return;
    }
    if (keyOf(found) === opened.current) return;
    const timer = setTimeout(() => {
      opened.current = keyOf(found);
      setClosed(false);
      setReading({ doc: best, page: best.best_page, query: found.query });
    }, OPEN_AFTER_MS);
    return () => clearTimeout(timer);
  }, [found]);

  const openPage = useCallback(
    (next: Reading) => {
      opened.current = found ? keyOf(found) : "";
      setClosed(false);
      setReading(next);
    },
    [found],
  );
  const anyFound =
    !!found && found.results.same_page.length + found.results.across_pages.length > 0;
  const split = (anyFound || !!reading) && !closed;
  const menu = (docs: DocInfo[]) =>
    docMenu({ docs, folders, onMoved: changed, onError: setError });

  const add = useCallback(
    async (paths: string[]) => {
      if (importing.current || paths.length === 0) return;
      importing.current = true;
      setError("");
      setReport(undefined);
      setProgress({ done: 0, total: 0 });
      try {
        setReport(await engine.importPaths(paths, folder, setProgress));
      } catch (e) {
        setError(String(e));
      } finally {
        importing.current = false;
        setProgress(undefined);
        changed();
      }
    },
    [folder, changed],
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

  return (
    <>
      <header>
        <input
          type="search"
          autoFocus
          spellCheck={false}
          placeholder={folder ? `Search in ${nameOf(folder)}` : "Search every page"}
          aria-label={folder ? `Search in ${nameOf(folder)}` : "Search every page"}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <button onClick={() => pick(true)} disabled={!!progress}>
          Add folder
        </button>
        <button onClick={() => pick(false)} disabled={!!progress}>
          Add PDFs
        </button>
      </header>

      <div className={split ? "body split" : "body"}>
      <Sidebar
        folders={folders}
        total={stats?.documents ?? 0}
        current={folder}
        onPick={setFolder}
        onChanged={(path) => {
          setError("");
          setFolder(path);
          changed();
        }}
        onError={setError}
      />
      <main>
        {error && (
          <p className="notice bad" role="alert">
            <button className="close" aria-label="Dismiss" onClick={() => setError("")}>
              ×
            </button>
            {error}
          </p>
        )}
        {progress && <Importing progress={progress} />}
        {arriving && arriving.total > 1 && <Importing progress={arriving} />}
        {report && <Imported report={report} onClose={() => setReport(undefined)} />}
        {found ? (
          <Found
            key={keyOf(found)}
            query={found.query}
            folder={found.folder}
            results={found.results}
            reading={closed ? undefined : reading}
            onOpen={openPage}
            onMenu={menu}
            onSearchAll={() => setFolder("")}
          />
        ) : (
          <>
            {stats && !progress && !folder && <Welcome stats={stats} />}
            {!!stats?.documents && (
              <Browse
                key={folder}
                folder={folder}
                version={version}
                openDoc={closed ? undefined : reading?.doc.id}
                onOpen={(doc) => openPage({ doc: { ...doc, pages: [], best_page: 1 }, page: 1, query: "" })}
                onMenu={menu}
                onError={setError}
              />
            )}
          </>
        )}
      </main>
        {split &&
          (reading ? (
            <Reader
              key={reading.doc.id}
              doc={reading.doc}
              page={reading.page}
              query={reading.query}
              onPage={(page) => setReading({ ...reading, page })}
              onClose={() => setClosed(true)}
            />
          ) : (
            <section className="reader" />
          ))}
      </div>
      <Toasts toasts={toasts} onClose={closeToast} />
      {dragging && <div className="drop">{folder ? `Drop PDFs or folders to add them to ${nameOf(folder)}` : "Drop PDFs or folders to add them"}</div>}
    </>
  );
}

function Welcome({ stats }: { stats: Stats }) {
  if (stats.documents === 0) {
    return (
      <div className="welcome">
        <h1>Add your papers</h1>
        <p>Choose a folder of PDFs, or drag one in. Your originals stay where they are.</p>
      </div>
    );
  }
  return (
    <div className="hint">
      <p>
        {count(stats.pages - stats.blank_pages, "page")} ready to search
        {stats.blank_pages > 0 && `, ${stats.blank_pages.toLocaleString()} without readable text`}.
        Pick a folder to search only inside it.
      </p>
      <p>
        Try <kbd>climate change nepal</kbd> for all the words, <kbd>"climate change"</kbd> for the
        exact phrase, or <kbd>nepal -india</kbd> to leave something out.
      </p>
    </div>
  );
}

function Importing({ progress: { done, total } }: { progress: Progress }) {
  return (
    <div className="notice" role="status">
      {total ? `Adding ${done.toLocaleString()} of ${total.toLocaleString()}` : "Looking for PDFs"}
      <progress value={total ? done : undefined} max={total || undefined} />
    </div>
  );
}

function Imported({ report, onClose }: { report: Report; onClose: () => void }) {
  const skipped = report.duplicates + report.unchanged;
  return (
    <div className="notice" role="status">
      <button className="close" aria-label="Dismiss" onClick={onClose}>
        ×
      </button>
      Added {count(report.added, "document")}
      {skipped > 0 && `, skipped ${skipped.toLocaleString()} already in the library`}.
      {report.blank_pages > 0 &&
        ` ${count(report.blank_pages, "page")} had no readable text and can't be searched.`}
      {report.failed.length > 0 && (
        <details>
          <summary>{count(report.failed.length, "file")} could not be added</summary>
          <ul>
            {report.failed.map((f) => (
              <li key={f.path}>
                {f.path}: {f.reason}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

interface Opening {
  reading?: Reading;
  onOpen: OpenPage;
  onMenu: DocMenu;
}

interface FoundProps extends FoundIn, Opening {
  onSearchAll: () => void;
}

function Found({ query, folder, results, onSearchAll, ...opening }: FoundProps) {
  const { same_page, across_pages } = results;
  const pages = same_page.reduce((n, d) => n + d.pages.length, 0);
  if (same_page.length + across_pages.length === 0) {
    return (
      <>
        <p className="summary">
          Nothing found for “{query.trim()}”{folder && ` in ${nameOf(folder)}`}.
        </p>
        {folder && <button onClick={onSearchAll}>Search all papers</button>}
      </>
    );
  }
  return (
    <>
      <p className="summary">
        {count(pages, "page")} in {count(same_page.length, "document")}
        {folder && ` in ${nameOf(folder)}`}
      </p>
      <Docs docs={same_page} query={query} {...opening} />
      {across_pages.length > 0 && (
        <>
          <h2>Words found, but on different pages</h2>
          <Docs docs={across_pages} query={query} {...opening} />
        </>
      )}
    </>
  );
}

function Docs({ docs, query, ...opening }: { docs: Doc[]; query: string } & Opening) {
  const [shown, setShown] = useState(DOCS_AT_ONCE);
  return (
    <>
      {docs.slice(0, shown).map((doc) => (
        <DocCard key={doc.id} doc={doc} query={query} {...opening} />
      ))}
      {docs.length > shown && (
        <button className="more" onClick={() => setShown(shown + DOCS_AT_ONCE)}>
          Show more ({(docs.length - shown).toLocaleString()} left)
        </button>
      )}
    </>
  );
}

/** The best page and the first others, in reading order. */
function fewPages({ pages, best_page }: Doc) {
  const others = pages.filter((p) => p !== best_page).slice(0, EXTRACTS_PER_DOC - 1);
  return [best_page, ...others].sort((a, b) => a - b);
}

function DocCard({ doc, query, reading, onOpen, onMenu }: { doc: Doc; query: string } & Opening) {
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
    <article
      onContextMenu={(e) => {
        e.preventDefault();
        onMenu([doc]);
      }}
    >
      <h3>{doc.name}</h3>
      <p className="meta">
        {count(doc.pages.length, "matching page")} of {doc.page_count.toLocaleString()}
        {doc.folder && ` · ${doc.folder}`}
      </p>
      <ol>
        {extracts.map((e) => (
          <li key={e.page}>
            <button
              className="extract"
              aria-current={reading?.doc.id === doc.id && reading.page === e.page}
              onClick={() => onOpen({ doc, page: e.page, query })}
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
