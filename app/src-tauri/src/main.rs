#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock};

use dadreader_core::{
    ImportOptions, ImportReport, Library, PageHits, Progress, Query, SearchResults, Snippet, Stats,
    WorkerCommand,
};
use tauri::ipc::{Channel, Response};
use tauri::{AppHandle, Manager, State};

const PDF_WORKER: &str = "--pdf-worker";
/// Overrides where the library lives, for development and tests.
const LIBRARY_ENV: &str = "DADREADER_LIBRARY";

/// Opened on first use, off the main thread, because rebuilding an index can take a while.
#[derive(Default, Clone)]
struct Shared(Arc<Inner>);

#[derive(Default)]
struct Inner {
    library: OnceLock<Result<Library, String>>,
    importing: AtomicBool,
}

impl Shared {
    fn library(&self, app: &AppHandle) -> Result<&Library, String> {
        self.0
            .library
            .get_or_init(|| {
                let root = match std::env::var_os(LIBRARY_ENV) {
                    Some(dir) => PathBuf::from(dir),
                    None => app.path().app_data_dir().map_err(text)?.join("Library"),
                };
                let worker = WorkerCommand {
                    program: std::env::current_exe().map_err(text)?,
                    args: vec![PDF_WORKER.into()],
                };
                Ok(Library::open(root).map_err(text)?.with_worker(worker))
            })
            .as_ref()
            .map_err(Clone::clone)
    }
}

fn text(e: impl std::fmt::Display) -> String {
    e.to_string()
}

/// Runs work on a background thread with the library open.
async fn with_library<T: Send + 'static>(
    app: AppHandle,
    shared: &State<'_, Shared>,
    work: impl FnOnce(&Library) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let shared = Shared::clone(shared);
    tauri::async_runtime::spawn_blocking(move || work(shared.library(&app)?))
        .await
        .map_err(text)?
}

#[tauri::command]
async fn stats(app: AppHandle, shared: State<'_, Shared>) -> Result<Stats, String> {
    with_library(app, &shared, |library| library.stats().map_err(text)).await
}

#[tauri::command]
async fn search(
    app: AppHandle,
    shared: State<'_, Shared>,
    query: String,
) -> Result<SearchResults, String> {
    with_library(app, &shared, move |library| {
        library.search(&Query::parse(&query)).map_err(text)
    })
    .await
}

#[derive(serde::Serialize)]
struct Extract {
    page: i64,
    parts: Vec<Part>,
}

#[derive(serde::Serialize)]
struct Part {
    text: String,
    hit: bool,
}

#[tauri::command]
async fn extracts(
    app: AppHandle,
    shared: State<'_, Shared>,
    doc: i64,
    pages: Vec<i64>,
    query: String,
) -> Result<Vec<Extract>, String> {
    with_library(app, &shared, move |library| {
        let query = Query::parse(&query);
        pages
            .into_iter()
            .map(|page| {
                let snippet = library.snippet(doc, page, &query).map_err(text)?;
                Ok(Extract {
                    page,
                    parts: parts(&snippet),
                })
            })
            .collect()
    })
    .await
}

/// Split at the highlights here, because JavaScript counts characters differently from Rust.
fn parts(snippet: &Snippet) -> Vec<Part> {
    let mut out = Vec::new();
    let mut push = |text: &str, hit| {
        if !text.is_empty() {
            out.push(Part {
                text: text.into(),
                hit,
            });
        }
    };
    let mut at = 0;
    for range in &snippet.highlights {
        push(&snippet.text[at..range.start], false);
        push(&snippet.text[range.clone()], true);
        at = range.end;
    }
    push(&snippet.text[at..], false);
    out
}

#[tauri::command]
async fn page_sizes(
    app: AppHandle,
    shared: State<'_, Shared>,
    doc: i64,
) -> Result<Vec<(f32, f32)>, String> {
    with_library(app, &shared, move |l| l.page_sizes(doc).map_err(text)).await
}

/// Raw PNG bytes, which are far quicker to hand over than JSON.
#[tauri::command]
async fn page_image(
    app: AppHandle,
    shared: State<'_, Shared>,
    doc: i64,
    page: i64,
    width: u32,
) -> Result<Response, String> {
    with_library(app, &shared, move |l| {
        l.page_image(doc, page, width)
            .map(Response::new)
            .map_err(text)
    })
    .await
}

#[tauri::command]
async fn page_hits(
    app: AppHandle,
    shared: State<'_, Shared>,
    doc: i64,
    page: i64,
    query: String,
) -> Result<PageHits, String> {
    with_library(app, &shared, move |l| {
        l.page_hits(doc, page, &Query::parse(&query)).map_err(text)
    })
    .await
}

#[tauri::command]
async fn import_paths(
    app: AppHandle,
    shared: State<'_, Shared>,
    paths: Vec<PathBuf>,
    progress: Channel<Progress>,
) -> Result<ImportReport, String> {
    if shared.0.importing.swap(true, Ordering::SeqCst) {
        return Err("An import is already running.".into());
    }
    let result = with_library(app, &shared, move |library| {
        library
            .import(&paths, &ImportOptions::default(), |p| {
                let _ = progress.send(p);
            })
            .map_err(text)
    })
    .await;
    shared.0.importing.store(false, Ordering::SeqCst);
    result
}

fn main() {
    // Imports start this same program again to read PDFs, without a window.
    if std::env::args_os().nth(1).is_some_and(|a| a == PDF_WORKER) {
        if dadreader_core::serve_pdf_worker().is_err() {
            std::process::exit(1);
        }
        return;
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(Shared::default())
        .invoke_handler(tauri::generate_handler![
            stats,
            search,
            extracts,
            page_sizes,
            page_image,
            page_hits,
            import_paths
        ])
        .run(tauri::generate_context!())
        .expect("DadReader could not start");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parts_cover_the_whole_snippet() {
        let snippet = Snippet {
            text: "…in Népal now".into(),
            highlights: vec![3..5, 6..12],
        };
        let parts = parts(&snippet);
        let shown: Vec<_> = parts.iter().map(|p| (p.text.as_str(), p.hit)).collect();
        assert_eq!(
            shown,
            [
                ("…", false),
                ("in", true),
                (" ", false),
                ("Népal", true),
                (" now", false)
            ]
        );
    }
}
