//! Where the library is kept.
//!
//! The PDFs can live in a folder of the user's choosing, such as one that syncs to the cloud.
//! The database in use and the search index stay in the app's own folder: a sync
//! service that copies a database while it is being written can ruin it. The chosen
//! folder gets a finished copy of the database after every change instead, which is
//! enough to open the library on another computer.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::PoisonError;

use rusqlite::{Connection, MAIN_DB, OpenFlags};

use crate::import::{Progress, copy_once, stored_path};
use crate::library::Library;
use crate::{Error, Result};

pub(crate) const SETTING: &str = "home";
/// Made inside the folder the user picks.
const NAME: &str = "DadReader Library";
const DATABASE: &str = "library.db";

impl Library {
    /// Moves the PDFs to a new folder inside `dir`. If `dir` already holds a library and
    /// this one is empty, opens that one instead. Returns the library's new place.
    pub fn set_home(&self, dir: &Path, mut progress: impl FnMut(Progress)) -> Result<PathBuf> {
        let dir = dir.canonicalize().map_err(Error::io(dir))?;
        let to = if dir.join(DATABASE).exists() && dir.file_name().is_some_and(|n| n == NAME) {
            dir
        } else {
            dir.join(NAME)
        };
        let from = self.home();
        if self.own_dirs().iter().any(|own| to.starts_with(own)) {
            return Err(Error::Home("The library is already there.".into()));
        }
        if to.join(DATABASE).exists() {
            return self.adopt(to);
        }

        fs::create_dir_all(&to).map_err(Error::io(&to))?;
        let hashes: Vec<String> = self.store().hashes()?.into_keys().collect();
        let total = hashes.len();
        let (old, new) = (from.join("files"), to.join("files"));
        for (done, hash) in hashes.iter().enumerate() {
            progress(Progress { done, total });
            let (from, to) = (stored_path(&old, hash), stored_path(&new, hash));
            if from.exists() {
                copy_once(&from, &to).map_err(Error::io(&to))?;
            }
        }
        self.remember_home(&to)?;
        // Only now that everything is in its new place.
        for hash in &hashes {
            if stored_path(&new, hash).exists() {
                let _ = fs::remove_file(stored_path(&old, hash));
            }
        }
        if from != self.root() {
            let _ = fs::remove_file(from.join(DATABASE));
        }
        remove_empty(&old);
        remove_empty(&from);
        self.save_copy()?;
        progress(Progress { done: total, total });
        Ok(to)
    }

    fn remember_home(&self, to: &Path) -> Result<()> {
        self.set_setting(SETTING, &to.to_string_lossy())?;
        *self
            .chosen_home
            .write()
            .unwrap_or_else(PoisonError::into_inner) = Some(to.into());
        Ok(())
    }

    /// Switches to the library kept in `from`.
    fn adopt(&self, from: PathBuf) -> Result<PathBuf> {
        let mut store = self.store();
        let notes: i64 = store
            .conn
            .query_row("SELECT count(*) FROM notes", [], |r| r.get(0))?;
        if notes > 0 || !store.hashes()?.is_empty() {
            return Err(Error::Home(format!(
                "There is already a DadReader library in {}. Choose another folder.",
                from.display()
            )));
        }
        let watched = store.setting("watch")?;
        store
            .conn
            .restore(MAIN_DB, from.join(DATABASE), None::<fn(_)>)?;
        store.upgrade()?;
        // These belong to the computer the library came from.
        store.conn.execute_batch(
            "DELETE FROM sources; DELETE FROM failures; DELETE FROM settings WHERE name = 'watch';",
        )?;
        if let Some(watched) = watched {
            store.set_setting("watch", &watched)?;
        }
        store.mark_all_unindexed()?;
        drop(store);
        self.remember_home(&from)?;
        self.index_leftovers()?;
        Ok(from)
    }

    /// Brings the copy of the database in the chosen folder up to date.
    /// Returns whether there was anything to do.
    pub fn save_copy(&self) -> Result<bool> {
        let home = self.home();
        if home == self.root() {
            return Ok(false);
        }
        let copy = home.join(DATABASE);
        if changes_in(&copy) == Some(self.store().changes()?) {
            return Ok(false);
        }
        let partial = home.join("library.partial");
        let _ = fs::remove_file(&partial);
        // A connection of its own, so that searches don't wait.
        let conn = Connection::open(self.root().join(DATABASE))?;
        conn.execute("VACUUM INTO ?1", [partial.to_string_lossy()])?;
        fs::rename(&partial, &copy).map_err(Error::io(&copy))?;
        Ok(true)
    }

    pub fn changes(&self) -> Result<i64> {
        self.store().changes()
    }
}

fn changes_in(copy: &Path) -> Option<i64> {
    let conn = Connection::open_with_flags(copy, OpenFlags::SQLITE_OPEN_READ_ONLY).ok()?;
    conn.query_row("SELECT n FROM changes", [], |r| r.get(0))
        .ok()
}

/// Removes a folder and the folders in it, as far as they are empty.
fn remove_empty(dir: &Path) {
    for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
        if entry.file_type().is_ok_and(|t| t.is_dir()) {
            let _ = fs::remove_dir(entry.path());
        }
    }
    let _ = fs::remove_dir(dir);
}
