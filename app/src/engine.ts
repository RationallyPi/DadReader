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
  best_page: number;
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
  pages: number;
  duplicates: number;
  unchanged: number;
  failed: { path: string; reason: string }[];
  blank_pages: number;
}

export const stats = () => invoke<Stats>("stats");
export const search = (query: string) => invoke<Results>("search", { query });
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
export const pageHits = (doc: number, page: number, query: string) =>
  invoke<PageHits>("page_hits", { doc, page, query });

export function importPaths(paths: string[], onProgress: (p: Progress) => void) {
  const progress = new Channel<Progress>();
  progress.onmessage = onProgress;
  return invoke<Report>("import_paths", { paths, progress });
}
