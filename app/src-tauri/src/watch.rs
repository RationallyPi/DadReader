//! Keeps an eye on the watched folder and tells the window what arrived.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use dadreader_core::{ImportReport, Library, Progress, Watcher};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::{Shared, text, with_library};

/// Overrides the folder to watch, for development and tests.
const WATCH_ENV: &str = "DADREADER_WATCH";
const DEFAULT_NAME: &str = "DadReader Watchlist";
const SETTING: &str = "watch";
/// How long removed papers can be restored.
const KEEP_REMOVED_DAYS: i64 = 30;
/// A file is imported once it looks the same twice in a row, this far apart.
const EVERY: Duration = Duration::from_secs(2);
/// Writing notes changes the library all the time, and each copy has to be synced whole.
/// The last changes are copied when the app quits.
const BETWEEN_COPIES: Duration = Duration::from_secs(300);

#[derive(serde::Serialize)]
pub struct Watched {
    path: PathBuf,
    /// Why the folder can't be watched right now.
    problem: Option<String>,
}

fn folder(app: &AppHandle, library: &Library) -> Result<PathBuf, String> {
    if let Some(dir) = std::env::var_os(WATCH_ENV) {
        return Ok(dir.into());
    }
    match library.setting(SETTING).map_err(text)? {
        Some(dir) => Ok(dir.into()),
        None => default_folder(app),
    }
}

fn default_folder(app: &AppHandle) -> Result<PathBuf, String> {
    let documents = app.path().document_dir().map_err(text)?;
    Ok(documents.join(DEFAULT_NAME))
}

pub fn start(app: AppHandle, shared: Shared) {
    std::thread::spawn(move || {
        // A chosen folder that is missing may be on a drive that isn't plugged in,
        // so only the app's own one is made.
        if let Ok(library) = shared.library(&app)
            && let Ok(dir) = folder(&app, library)
            && default_folder(&app).is_ok_and(|default| default == dir)
        {
            let _ = fs::create_dir_all(dir);
        }
        if let Ok(library) = shared.library(&app) {
            tidy(&app, &shared, library);
        }
        let mut watcher = Watcher::new("");
        let mut copies = Copies::default();
        loop {
            if let Ok(library) = shared.library(&app) {
                copies.keep_up(&shared, library);
            }
            // Problems are shown by `watch_folder`; here it only keeps trying.
            let _ = look(&app, &shared, &mut watcher);
            std::thread::sleep(EVERY);
        }
    });
}

/// Work left from before, such as what a new version of the app adds.
fn tidy(app: &AppHandle, shared: &Shared, library: &Library) {
    let _not_while_importing = shared.importing();
    let _ = library.purge(KEEP_REMOVED_DAYS);
    let mut any = false;
    let _ = library.add_styles(|p| {
        any = true;
        let _ = app.emit("upgrade-progress", p);
    });
    if any {
        let _ = app.emit("upgrade-done", ());
    }
}

/// Keeps the copy of the database in the chosen library folder up to date.
#[derive(Default)]
struct Copies {
    saved: Option<i64>,
    before: Option<i64>,
    last: Option<Instant>,
}

impl Copies {
    /// Waits until nothing has changed since the last call.
    fn keep_up(&mut self, shared: &Shared, library: &Library) {
        let now = library.changes().ok();
        let rested = self.last.is_none_or(|t| t.elapsed() > BETWEEN_COPIES);
        if now != self.saved && now == self.before && rested {
            let result = library.save_copy();
            if !matches!(result, Ok(false)) {
                self.last = Some(Instant::now());
            }
            *shared.copy_problem() = result.as_ref().err().map(text);
            if result.is_ok() {
                self.saved = now;
            }
        }
        self.before = now;
    }
}

fn look(app: &AppHandle, shared: &Shared, watcher: &mut Watcher) -> Result<(), String> {
    let library = shared.library(app)?;
    let dir = folder(app, library)?;
    if watcher.dir() != dir {
        *watcher = Watcher::new(dir);
    }
    let files = watcher.check(library).map_err(text)?;
    if files.is_empty() {
        return Ok(());
    }
    let _one_at_a_time = shared.importing();
    let result = watcher.import(library, files, |p: Progress| {
        let _ = app.emit("watch-progress", p);
    });
    let report = result.unwrap_or_else(|e| ImportReport {
        failed: vec![dadreader_core::Failure {
            path: watcher.dir().to_string_lossy().into_owned(),
            reason: e.to_string(),
        }],
        ..Default::default()
    });
    shared.news().push(report);
    app.emit("watch-news", ()).map_err(text)
}

/// Reports since the last call. Kept until asked for, since the window may still be loading.
#[tauri::command]
pub fn watch_news(shared: State<'_, Shared>) -> Vec<ImportReport> {
    std::mem::take(&mut *shared.news())
}

#[tauri::command]
pub async fn watch_folder(app: AppHandle, shared: State<'_, Shared>) -> Result<Watched, String> {
    with_library(app.clone(), &shared, move |library| {
        let path = folder(&app, library)?;
        let problem = fs::read_dir(&path).err().map(text);
        Ok(Watched { path, problem })
    })
    .await
}

#[tauri::command]
pub async fn set_watch_folder(
    app: AppHandle,
    shared: State<'_, Shared>,
    path: PathBuf,
) -> Result<(), String> {
    with_library(app.clone(), &shared, move |library| {
        let home = app.path().home_dir().map_err(text)?;
        if too_wide(&path, &home) {
            return Err("Please choose a folder just for papers, not your whole disk.".into());
        }
        library
            .set_setting(SETTING, &path.to_string_lossy())
            .map_err(text)
    })
    .await
}

/// The home folder, or one that contains it.
fn too_wide(path: &Path, home: &Path) -> bool {
    home.starts_with(path)
}

#[tauri::command]
pub async fn open_watch_folder(app: AppHandle, shared: State<'_, Shared>) -> Result<(), String> {
    with_library(app.clone(), &shared, move |library| {
        tauri_plugin_opener::open_path(folder(&app, library)?, None::<&str>).map_err(text)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refuses_to_watch_everything() {
        let home = Path::new("/Users/dad");
        for wide in ["/", "/Users", "/Users/dad"] {
            assert!(too_wide(Path::new(wide), home), "{wide}");
        }
        assert!(!too_wide(Path::new("/Users/dad/Papers"), home));
        assert!(!too_wide(Path::new("/Volumes/Disk"), home));
    }
}
