// Calls into the Rust side. Types mirror src-tauri/src/main.rs.
import { Channel, invoke } from "@tauri-apps/api/core";

export interface Stats {
  documents: number;
  pages: number;
  blank_pages: number;
  documents_without_text: number;
}

export interface Doc {
  id: number;
  name: string;
  folder: string;
  page_count: number;
  pages: number[];
  /** Those of them where only the list of references matches. */
  reference_pages: number[];
  best_page: number;
}

/** A document on its own, rather than as a search result. */
export interface DocInfo {
  id: number;
  name: string;
  folder: string;
  page_count: number;
}

/** A library folder. Paths look like "Livestock/Goats"; "" stands for everything. */
export interface Folder {
  path: string;
  documents: number;
}

export interface Watched {
  path: string;
  problem: string | null;
}

export interface Results {
  same_page: Doc[];
  across_pages: Doc[];
}

export interface Extract {
  page: number;
  parts: { text: string; hit: boolean }[];
}

export interface Progress {
  done: number;
  total: number;
}

export interface Report {
  added: number;
  names: string[];
  pages: number;
  duplicates: number;
  unchanged: number;
  failed: { path: string; reason: string }[];
  blank_pages: number;
}

export const stats = () => invoke<Stats>("stats");
export const search = (query: string, folder: string) =>
  invoke<Results>("search", { query, folder });
export const extracts = (doc: number, pages: number[], query: string) =>
  invoke<Extract[]>("extracts", { doc, pages, query });

/** Left, top, right, bottom, as fractions of the page. */
export type Area = [number, number, number, number];

export interface PageHits {
  areas: Area[];
  focus: Area | null;
}

/** Width and height of every page. */
export const pageSizes = (doc: number) => invoke<[number, number][]>("page_sizes", { doc });
export const pageImage = (doc: number, page: number, width: number) =>
  invoke<ArrayBuffer>("page_image", { doc, page, width });
/** With `typing`, the last word may be unfinished. */
export const pageHits = (doc: number, page: number, query: string, typing: boolean) =>
  invoke<PageHits>("page_hits", { doc, page, query, typing });
export interface PageText {
  text: string;
  /** Left, top, right and bottom of each character, in 1/10000 of the page. */
  areas: [number, number, number, number][];
}
export const pageText = (doc: number, page: number) => invoke<PageText>("page_text", { doc, page });
/** Selected text of one page. */
export interface Passage {
  page: number;
  text: string;
}
export const copyPassages = (doc: number, passages: Passage[]) =>
  invoke<void>("copy_passages", { doc, passages });

export interface Note {
  id: number;
  doc: number | null;
  doc_name: string | null;
  doc_pages: number | null;
  title: string;
  body: string;
  changed_at: number;
}
export const notes = () => invoke<Note[]>("notes");
export const createNote = () => invoke<Note>("create_note");
/** The note about a paper. Made if there is none yet. */
export const noteFor = (doc: number) => invoke<Note>("note_for", { doc });
export const saveNote = (id: number, title: string, body: string) =>
  invoke<void>("save_note", { id, title, body });
export const deleteNote = (id: number) => invoke<void>("delete_note", { id });
/** Adds selected text to the note about a paper. */
export const quote = (doc: number, passages: Passage[]) => invoke<Note>("quote", { doc, passages });

export const findIn = (doc: number, query: string) => invoke<number[]>("find_in", { doc, query });

export const folders = () => invoke<Folder[]>("folders");
export const documents = (folder: string) => invoke<DocInfo[]>("documents", { folder });
// These three answer with the path to show next.
export const createFolder = (path: string) => invoke<string>("create_folder", { path });
export const renameFolder = (from: string, to: string) =>
  invoke<string>("rename_folder", { from, to });
export const removeFolder = (path: string) => invoke<string>("remove_folder", { path });
export const moveDocuments = (docs: number[], folder: string) =>
  invoke<void>("move_documents", { docs, folder });
export const reveal = (doc: number) => invoke<void>("reveal", { doc });

export interface Removed extends DocInfo {
  removed_at: number;
}
export const removeDocuments = (docs: number[]) => invoke<void>("remove_documents", { docs });
export const restoreDocuments = (docs: number[]) => invoke<void>("restore_documents", { docs });
export const removed = () => invoke<Removed[]>("removed");

export interface Missing {
  checked: number;
  gone: DocInfo[];
  moved: number;
  unreachable: number;
}
export const missing = () => invoke<Missing>("missing");

export function moveLibrary(path: string, onProgress: (p: Progress) => void) {
  const progress = new Channel<Progress>();
  progress.onmessage = onProgress;
  return invoke<string>("move_library", { path, progress });
}
export const openLibrary = () => invoke<void>("open_library");

export interface About {
  version: string;
  copy_problem: string | null;
  library: {
    stats: Stats;
    home: string;
    bytes: number;
    recent: { name: string; folder: string; added_at: number }[];
    failed: { path: string; reason: string }[];
  };
}
export const about = () => invoke<About>("about");

/** Installs the newest version and restarts. Answers false if there is nothing newer. */
export function update(onPercent: (percent: number) => void) {
  const progress = new Channel<number>();
  progress.onmessage = onPercent;
  return invoke<boolean>("update", { progress });
}

export const watchNews = () => invoke<Report[]>("watch_news");
export const watchFolder = () => invoke<Watched>("watch_folder");
export const setWatchFolder = (path: string) => invoke<void>("set_watch_folder", { path });
export const openWatchFolder = () => invoke<void>("open_watch_folder");

export function importPaths(paths: string[], folder: string, onProgress: (p: Progress) => void) {
  const progress = new Channel<Progress>();
  progress.onmessage = onProgress;
  return invoke<Report>("import_paths", { paths, folder, progress });
}
