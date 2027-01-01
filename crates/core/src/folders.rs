//! Folders inside the library. Each document is in one folder, or in none.
//!
//! A folder is written as a path such as "Livestock/Goats". Folders exist only in
//! the library: changing them never touches files on disk.

use std::collections::{BTreeMap, HashSet};

use rusqlite::params;
use unicode_normalization::UnicodeNormalization;

use crate::library::Library;
use crate::{Error, Result, store};

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct Folder {
    pub path: String,
    /// Documents in it, counting the folders inside it.
    pub documents: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct DocInfo {
    pub id: i64,
    pub name: String,
    pub folder: String,
    pub page_count: i64,
}

/// True for rows in folder ?1 or anywhere below it. Not LIKE, which ignores case
/// and gives "%" and "_" a meaning.
const INSIDE: &str = "(folder = ?1 OR substr(folder, 1, length(?1) + 1) = ?1 || '/')";

impl Library {
    /// Every folder, each one directly followed by the folders inside it.
    pub fn folders(&self) -> Result<Vec<Folder>> {
        let store = self.store();
        let mut q = store
            .conn
            .prepare("SELECT path, (SELECT count(*) FROM live WHERE folder = path) FROM folders")?;
        let rows = q.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
        let mut totals: BTreeMap<Vec<(String, String)>, i64> = BTreeMap::new();
        for row in rows {
            let (path, documents): (String, i64) = row?;
            let parts: Vec<_> = path
                .split('/')
                .map(|p| (p.to_lowercase(), p.to_string()))
                .collect();
            for depth in 1..=parts.len() {
                *totals.entry(parts[..depth].to_vec()).or_default() += documents;
            }
        }
        Ok(totals
            .into_iter()
            .map(|(parts, documents)| Folder {
                path: parts
                    .into_iter()
                    .map(|(_, name)| name)
                    .collect::<Vec<_>>()
                    .join("/"),
                documents,
            })
            .collect())
    }

    /// Documents in a folder and the folders inside it, by name. Empty for all of them.
    pub fn documents(&self, folder: &str) -> Result<Vec<DocInfo>> {
        let store = self.store();
        let mut q = store.conn.prepare(&format!(
            "SELECT id, name, folder, pages FROM live WHERE ?1 = '' OR {INSIDE}"
        ))?;
        let rows = q.query_map([folder], |r| {
            Ok(DocInfo {
                id: r.get(0)?,
                name: r.get(1)?,
                folder: r.get(2)?,
                page_count: r.get(3)?,
            })
        })?;
        let mut docs = rows.collect::<Result<Vec<_>, _>>()?;
        docs.sort_by_cached_key(|d| (d.name.to_lowercase(), d.id));
        Ok(docs)
    }

    pub(crate) fn docs_in(&self, folder: &str) -> Result<HashSet<i64>> {
        let store = self.store();
        let mut q = store
            .conn
            .prepare_cached(&format!("SELECT id FROM live WHERE {INSIDE}"))?;
        let rows = q.query_map([folder], |r| r.get(0))?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    /// Makes an empty folder and returns its path as stored.
    pub fn create_folder(&self, path: &str) -> Result<String> {
        let path = tidy(path)?;
        self.check_free(&path, None)?;
        self.store()
            .conn
            .execute("INSERT OR IGNORE INTO folders VALUES (?1)", [&path])?;
        Ok(path)
    }

    /// Renames or moves a folder, with everything in it.
    pub fn rename_folder(&self, from: &str, to: &str) -> Result<String> {
        let to = tidy(to)?;
        if to.starts_with(&format!("{from}/")) {
            return Err(Error::Folder("A folder can't go inside itself.".into()));
        }
        self.check_free(&to, Some(from))?;
        self.replace_folder(from, &to)?;
        Ok(to)
    }

    /// Removes a folder but keeps its documents, which move up to the folder above.
    pub fn remove_folder(&self, path: &str) -> Result<String> {
        let parent = path.rsplit_once('/').map_or("", |(parent, _)| parent);
        self.replace_folder(path, parent)?;
        Ok(parent.into())
    }

    /// Puts documents in a folder. Empty takes them out of any folder.
    pub fn move_documents(&self, docs: &[i64], folder: &str) -> Result<()> {
        let mut store = self.store();
        let tx = store.conn.transaction()?;
        if !folder.is_empty() {
            store::insert_folder(&tx, folder)?;
        }
        for doc in docs {
            tx.prepare_cached("UPDATE docs SET folder = ?2 WHERE id = ?1")?
                .execute(params![doc, folder])?;
        }
        Ok(tx.commit()?)
    }

    fn replace_folder(&self, from: &str, to: &str) -> Result<()> {
        if from.is_empty() {
            return Err(Error::Folder("Choose a folder first.".into()));
        }
        // What is left of the path after `from`, put behind `to`.
        let moved = "ltrim(?2 || substr(folder, length(?1) + 1), '/')";
        let mut store = self.store();
        let tx = store.conn.transaction()?;
        tx.execute(
            &format!("UPDATE docs SET folder = {moved} WHERE {INSIDE}"),
            [from, to],
        )?;
        let folders = "(SELECT path AS folder FROM folders)";
        let renamed: Vec<String> = tx
            .prepare(&format!("SELECT {moved} FROM {folders} WHERE {INSIDE}"))?
            .query_map([from, to], |r| r.get(0))?
            .collect::<Result<_, _>>()?;
        tx.execute(
            &format!(
                "DELETE FROM folders WHERE {}",
                INSIDE.replace("folder", "path")
            ),
            [from],
        )?;
        for path in renamed.iter().map(String::as_str).chain([to]) {
            if !path.is_empty() {
                store::insert_folder(&tx, path)?;
            }
        }
        Ok(tx.commit()?)
    }

    /// Two folders whose names differ only in capitals would be confusing.
    fn check_free(&self, path: &str, except: Option<&str>) -> Result<()> {
        let wanted = path.to_lowercase();
        let taken = self
            .folders()?
            .into_iter()
            .any(|f| f.path.to_lowercase() == wanted && Some(f.path.as_str()) != except);
        if taken {
            let name = path.rsplit('/').next().unwrap_or(path);
            return Err(Error::Folder(format!(
                "There is already a folder called “{name}” here."
            )));
        }
        Ok(())
    }
}

fn tidy(path: &str) -> Result<String> {
    let parts: Vec<String> = path.split('/').map(|p| p.trim().nfc().collect()).collect();
    if parts.iter().any(String::is_empty) {
        return Err(Error::Folder("A folder needs a name.".into()));
    }
    Ok(parts.join("/"))
}
