// Right-click menus, drawn by the system.
import { Menu, type MenuOptions } from "@tauri-apps/api/menu";
import * as engine from "./engine";
import type { Folder, Note } from "./engine";
import { labelOf } from "./Notes";

const REVEAL = navigator.userAgent.includes("Mac") ? "Open in Finder" : "Show in Files";
type Items = NonNullable<MenuOptions["items"]>;
const NOTES_SHOWN = 20;
/** In a menu, & marks a shortcut letter unless it is doubled. */
const plain = (text: string) => text.replaceAll("&", "&&");

let last: Menu | undefined;
export async function popup(items: Items) {
  await last?.close();
  last = await Menu.new({ items });
  await last.popup();
}

/** Without a note, a new one is meant. */
type AddTo = (note?: Note) => void;

/** A choice between a new note and the ones there are, last used first. */
const intoNote = (text: string, notes: Note[], onPick: (note?: Note) => void) => ({
  text,
  items: [
    { text: "New note", action: () => onPick() },
    ...(notes.length > 0 ? [{ item: "Separator" as const }] : []),
    ...notes.slice(0, NOTES_SHOWN).map((n) => ({
      text: plain(labelOf(n)),
      action: () => onPick(n),
    })),
  ],
});

/** With a note on screen, adding goes to that one unless another is asked for. */
function addItems(what: string, notes: Note[], current: Note | undefined, onAdd: AddTo): Items {
  const add = what ? `Add ${what} to` : "Add to";
  if (!current) return [intoNote(`${add} note`, notes, onAdd)];
  const rest = notes.filter((n) => n.id !== current.id);
  return [
    { text: `${add} note`, action: () => onAdd(current) },
    intoNote(`${add} another note`, rest, onAdd),
  ];
}

/** Opens the note a paper is in. Asks which one if there are more, and makes one if none. */
function openInNotes(doc: number, notes: Note[], onOpen: (note?: Note) => void) {
  const having = notes.filter((n) => n.papers.some((p) => p.doc === doc));
  const text = "Open in notes";
  if (having.length > 1) return intoNote(text, having, onOpen);
  return { text, action: () => onOpen(having[0]) };
}

interface DocMenu {
  docs: { id: number; folder: string }[];
  folders: Folder[];
  notes: Note[];
  /** The note on screen. */
  current?: Note;
  onNote: AddTo;
  onAdd: AddTo;
  onMoved: () => void;
  onRemove: () => void;
  onError: (message: string) => void;
}

export function docMenu(menu: DocMenu) {
  const { docs, folders, notes, current, onNote, onAdd, onMoved, onRemove, onError } = menu;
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
    items.push(openInNotes(only.id, notes, onNote));
  }
  items.push(...addItems(docs.length > 1 ? `${docs.length} papers` : "", notes, current, onAdd));
  items.push({
    text: docs.length > 1 ? `Move ${docs.length} papers to` : "Move to",
    items: [
      ...folders.map((f) => target(f.path, plain(f.path.replaceAll("/", " › ")))),
      target("", "No folder"),
    ],
  });
  items.push({
    text: docs.length > 1 ? `Remove ${docs.length} papers from library` : "Remove from library",
    action: onRemove,
  });
  popup(items).catch(fail);
}

interface NoteMenu {
  note: Note;
  folders: string[];
  onMove: (folder: string) => void;
  onNewFolder: () => void;
  onDelete: () => void;
}

/** For a right click on a note in the list. */
export function noteMenu({ note, folders, onMove, onNewFolder, onDelete }: NoteMenu) {
  const target = (folder: string, text: string) => ({
    text,
    enabled: folder !== note.folder,
    action: () => onMove(folder),
  });
  return popup([
    {
      text: "Move to",
      items: [
        ...folders.map((f) => target(f, plain(f))),
        target("", "No folder"),
        { item: "Separator" },
        { text: "New folder…", action: onNewFolder },
      ],
    },
    { text: "Delete note", action: onDelete },
  ]);
}

/** For a right click on a passage in a note. */
export function clipMenu(inLibrary: boolean, onOpen: () => void, onRemove: () => void) {
  return popup([
    {
      text: inLibrary ? "Open in source" : "The source is no longer in your library",
      enabled: inLibrary,
      action: onOpen,
    },
    { item: "Separator" },
    { text: "Remove from this note", action: onRemove },
  ]);
}

interface PageMenu {
  doc: number;
  /** Given when text is selected. */
  onCopy?: () => void;
  onHighlight?: () => void;
  notes: Note[];
  /** The note on screen. */
  current?: Note;
  onNote: (note?: Note) => void;
  /** Adds the selected text, or else the paper. */
  onAdd: (note?: Note) => void;
  onError: (message: string) => void;
}

/** For a right click on a page. */
export function pageMenu(menu: PageMenu) {
  const { doc, onCopy, onHighlight, notes, current, onNote, onAdd, onError } = menu;
  const fail = (e: unknown) => onError(String(e));
  const items: Items = [];
  if (onCopy) items.push({ text: "Copy", action: onCopy });
  if (onHighlight) items.push({ text: "Highlight", action: onHighlight });
  items.push(...addItems(onCopy ? "" : "paper", notes, current, onAdd), { item: "Separator" });
  items.push(openInNotes(doc, notes, onNote));
  items.push({ text: REVEAL, action: () => void engine.reveal(doc).catch(fail) });
  popup(items).catch(fail);
}
