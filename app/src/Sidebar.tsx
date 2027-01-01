import { ask, open } from "@tauri-apps/plugin-dialog";
import { useEffect, useState } from "react";
import * as engine from "./engine";
import type { Folder, Watched } from "./engine";
import { popup } from "./menu";

interface Props {
  folders: Folder[];
  total: number;
  /** The open folder, or "" for all papers. */
  current: string;
  onPick: (path: string) => void;
  /** Folders were changed, and this one should now be open. */
  onChanged: (path: string) => void;
  onError: (message: string) => void;
}

type Editing = { rename: string } | { inside: string };

const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const parentOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));
const join = (parent: string, name: string) => (parent ? `${parent}/${name}` : name);

export function Sidebar({ folders, total, current, onPick, onChanged, onError }: Props) {
  // Top folders start open and deeper ones closed; this remembers the exceptions.
  const [flipped, setFlipped] = useState<ReadonlySet<string>>(new Set());
  const [editing, setEditing] = useState<Editing>();
  const isOpen = (path: string) => !path.includes("/") !== flipped.has(path);
  const flip = (path: string) =>
    setFlipped((old) => {
      const next = new Set(old);
      if (!next.delete(path)) next.add(path);
      return next;
    });

  const shown = folders.filter(({ path }) => {
    for (let up = parentOf(path); up; up = parentOf(up)) if (!isOpen(up)) return false;
    return true;
  });

  const addInside = (path: string) => {
    if (path && !isOpen(path)) flip(path);
    setEditing({ inside: path });
  };
  const finish = (name: string) => {
    const was = editing;
    setEditing(undefined);
    if (!was || !name.trim()) return;
    if (name.includes("/")) return onError("A folder name can't contain “/”.");
    const fail = (e: unknown) => onError(String(e));
    if ("inside" in was) {
      engine.createFolder(join(was.inside, name)).then(onChanged, fail);
    } else if (name.trim() !== nameOf(was.rename)) {
      engine.renameFolder(was.rename, join(parentOf(was.rename), name)).then(onChanged, fail);
    }
  };
  const remove = async ({ path, documents }: Folder) => {
    const where = parentOf(path) ? `move to “${nameOf(parentOf(path))}”` : "stay under All papers";
    const sure =
      documents === 0 ||
      (await ask(`Its papers ${where}. Nothing is deleted.`, {
        title: `Remove the folder “${nameOf(path)}”?`,
        okLabel: "Remove folder",
        cancelLabel: "Cancel",
      }));
    if (sure) onChanged(await engine.removeFolder(path));
  };
  const menu = (folder: Folder) =>
    popup([
      { text: "New folder inside", action: () => addInside(folder.path) },
      { text: "Rename", action: () => setEditing({ rename: folder.path }) },
      { text: "Remove folder", action: () => void remove(folder).catch((e) => onError(String(e))) },
    ]).catch((e) => onError(String(e)));

  const indent = (path: string) => ({ paddingLeft: 8 + 14 * (path.split("/").length - 1) });
  const newInside = editing && "inside" in editing ? editing.inside : undefined;

  return (
    <nav aria-label="Folders">
      <button className="folder" aria-current={current === ""} onClick={() => onPick("")}>
        <span className="name">All papers</span>
        <span className="count">{total.toLocaleString()}</span>
      </button>
      <div className="heading">
        <h2>Folders</h2>
        <button className="plain" aria-label="New folder" title="New folder" onClick={() => addInside("")}>
          +
        </button>
      </div>
      <ul>
        {newInside === "" && (
          <li>
            <NameBox start="" onDone={finish} />
          </li>
        )}
        {shown.map((folder) => {
          const { path, documents } = folder;
          const parent = folders.some((f) => parentOf(f.path) === path);
          return (
            <li key={path}>
              {editing && "rename" in editing && editing.rename === path ? (
                <NameBox start={nameOf(path)} onDone={finish} />
              ) : (
                <div
                  className="folder"
                  aria-current={current === path}
                  style={indent(path)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    void menu(folder);
                  }}
                >
                  <button
                    className="plain arrow"
                    style={{ visibility: parent ? "visible" : "hidden" }}
                    aria-label={`${isOpen(path) ? "Close" : "Open"} ${nameOf(path)}`}
                    aria-expanded={isOpen(path)}
                    onClick={() => flip(path)}
                  >
                    ›
                  </button>
                  <button className="plain name" title={path} onClick={() => onPick(path)}>
                    {nameOf(path)}
                  </button>
                  <span className="count">{documents.toLocaleString()}</span>
                </div>
              )}
              {newInside === path && <NameBox start="" onDone={finish} />}
            </li>
          );
        })}
      </ul>
      <Watch onError={onError} />
    </nav>
  );
}

/** Enter or clicking away keeps the name; Escape drops it. */
function NameBox({ start, onDone }: { start: string; onDone: (name: string) => void }) {
  const [name, setName] = useState(start);
  return (
    <input
      className="naming"
      autoFocus
      aria-label="Folder name"
      placeholder="Folder name"
      value={name}
      onFocus={(e) => e.target.select()}
      onChange={(e) => setName(e.target.value)}
      onBlur={() => onDone(name)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") onDone("");
      }}
    />
  );
}

function Watch({ onError }: { onError: (message: string) => void }) {
  const [watched, setWatched] = useState<Watched>();
  const fail = (e: unknown) => onError(String(e));
  const load = () => void engine.watchFolder().then(setWatched, fail);
  useEffect(() => {
    load();
    // The folder may have been moved or plugged in while the app was in the background.
    window.addEventListener("focus", load);
    return () => window.removeEventListener("focus", load);
  }, []);
  const change = async () => {
    const path = await open({ directory: true, defaultPath: watched?.path });
    if (path) await engine.setWatchFolder(path).then(load);
  };
  if (!watched) return null;
  return (
    <section className="watch">
      <h2>Watchlist folder</h2>
      <p title={watched.path}>{watched.path.split("/").at(-1)}</p>
      {watched.problem ? (
        <p className="bad">Can't be opened: {watched.problem}</p>
      ) : (
        <p>PDFs you put here are added by themselves.</p>
      )}
      <button onClick={() => engine.openWatchFolder().catch(fail)}>Open</button>
      <button onClick={() => void change().catch(fail)}>Change</button>
    </section>
  );
}
