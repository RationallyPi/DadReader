import { open } from "@tauri-apps/plugin-dialog";
import { useEffect, useRef, useState } from "react";
import * as engine from "./engine";
import type { Progress, Watched } from "./engine";

interface Props {
  /** Goes up whenever the library changes. */
  version: number;
  onClose: () => void;
  onChanged: () => void;
  onError: (message: string) => void;
}

const size = (bytes: number) =>
  bytes < 1e9 ? `${Math.ceil(bytes / 1e6).toLocaleString()} MB` : `${(bytes / 1e9).toFixed(1)} GB`;
const day = (seconds: number) =>
  new Date(seconds * 1000).toLocaleDateString(undefined, { dateStyle: "medium" });

export function About({ version, onClose, onChanged, onError }: Props) {
  const [about, setAbout] = useState<engine.About>();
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
      aria-label="About DadReader"
      onClose={onClose}
      onClick={(e) => e.target === box.current && box.current.close()}
    >
      <div className="about">
        <button className="close" aria-label="Close" onClick={() => box.current!.close()}>
          ×
        </button>
        <h1>DadReader {about?.version}</h1>

        {library && stats && (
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
            {library.recent.length > 0 && (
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
            {library.failed.length > 0 && (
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
          </>
        )}

        {library && (
          <Place
            home={library.home}
            problem={about.copy_problem}
            onError={onError}
            onMoved={onChanged}
          />
        )}
        <Watch onError={onError} />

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
          Pages with your words in a heading come first, then bold text. Papers that only mention
          them in their references come last.
        </p>
        <p className="meta">Free software (AGPL). Source: github.com/RationallyPi/DadReader</p>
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
        Drive, it also gets a copy of your folders and page texts after every change, so the whole
        library can be opened on another Mac. Use it on one Mac at a time.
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
