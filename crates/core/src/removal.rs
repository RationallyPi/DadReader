//! Taking documents out of the library, and finding out which ones are gone from disk.
//!
//! Removing only hides a document. It can be restored until [`Library::purge`] deletes it.
//! The files it was imported from are never touched.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

use walkdir::WalkDir;

use crate::Result;
use crate::folders::DocInfo;
use crate::import::{self, Progress, stored_path};
use crate::library::Library;
use crate::store::{self, Source};

#[derive(Debug, Clone, serde::Serialize)]
pub struct Removed {
    pub id: i64,
    pub name: String,
    pub folder: String,
    pub page_count: i64,
    /// Seconds since 1970.
    pub removed_at: i64,
}

/// What [`Library::missing`] found.
#[derive(Debug, Default, Clone, serde::Serialize)]
pub struct Missing {
    pub checked: usize,
    /// Documents whose original file is gone.
    pub gone: Vec<DocInfo>,
    /// Originals found again under another name or in another folder.
    pub moved: usize,
    /// Originals on a drive that isn't connected.
    pub unreachable: usize,
}

impl Library {
    pub fn remove_documents(&self, ids: &[i64]) -> Result<()> {
        self.set_removed(ids, "unixepoch()")
    }

    pub fn restore_documents(&self, ids: &[i64]) -> Result<()> {
        self.set_removed(ids, "NULL")
    }

    fn set_removed(&self, ids: &[i64], when: &str) -> Result<()> {
        let mut store = self.store();
        let tx = store.conn.transaction()?;
        for id in ids {
            tx.execute(
                &format!("UPDATE docs SET removed_at = {when} WHERE id = ?1"),
                [id],
            )?;
            // Its folder may have been removed in the meantime.
            tx.execute(
                "INSERT OR IGNORE INTO folders SELECT folder FROM live WHERE id = ?1 AND folder <> ''",
                [id],
            )?;
        }
        Ok(tx.commit()?)
    }

    /// Documents that can be restored, the last removed first.
    pub fn removed(&self) -> Result<Vec<Removed>> {
        let store = self.store();
        let mut q = store.conn.prepare(
            "SELECT id, name, folder, pages, removed_at FROM docs
             WHERE removed_at IS NOT NULL ORDER BY removed_at DESC, name",
        )?;
        let rows = q.query_map([], |r| {
            Ok(Removed {
                id: r.get(0)?,
                name: r.get(1)?,
                folder: r.get(2)?,
                page_count: r.get(3)?,
                removed_at: r.get(4)?,
            })
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    /// Deletes the library's copy of documents removed at least this many days ago.
    /// Must not run during an import.
    pub fn purge(&self, days: i64) -> Result<usize> {
        let old: Vec<(i64, String)> = self
            .store()
            .conn
            .prepare("SELECT id, hash FROM docs WHERE removed_at <= unixepoch() - ?1 * 86400")?
            .query_map([days], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<Result<_, _>>()?;
        if old.is_empty() {
            return Ok(0);
        }
        let ids: Vec<i64> = old.iter().map(|(id, _)| *id).collect();
        {
            let mut store = self.store();
            let tx = store.conn.transaction()?;
            store::delete_docs(&tx, &ids)?;
            tx.commit()?;
        }
        let mut writer = self.index().writer()?;
        ids.iter().for_each(|id| writer.delete(*id));
        writer.commit()?;
        writer.finish()?;
        self.refresh()?;
        for (_, hash) in &old {
            let _ = fs::remove_file(stored_path(&self.files_dir(), hash));
        }
        Ok(old.len())
    }

    /// Checks whether the files that documents were imported from still exist. Only looks
    /// at names and sizes, except for files that may be a missing one under a new name.
    /// `user` is the user's own folder, which is too big to search.
    pub fn missing(&self, user: &Path) -> Result<Missing> {
        let docs = self.documents("")?;
        let (sources, hashes) = {
            let store = self.store();
            let mut hashes = HashMap::new();
            for doc in &docs {
                if let Some(row) = store.doc(doc.id)? {
                    hashes.insert(doc.id, row.hash);
                }
            }
            (store.sources()?, hashes)
        };
        let mut by_hash: HashMap<&str, Vec<&Source>> = HashMap::new();
        for source in sources.values() {
            by_hash.entry(&source.hash).or_default().push(source);
        }
        let mut out = Missing {
            checked: docs.len(),
            ..Default::default()
        };
        let mut lost: HashMap<&str, i64> = HashMap::new();
        let mut search = HashSet::new();
        for doc in docs {
            let Some(hash) = hashes.get(&doc.id) else {
                continue;
            };
            let places = by_hash.get(hash.as_str()).map_or(&[][..], Vec::as_slice);
            // Without a known original, or if the system won't say, leave it alone.
            if places.is_empty() || places.iter().any(|s| !is_gone(Path::new(&s.path))) {
                continue;
            }
            let nearby: Vec<PathBuf> = places
                .iter()
                .filter_map(|s| nearest_folder(Path::new(&s.path)))
                .collect();
            if nearby.is_empty() {
                out.unreachable += 1;
                continue;
            }
            search.extend(nearby);
            lost.insert(hash, places[0].size);
            out.gone.push(doc);
        }
        if !out.gone.is_empty() {
            // It may be in any folder that papers came from, or next to one of them.
            search.extend(
                sources
                    .keys()
                    .filter_map(|p| Path::new(p).parent())
                    .filter(|dir| dir.is_dir())
                    .map(Path::to_path_buf),
            );
            let search = places_to_search(search, user);
            let found = self.find_moved(&search, &lost, &sources)?;
            out.moved = found.len();
            out.gone.retain(|d| !found.contains(&hashes[&d.id]));
        }
        Ok(out)
    }

    /// Looks for lost files in these folders, and remembers where they are now.
    fn find_moved(
        &self,
        dirs: &[PathBuf],
        lost: &HashMap<&str, i64>,
        known: &HashMap<String, Source>,
    ) -> Result<HashSet<String>> {
        let own = self.own_dirs();
        let sizes: HashSet<i64> = lost.values().copied().collect();
        let mut found = HashMap::new();
        for dir in dirs {
            let walk = WalkDir::new(dir)
                .into_iter()
                .filter_entry(|e| !import::is_clutter(e) && !own.iter().any(|o| o == e.path()));
            for entry in walk.flatten() {
                let path = entry.path().to_string_lossy().into_owned();
                let Ok(meta) = entry.metadata() else { continue };
                let (size, modified) = import::stamp(&meta);
                if !meta.is_file()
                    || !import::is_pdf(entry.path())
                    || !sizes.contains(&size)
                    || known.contains_key(&path)
                {
                    continue;
                }
                let Ok(hash) = import::hash_of(entry.path()) else {
                    continue;
                };
                if lost.contains_key(hash.as_str()) {
                    found.insert(
                        hash.clone(),
                        Source {
                            path,
                            size,
                            modified,
                            hash,
                        },
                    );
                }
            }
        }
        let mut store = self.store();
        let tx = store.conn.transaction()?;
        for source in found.values() {
            store::insert_source(&tx, source)?;
        }
        tx.commit()?;
        Ok(found.into_keys().collect())
    }

    /// Notes headings and bold text in documents from before the library kept those.
    /// Must not run during an import. Carries on next time if the app quits.
    pub fn add_styles(&self, mut progress: impl FnMut(Progress)) -> Result<()> {
        let todo: Vec<(i64, String)> = self
            .store()
            .conn
            .prepare("SELECT id, hash FROM docs WHERE styled = 0")?
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<Result<_, _>>()?;
        let total = todo.len();
        let threads = std::thread::available_parallelism().map_or(1, |n| n.get().div_ceil(2));
        let mut readers: Vec<_> = (0..threads).map(|_| self.pdf_reader()).collect();
        for (i, batch) in todo.chunks(threads * 12).enumerate() {
            progress(Progress {
                done: i * threads * 12,
                total,
            });
            let files = self.files_dir();
            let read = std::thread::scope(|s| {
                let shares = batch.chunks(batch.len().div_ceil(threads));
                let working: Vec<_> = shares
                    .zip(&mut readers)
                    .map(|(share, reader)| {
                        let files = &files;
                        s.spawn(move || {
                            let mut out = Vec::new();
                            for (id, hash) in share {
                                let path = stored_path(files, hash);
                                // A copy that isn't there now may be back next time.
                                if path.exists() {
                                    let pages = reader.text(&path).unwrap_or_default();
                                    out.push((*id, crate::text::clean(pages)));
                                }
                            }
                            out
                        })
                    })
                    .collect();
                working
                    .into_iter()
                    .flat_map(|t| t.join().unwrap_or_default())
                    .collect::<Vec<_>>()
            });
            let mut store = self.store();
            let tx = store.conn.transaction()?;
            for (id, pages) in &read {
                store::insert_emphasis(&tx, *id, pages)?;
                tx.execute(
                    "UPDATE docs SET styled = 1, indexed = 0 WHERE id = ?1",
                    [id],
                )?;
            }
            tx.commit()?;
        }
        if total > 0 {
            self.index_leftovers()?;
            progress(Progress { done: total, total });
        }
        Ok(())
    }
}

/// True only if the system is sure. A folder we may not look into is not proof.
fn is_gone(path: &Path) -> bool {
    // Older Macs leave ".name.pdf.icloud" for a file that is only in iCloud.
    let in_cloud = path.file_name().is_some_and(|name| {
        path.with_file_name(format!(".{}.icloud", name.to_string_lossy()))
            .exists()
    });
    matches!(path.try_exists(), Ok(false)) && !in_cloud
}

/// These folders and the ones they are in, without any that is inside another. Leaves
/// out folders too big to search: the user's own, those above it, and a whole drive that
/// only holds a folder with papers.
fn places_to_search(dirs: HashSet<PathBuf>, user: &Path) -> Vec<PathBuf> {
    let above = dirs
        .iter()
        .filter_map(|dir| dir.parent())
        .filter(|dir| dir.components().count() > 3);
    let mut all: Vec<PathBuf> = dirs
        .iter()
        .map(PathBuf::as_path)
        .chain(above)
        .filter(|dir| !user.starts_with(dir))
        .map(Path::to_path_buf)
        .collect();
    // Folders sort right before what is inside them.
    all.sort();
    all.dedup_by(|dir, outer| dir.starts_with(outer));
    all
}

/// The closest folder above `path` that still exists, unless that is where drives
/// are attached: then the drive itself is missing, not the file.
fn nearest_folder(path: &Path) -> Option<PathBuf> {
    let dir = path.ancestors().skip(1).find(|dir| dir.is_dir())?;
    let drives = [
        "/",
        "/Volumes",
        "/media",
        "/mnt",
        "/run/media",
        "/Users",
        "/home",
    ];
    let attached_here =
        drives.iter().any(|d| dir == Path::new(d)) || dir.parent() == Some(Path::new("/run/media"));
    (!attached_here).then(|| dir.to_path_buf())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn searches_around_papers_but_not_everything() {
        let places = |dirs: &[&str]| {
            let dirs = dirs.iter().map(PathBuf::from).collect();
            places_to_search(dirs, Path::new("/Users/dad"))
        };
        let paths = |dirs: &[&str]| dirs.iter().map(PathBuf::from).collect::<Vec<_>>();
        assert_eq!(
            places(&[
                "/Users/dad/Documents/Papers/Goats",
                "/Users/dad/Documents/Papers"
            ]),
            paths(&["/Users/dad/Documents"])
        );
        assert_eq!(
            places(&["/Users/dad/Papers"]),
            paths(&["/Users/dad/Papers"])
        );
        assert_eq!(places(&["/Users/dad"]), paths(&[]));
        assert_eq!(
            places(&["/Volumes/Disk/Papers"]),
            paths(&["/Volumes/Disk/Papers"])
        );
        assert_eq!(places(&["/Volumes/Disk"]), paths(&["/Volumes/Disk"]));
    }
}
