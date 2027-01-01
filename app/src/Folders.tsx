import { ask } from "@tauri-apps/plugin-dialog";
import { useState } from "react";
import * as engine from "./engine";
import type { Doc, Folder } from "./engine";
import { branch, childrenOf, join, nameOf, parentOf } from "./paths";
import { popup } from "./menu";

/** Lists next to the folders. */
export type List = "loose" | "removed";
const LIST_NAMES: Record<List, string> = {
  loose: "Not in a folder",
  removed: "Recently removed",
};

interface Props {
  folders: Folder[];
  /** The open folder, or "" for all papers. */
  current: string;
  /** Papers found by the search, when there is one. */
  found?: Doc[];
  onPick: (path: string) => void;
  /** Folders were changed, and this one should now be open. */
  onChanged: (path: string) => void;
  /** How many papers are in no folder, and how many can be restored. */
  loose: number;
  removed: number;
  /** Which of those two lists is being shown. */
  list?: List;
  onList: (list: List) => void;
  refreshing: boolean;
  onRefresh: () => void;
  onError: (message: string) => void;
}

type Editing = { rename: string } | { inside: string };

/** Where you are, and the folders inside it. Searches look only in the open folder. */
export function Folders(props: Props) {
  const { folders, current, found, onPick, onChanged, onError } = props;
  const { loose, removed, list, onList, refreshing, onRefresh } = props;
  const [editing, setEditing] = useState<Editing>();
  const fail = (e: unknown) => onError(String(e));
  const inside = childrenOf(folders, current);

  const finish = (name: string) => {
    const was = editing;
    setEditing(undefined);
    if (!was || !name.trim()) return;
    if (name.includes("/")) return onError("A folder name can't contain “/”.");
    if ("inside" in was) {
      engine.createFolder(join(was.inside, name)).then(() => onChanged(current), fail);
    } else if (name.trim() !== nameOf(was.rename)) {
      engine
        .renameFolder(was.rename, join(parentOf(was.rename), name))
        .then((path) => onChanged(was.rename === current ? path : current), fail);
    }
  };
  const remove = async (path: string) => {
    const papers = folders.find((f) => f.path === path)?.documents ?? 0;
    const where = parentOf(path) ? `move to “${nameOf(parentOf(path))}”` : "stay under All papers";
    const sure =
      papers === 0 ||
      (await ask(`Its papers ${where}. Nothing is deleted.`, {
        title: `Remove the folder “${nameOf(path)}”?`,
        okLabel: "Remove folder",
        cancelLabel: "Cancel",
      }));
    if (!sure) return;
    const up = await engine.removeFolder(path);
    onChanged(path === current ? up : current);
  };
  const menu = (path: string) =>
    popup([
      { text: "Rename", action: () => setEditing({ rename: path }) },
      { text: "Remove folder", action: () => void remove(path).catch(fail) },
    ]).catch(fail);

  const steps = current ? current.split("/") : [];
  const counts = new Map<string, number>();
  for (const doc of found ?? []) {
    const path = branch(current, doc.folder);
    if (path) counts.set(path, (counts.get(path) ?? 0) + 1);
  }

  return (
    <nav aria-label="Folders">
      <div className="crumbs">
        <button className="plain" aria-current={!current && !list} onClick={() => onPick("")}>
          All papers
        </button>
        {steps.map((name, i) => {
          const path = steps.slice(0, i + 1).join("/");
          if (editing && "rename" in editing && editing.rename === path && path === current) {
            return <NameBox key={path} start={name} onDone={finish} />;
          }
          return (
            <span key={path}>
              ›
              <button
                className="plain"
                aria-current={path === current}
                onClick={() => onPick(path)}
                onContextMenu={() => void menu(path)}
              >
                {name}
              </button>
            </span>
          );
        })}
        {list && (
          <span>
            ›<button className="plain" aria-current>
              {LIST_NAMES[list]}
            </button>
          </span>
        )}
        <span className="gap" />
        {current && (
          <button className="plain" aria-label="Folder options" onClick={() => void menu(current)}>
            ⋯
          </button>
        )}
        <button
          className={refreshing ? "plain turning" : "plain"}
          title="Refresh: find papers whose files were deleted from this computer"
          aria-label="Refresh"
          disabled={refreshing}
          onClick={onRefresh}
        >
          <RefreshIcon />
        </button>
        <button
          className="plain"
          title="New folder"
          aria-label="New folder"
          onClick={() => setEditing({ inside: current })}
        >
          +
        </button>
      </div>
      {editing && "inside" in editing && <NameBox start="" onDone={finish} />}
      {found ? (
        counts.size > 0 && (
          <div className="chips">
            {[...counts].map(([path, n]) => (
              <button key={path} title={`Search only in ${nameOf(path)}`} onClick={() => onPick(path)}>
                {nameOf(path)} <span className="count">{n.toLocaleString()}</span>
              </button>
            ))}
          </div>
        )
      ) : list ? null : (
        <ul className="folders">
          {inside.map(({ path, documents }) => (
            <li key={path}>
              {editing && "rename" in editing && editing.rename === path ? (
                <NameBox start={nameOf(path)} onDone={finish} />
              ) : (
                <button
                  className="folder"
                  onClick={() => onPick(path)}
                  onContextMenu={() => void menu(path)}
                >
                  <FolderIcon />
                  <span className="name">{nameOf(path)}</span>
                  <span className="count">{documents.toLocaleString()} ›</span>
                </button>
              )}
            </li>
          ))}
          {!current && loose > 0 && (
            <li>
              <button className="folder" onClick={() => onList("loose")}>
                <FolderIcon />
                <span className="name">{LIST_NAMES.loose}</span>
                <span className="count">{loose.toLocaleString()} ›</span>
              </button>
            </li>
          )}
          {!current && removed > 0 && (
            <li>
              <button className="folder removed" onClick={() => onList("removed")}>
                <BinIcon />
                <span className="name">{LIST_NAMES.removed}</span>
                <span className="count">{removed.toLocaleString()} ›</span>
              </button>
            </li>
          )}
        </ul>
      )}
    </nav>
  );
}

function RefreshIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" aria-hidden="true">
      <path d="M12 7a5 5 0 1 1-1.500-3.600M12 1v3H9" strokeWidth="1.500" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function BinIcon() {
  return (
    <svg width="17" height="14" viewBox="0 0 17 14" fill="none" stroke="currentColor" aria-hidden="true">
      <path d="M3 3h11M6.500 3V1.500h4V3M4.500 3l.6 9.500h6.800l.6-9.500" strokeWidth="1.400" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function FolderIcon() {
  return (
    <svg width="17" height="14" viewBox="0 0 17 14" aria-hidden="true">
      <path
        d="M1 2.5A1.5 1.5 0 0 1 2.5 1h3.2c.4 0 .8.2 1.1.5L8 3h6.5A1.5 1.5 0 0 1 16 4.500v7A1.500 1.500 0 0 1 14.500 13h-12A1.500 1.500 0 0 1 1 11.500z"
        fill="currentColor"
      />
    </svg>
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
