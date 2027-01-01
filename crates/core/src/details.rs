//! What the library holds and how the last imports went, for the About window.

use std::path::{Path, PathBuf};

use crate::Result;
use crate::import::Failure;
use crate::library::{Library, Stats};

const RECENT: i64 = 8;

#[derive(Debug, Clone, serde::Serialize)]
pub struct Recent {
    pub name: String,
    pub folder: String,
    /// Seconds since 1970.
    pub added_at: i64,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct Details {
    pub stats: Stats,
    /// The folder that holds the library.
    pub home: PathBuf,
    /// Space taken by the library's copies of the PDFs.
    pub bytes: i64,
    /// The documents added last, newest first.
    pub recent: Vec<Recent>,
    /// Files that could not be imported and are still there.
    pub failed: Vec<Failure>,
}

impl Library {
    pub fn details(&self) -> Result<Details> {
        let stats = self.stats()?;
        let home = self.home();
        let store = self.store();
        let bytes = store
            .conn
            .query_row("SELECT coalesce(sum(size), 0) FROM live", [], |r| r.get(0))?;
        let recent = store
            .conn
            .prepare("SELECT name, folder, added_at FROM live ORDER BY id DESC LIMIT ?1")?
            .query_map([RECENT], |r| {
                Ok(Recent {
                    name: r.get(0)?,
                    folder: r.get(1)?,
                    added_at: r.get(2)?,
                })
            })?
            .collect::<Result<_, _>>()?;
        let mut failed = store
            .conn
            .prepare("SELECT path, reason FROM failures ORDER BY at DESC, path")?
            .query_map([], |r| {
                Ok(Failure {
                    path: r.get(0)?,
                    reason: r.get(1)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        failed.retain(|f| Path::new(&f.path).exists());
        Ok(Details {
            stats,
            home,
            bytes,
            recent,
            failed,
        })
    }
}
