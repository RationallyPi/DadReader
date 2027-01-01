#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod update;
mod watch;

use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};

use dadreader_core::{
    Details, DocInfo, Folder, ImportOptions, ImportReport, Library, Missing, PageHits, Progress,
    Query, Removed, SearchResults, Snippet, Stats, WorkerCommand,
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
    importing: Mutex<()>,
    news: Mutex<Vec<ImportReport>>,
    /// Why the chosen library folder could not be brought up to date.
    copy_problem: Mutex<Option<String>>,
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

    /// Held during an import. Another one waits for its turn.
    fn importing(&self) -> MutexGuard<'_, ()> {
        self.0.importing.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn copy_problem(&self) -> MutexGuard<'_, Option<String>> {
        self.0
            .copy_problem
            .lock()
            .unwrap_or_else(|e| e.into_inner())
    }

    fn news(&self) -> MutexGuard<'_, Vec<ImportReport>> {
        self.0.news.lock().unwrap_or_else(|e| e.into_inner())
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
    folder: String,
) -> Result<SearchResults, String> {
    with_library(app, &shared, move |library| {
        library
            .search_in(&Query::parse(&query), &folder)
            .map_err(text)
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
    typing: bool,
) -> Result<PageHits, String> {
    with_library(app, &shared, move |l| {
        let query = if typing {
            Query::parse_typing(&query)
        } else {
            Query::parse(&query)
        };
        l.page_hits(doc, page, &query).map_err(text)
    })
    .await
}

/// Pages of one document that match what is typed into its own search box.
#[tauri::command]
async fn find_in(
    app: AppHandle,
    shared: State<'_, Shared>,
    doc: i64,
    query: String,
) -> Result<Vec<i64>, String> {
    with_library(app, &shared, move |l| {
        l.find_in(doc, &Query::parse_typing(&query)).map_err(text)
    })
    .await
}

#[tauri::command]
async fn remove_documents(
    app: AppHandle,
    shared: State<'_, Shared>,
    docs: Vec<i64>,
) -> Result<(), String> {
    with_library(app, &shared, move |l| {
        l.remove_documents(&docs).map_err(text)
    })
    .await
}

#[tauri::command]
async fn restore_documents(
    app: AppHandle,
    shared: State<'_, Shared>,
    docs: Vec<i64>,
) -> Result<(), String> {
    with_library(app, &shared, move |l| {
        l.restore_documents(&docs).map_err(text)
    })
    .await
}

#[tauri::command]
async fn removed(app: AppHandle, shared: State<'_, Shared>) -> Result<Vec<Removed>, String> {
    with_library(app, &shared, |l| l.removed().map_err(text)).await
}

/// Papers whose original file is no longer there. Changes nothing in the library.
#[tauri::command]
async fn missing(app: AppHandle, shared: State<'_, Shared>) -> Result<Missing, String> {
    let user = app.path().home_dir().map_err(text)?;
    with_library(app, &shared, move |l| l.missing(&user).map_err(text)).await
}

#[tauri::command]
async fn move_library(
    app: AppHandle,
    shared: State<'_, Shared>,
    path: PathBuf,
    progress: Channel<Progress>,
) -> Result<PathBuf, String> {
    let queue = Shared::clone(&shared);
    with_library(app, &shared, move |l| {
        let _not_while_importing = queue.importing();
        l.set_home(&path, |p| {
            let _ = progress.send(p);
        })
        .map_err(text)
    })
    .await
}

#[tauri::command]
async fn open_library(app: AppHandle, shared: State<'_, Shared>) -> Result<(), String> {
    with_library(app, &shared, |l| {
        tauri_plugin_opener::open_path(l.home(), None::<&str>).map_err(text)
    })
    .await
}

#[tauri::command]
async fn import_paths(
    app: AppHandle,
    shared: State<'_, Shared>,
    paths: Vec<PathBuf>,
    folder: String,
    progress: Channel<Progress>,
) -> Result<ImportReport, String> {
    let queue = Shared::clone(&shared);
    with_library(app, &shared, move |library| {
        let _one_at_a_time = queue.importing();
        let options = ImportOptions {
            into: &folder,
            ..Default::default()
        };
        library
            .import(&paths, &options, |p| {
                let _ = progress.send(p);
            })
            .map_err(text)
    })
    .await
}

#[derive(serde::Serialize)]
struct About {
    version: String,
    library: Details,
    copy_problem: Option<String>,
}

#[tauri::command]
async fn about(app: AppHandle, shared: State<'_, Shared>) -> Result<About, String> {
    let version = app.package_info().version.to_string();
    let copy_problem = shared.copy_problem().clone();
    with_library(app, &shared, |l| {
        Ok(About {
            version,
            copy_problem,
            library: l.details().map_err(text)?,
        })
    })
    .await
}

#[tauri::command]
async fn folders(app: AppHandle, shared: State<'_, Shared>) -> Result<Vec<Folder>, String> {
    with_library(app, &shared, |l| l.folders().map_err(text)).await
}

#[tauri::command]
async fn documents(
    app: AppHandle,
    shared: State<'_, Shared>,
    folder: String,
) -> Result<Vec<DocInfo>, String> {
    with_library(app, &shared, move |l| l.documents(&folder).map_err(text)).await
}

#[tauri::command]
async fn create_folder(
    app: AppHandle,
    shared: State<'_, Shared>,
    path: String,
) -> Result<String, String> {
    with_library(app, &shared, move |l| l.create_folder(&path).map_err(text)).await
}

#[tauri::command]
async fn rename_folder(
    app: AppHandle,
    shared: State<'_, Shared>,
    from: String,
    to: String,
) -> Result<String, String> {
    with_library(app, &shared, move |l| {
        l.rename_folder(&from, &to).map_err(text)
    })
    .await
}

#[tauri::command]
async fn remove_folder(
    app: AppHandle,
    shared: State<'_, Shared>,
    path: String,
) -> Result<String, String> {
    with_library(app, &shared, move |l| l.remove_folder(&path).map_err(text)).await
}

#[tauri::command]
async fn move_documents(
    app: AppHandle,
    shared: State<'_, Shared>,
    docs: Vec<i64>,
    folder: String,
) -> Result<(), String> {
    with_library(app, &shared, move |l| {
        l.move_documents(&docs, &folder).map_err(text)
    })
    .await
}

/// Selects the document in Finder, or in the file manager on other systems.
#[tauri::command]
async fn reveal(app: AppHandle, shared: State<'_, Shared>, doc: i64) -> Result<(), String> {
    with_library(app, &shared, move |l| {
        let file = l.file_of(doc).map_err(text)?;
        tauri_plugin_opener::reveal_item_in_dir(file).map_err(text)
    })
    .await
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
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(Shared::default())
        .setup(|app| {
            let shared = Shared::clone(&app.state::<Shared>());
            watch::start(app.handle().clone(), shared);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            stats,
            search,
            extracts,
            page_sizes,
            page_image,
            page_hits,
            import_paths,
            folders,
            documents,
            create_folder,
            rename_folder,
            remove_folder,
            move_documents,
            find_in,
            remove_documents,
            restore_documents,
            removed,
            missing,
            move_library,
            open_library,
            reveal,
            about,
            update::update,
            watch::watch_news,
            watch::watch_folder,
            watch::set_watch_folder,
            watch::open_watch_folder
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
