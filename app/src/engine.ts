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

export function importPaths(paths: string[], onProgress: (p: Progress) => void) {
  const progress = new Channel<Progress>();
  progress.onmessage = onProgress;
  return invoke<Report>("import_paths", { paths, progress });
}
