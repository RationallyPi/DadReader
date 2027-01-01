//! The watched folder: PDFs put there are imported by themselves.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use walkdir::WalkDir;

use crate::import::{self, ImportOptions, ImportReport, Job, Progress, Work};
use crate::library::Library;
use crate::{Error, Result};

/// Library folder for PDFs lying loose in the watched folder.
const LOOSE: &str = "Watchlist";

type Stamp = (i64, i64);

/// Looks for new files in one folder. Call [`Watcher::check`] every few seconds.
pub struct Watcher {
    dir: PathBuf,
    /// What the last look found, to tell finished files from ones still being copied.
    before: HashMap<PathBuf, Stamp>,
    /// Files that need nothing more until they change.
    settled: HashMap<PathBuf, Stamp>,
}

impl Watcher {
    pub fn new(dir: impl Into<PathBuf>) -> Self {
        Self {
            dir: dir.into(),
            before: HashMap::new(),
            settled: HashMap::new(),
        }
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    /// Files that are new and have stopped changing since the last check.
    pub fn check(&mut self, library: &Library) -> Result<Vec<PathBuf>> {
        let dir = self.dir.canonicalize().map_err(Error::io(&self.dir))?;
        let own = library.root().canonicalize().ok();
        let mut now = HashMap::new();
        let walk = WalkDir::new(&dir)
            .into_iter()
            .filter_entry(|e| !import::is_clutter(e) && Some(e.path()) != own.as_deref());
        for entry in walk.flatten() {
            if entry.file_type().is_file()
                && import::is_pdf(entry.path())
                && let Ok(meta) = entry.metadata()
            {
                now.insert(entry.into_path(), import::stamp(&meta));
            }
        }
        self.settled.retain(|path, _| now.contains_key(path));
        let mut ready: Vec<_> = now
            .iter()
            .filter(|(path, stamp)| {
                self.settled.get(*path) != Some(stamp) && self.before.get(*path) == Some(stamp)
            })
            .map(|(path, stamp)| (path.clone(), *stamp))
            .collect();
        self.before = now;
        if ready.is_empty() {
            return Ok(vec![]);
        }
        self.settled.extend(ready.iter().cloned());
        let known = library.store().sources()?;
        ready.retain(|(path, stamp)| {
            known
                .get(path.to_string_lossy().as_ref())
                .is_none_or(|s| (s.size, s.modified) != *stamp)
        });
        ready.sort();
        Ok(ready.into_iter().map(|(path, _)| path).collect())
    }

    /// Imports files found by [`Watcher::check`]. A folder inside the watched folder
    /// goes to the library folder of the same name. Files that failed before are
    /// tried again but not reported again.
    pub fn import(
        &self,
        library: &Library,
        files: Vec<PathBuf>,
        progress: impl FnMut(Progress),
    ) -> Result<ImportReport> {
        let dir = self.dir.canonicalize().map_err(Error::io(&self.dir))?;
        let failed_before = library.store().failed_paths()?;
        let jobs = files
            .into_iter()
            .map(|path| {
                let mut folder = import::folder_from(&dir, &path);
                if folder.is_empty() {
                    folder = LOOSE.into();
                }
                Job { path, folder }
            })
            .collect();
        let work = Work {
            jobs,
            failed: vec![],
        };
        let mut report = import::run(library, work, &ImportOptions::default(), progress)?;
        report.failed.retain(|f| !failed_before.contains(&f.path));
        Ok(report)
    }
}
