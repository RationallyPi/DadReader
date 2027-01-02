import { open } from "@tauri-apps/plugin-dialog";
import { useEffect, useRef, useState } from "react";
import * as engine from "./engine";
import type { Progress, Watched } from "./engine";

interface Props {
  /** Goes up whenever the library changes. */
  version: number;
  /** The folder that is open, which papers are added to. */
  target: string;
  /** Whether an import is running. */
  busy: boolean;
  onImport: (folder: boolean) => void;
  onClose: () => void;
  onChanged: () => void;
  onError: (message: string) => void;
}

const size = (bytes: number) =>
  bytes < 1e9 ? `${Math.ceil(bytes / 1e6).toLocaleString()} MB` : `${(bytes / 1e9).toFixed(1)} GB`;
const day = (seconds: number) =>
  new Date(seconds * 1000).toLocaleDateString(undefined, { dateStyle: "medium" });

const SECTIONS = ["Import", "Library", "Search tips", "About"] as const;

export function Settings({ version, target, busy, onImport, onClose, onChanged, onError }: Props) {
  const [about, setAbout] = useState<engine.About>();
  const [section, setSection] = useState<(typeof SECTIONS)[number]>("Import");
  const box = useRef<HTMLDialogElement>(null);
  useEffect(() => box.current!.showModal(), []);
  useEffect(() => {
    engine.about().then(setAbout, (e) => onError(String(e)));
  }, [version, onError]);
  const library = about?.library;
  const stats = library?.stats;

  return (
    <dialog
      ref={box}
      aria-label="Settings"
      onClose={onClose}
      onClick={(e) => e.target === box.current && box.current.close()}
    >
      <div className="settings">
        <nav>
          <h1>Settings</h1>
          {SECTIONS.map((s) => (
            <button
              key={s}
              className="plain"
              aria-current={s === section}
              onClick={() => setSection(s)}
            >
              {s}
            </button>
          ))}
        </nav>
        <div className="about" key={section}>
          <button className="close" aria-label="Close" onClick={() => box.current!.close()}>
            ×
          </button>

          {section === "Import" && (
            <>
              <h2>Import papers</h2>
              <p>
                Choose PDFs or a whole folder, or drag them into the window. They go into{" "}
                {target ? `“${target}”, the folder you have open` : "All papers"}. Your originals
                stay where they are.
              </p>
              <p className="buttons">
                <button disabled={busy} onClick={() => onImport(false)}>
                  Choose PDFs…
                </button>
                <button disabled={busy} onClick={() => onImport(true)}>
                  Choose a folder…
                </button>
              </p>
              <Watch onError={onError} />
              {library && library.failed.length > 0 && (
                <>
                  <h2>Could not be imported</h2>
                  <ul>
                    {library.failed.map((f) => (
                      <li key={f.path}>
                        {f.path}
                        <span className="meta bad">{f.reason}</span>
                      </li>
                    ))}
                  </ul>
                </>
              )}
              {library && library.recent.length > 0 && (
                <>
                  <h2>Added last</h2>
                  <ul>
                    {library.recent.map((r, i) => (
                      <li key={i}>
                        {r.name}
                        <span className="meta">
                          {day(r.added_at)}
                          {r.folder && ` · ${r.folder}`}
                        </span>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </>
          )}

          {section === "Library" && library && stats && (
            <>
              <h2>Your library</h2>
              <dl>
                <dt>Papers</dt>
                <dd>{stats.documents.toLocaleString()}</dd>
                <dt>Pages ready to search</dt>
                <dd>{(stats.pages - stats.blank_pages).toLocaleString()}</dd>
                <dt>Pages without readable text</dt>
                <dd>{stats.blank_pages.toLocaleString()}</dd>
                <dt>Space used by PDFs</dt>
                <dd>{size(library.bytes)}</dd>
              </dl>
              <Place
                home={library.home}
                problem={about.copy_problem}
                onError={onError}
                onMoved={onChanged}
              />
            </>
          )}

          {section === "Search tips" && (
            <>
              <h2>Searching</h2>
              <dl className="tips">
                <dt>
                  <kbd>climate change nepal</kbd>
                </dt>
                <dd>all the words on one page</dd>
                <dt>
                  <kbd>"climate change"</kbd>
                </dt>
                <dd>the exact phrase</dd>
                <dt>
                  <kbd>drought OR flood</kbd>
                </dt>
                <dd>either word</dd>
                <dt>
                  <kbd>nepal -india</kbd>
                </dt>
                <dd>leaves out papers that mention India</dd>
              </dl>
              <p>
                Pages with your words in a heading come first, then bold text. Papers that only
                mention them in their references come last.
              </p>
            </>
          )}

          {section === "About" && (
            <>
              <h2>DadReader {about?.version}</h2>
              <p>A library for research papers that stays on your computer.</p>
              <p className="meta">
                Free software (AGPL). Source: github.com/RationallyPi/DadReader
              </p>
            </>
          )}
        </div>
      </div>
    </dialog>
  );
}

interface PlaceProps {
  home: string;
  problem: string | null;
  onMoved: () => void;
  onError: (message: string) => void;
}

function Place({ home, problem, onMoved, onError }: PlaceProps) {
  const [moving, setMoving] = useState<Progress>();
  const fail = (e: unknown) => onError(String(e));
  const move = async () => {
    const path = await open({ directory: true, title: "Where should the library be kept?" });
    if (!path) return;
    setMoving({ done: 0, total: 0 });
    try {
      await engine.moveLibrary(path, setMoving);
      onMoved();
    } finally {
      setMoving(undefined);
    }
  };
  return (
    <>
      <h2>Where your library is kept</h2>
      <p>
        Holds DadReader's copy of every PDF. In a folder of your choice, such as one in iCloud
        Drive, it also gets a copy of your folders, notes and page texts, so the whole library can
        be opened on another Mac. Quit DadReader here before you do: that saves the latest changes.
      </p>
      <p className="path">{home}</p>
      {problem && <p className="bad">The copy there is out of date: {problem}</p>}
      <p className="buttons">
        <button onClick={() => engine.openLibrary().catch(fail)}>Open folder</button>
        <button disabled={!!moving} onClick={() => void move().catch(fail)}>
          {moving
            ? `Moving ${moving.done.toLocaleString()} of ${moving.total.toLocaleString()}…`
            : "Move or open another…"}
        </button>
      </p>
    </>
  );
}

function Watch({ onError }: { onError: (message: string) => void }) {
  const [watched, setWatched] = useState<Watched>();
  const fail = (e: unknown) => onError(String(e));
  const load = () => engine.watchFolder().then(setWatched, fail);
  useEffect(() => void load(), []);
  const change = async () => {
    const path = await open({ directory: true, defaultPath: watched?.path });
    if (path) await engine.setWatchFolder(path).then(load);
  };
  if (!watched) return null;
  return (
    <>
      <h2>Watchlist folder</h2>
      <p>PDFs you put in this folder are added by themselves.</p>
      <p className={watched.problem ? "path bad" : "path"}>
        {watched.path}
        {watched.problem && ` can't be opened: ${watched.problem}`}
      </p>
      <p className="buttons">
        <button onClick={() => engine.openWatchFolder().catch(fail)}>Open folder</button>
        <button onClick={() => void change().catch(fail)}>Choose another</button>
      </p>
    </>
  );
}
