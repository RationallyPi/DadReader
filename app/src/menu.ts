// Right-click menus, drawn by the system.
import { Menu, type MenuOptions } from "@tauri-apps/api/menu";
import * as engine from "./engine";
import type { Folder } from "./engine";

const REVEAL = navigator.userAgent.includes("Mac") ? "Open in Finder" : "Show in Files";
type Items = NonNullable<MenuOptions["items"]>;

let last: Menu | undefined;
export async function popup(items: Items) {
  await last?.close();
  last = await Menu.new({ items });
  await last.popup();
}

interface DocMenu {
  docs: { id: number; folder: string }[];
  folders: Folder[];
  onNote: () => void;
  onMoved: () => void;
  onRemove: () => void;
  onError: (message: string) => void;
}

export function docMenu({ docs, folders, onNote, onMoved, onRemove, onError }: DocMenu) {
  const fail = (e: unknown) => onError(String(e));
  const moveTo = (path: string) =>
    engine
      .moveDocuments(
        docs.map((d) => d.id),
        path,
      )
      .then(onMoved, fail);
  const target = (path: string, text: string) => ({
    text,
    enabled: docs.some((d) => d.folder !== path),
    action: () => void moveTo(path),
  });
  const [only] = docs;
  const items: Items = [];
  if (only && docs.length === 1) {
    items.push({ text: REVEAL, action: () => void engine.reveal(only.id).catch(fail) });
    items.push({ text: "Open in notes", action: onNote });
  }
  items.push({
    text: docs.length > 1 ? `Move ${docs.length} papers to` : "Move to",
    items: [
      ...folders.map((f) => target(f.path, f.path.replaceAll("/", " › "))),
      target("", "No folder"),
    ],
  });
  items.push({
    text: docs.length > 1 ? `Remove ${docs.length} papers from library` : "Remove from library",
    action: onRemove,
  });
  popup(items).catch(fail);
}

interface PageMenu {
  doc: number;
  /** Given when text is selected. */
  onCopy?: () => void;
  onQuote?: () => void;
  onNote: () => void;
  onError: (message: string) => void;
}

/** For a right click on a page. */
export function pageMenu({ doc, onCopy, onQuote, onNote, onError }: PageMenu) {
  const fail = (e: unknown) => onError(String(e));
  const items: Items = [];
  if (onCopy) items.push({ text: "Copy", action: onCopy });
  if (onQuote) items.push({ text: "Add to notes", action: onQuote });
  if (items.length > 0) items.push({ item: "Separator" });
  items.push({ text: "Open in notes", action: onNote });
  items.push({ text: REVEAL, action: () => void engine.reveal(doc).catch(fail) });
  popup(items).catch(fail);
}
