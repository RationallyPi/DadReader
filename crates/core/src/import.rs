//! Bringing PDFs into the library.
//!
//! Worker threads read files; the calling thread alone writes to the database
//! and index. Work is saved every few seconds, so a crash or quit loses little
//! and importing the same folder again carries on where it stopped.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::{Duration, Instant, UNIX_EPOCH};

use unicode_normalization::UnicodeNormalization;
use walkdir::{DirEntry, WalkDir};

use crate::index::Writer;
use crate::library::Library;
use crate::store::{self, NewDoc, Restored, Source};
use crate::worker::PdfReader;
use crate::{Result, text};

const SAVE_EVERY: Duration = Duration::from_secs(4);

#[derive(Default)]
pub struct ImportOptions<'a> {
    /// Worker threads; 0 picks a number that leaves the computer usable.
    pub threads: usize,
    /// Set to true to stop. Finished documents are kept.
    pub cancel: Option<&'a AtomicBool>,
    /// The library folder to put everything in. Empty for the top level.
    pub into: &'a str,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
pub struct Progress {
    pub done: usize,
    pub total: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct Failure {
    pub path: String,
    pub reason: String,
}

#[derive(Debug, Default, Clone, serde::Serialize)]
pub struct ImportReport {
    pub added: usize,
    /// Names of the documents added.
    pub names: Vec<String>,
    pub pages: usize,
    /// Same contents as a document already in the library.
    pub duplicates: usize,
    /// Imported before from this same place, and unchanged since.
    pub unchanged: usize,
    pub failed: Vec<Failure>,
    /// Pages without readable text, which are probably scans.
    pub blank_pages: usize,
    pub cancelled: bool,
}

/// Files to import, and the ones already known to be impossible.
#[derive(Default)]
pub(crate) struct Work {
    pub jobs: Vec<Job>,
    pub failed: Vec<Failure>,
}

pub(crate) struct Job {
    pub path: PathBuf,
    pub folder: String,
}

enum Outcome {
    Added(NewDoc),
    Restored(Restored, String),
    Duplicate(Source),
    Unchanged,
    Failed(Failure),
}

pub(crate) fn run(
    library: &Library,
    Work { jobs, failed }: Work,
    options: &ImportOptions,
    mut progress: impl FnMut(Progress),
) -> Result<ImportReport> {
    let mut report = ImportReport {
        failed,
        ..Default::default()
    };
    let total = jobs.len() + report.failed.len();
    let mut done = report.failed.len();
    progress(Progress { done, total });

    let (known_sources, known_hashes) = {
        let store = library.store();
        (store.sources()?, store.hashes()?)
    };
    let context = Workers {
        files: library.files_dir(),
        sources: known_sources,
        hashes: Mutex::new(known_hashes),
    };
    let stop = AtomicBool::new(false);
    let stopping = || {
        stop.load(Ordering::Relaxed) || options.cancel.is_some_and(|c| c.load(Ordering::Relaxed))
    };
    let threads = match options.threads {
        0 => std::thread::available_parallelism().map_or(2, |n| (n.get() * 3 / 4).max(1)),
        n => n,
    };

    let mut batch = Batch::new(library)?;
    for failure in &report.failed {
        batch.failures.push(failure.clone());
    }

    std::thread::scope(|scope| -> Result<()> {
        let (job_tx, job_rx) = crossbeam_channel::unbounded::<Job>();
        // Bounded, so fast readers wait for the writer instead of filling memory.
        let (out_tx, out_rx) = crossbeam_channel::bounded::<Outcome>(threads * 2);
        for job in jobs {
            let _ = job_tx.send(job);
        }
        drop(job_tx);
        for _ in 0..threads {
            let (job_rx, out_tx) = (job_rx.clone(), out_tx.clone());
            let (context, stopping) = (&context, &stopping);
            let mut reader = library.pdf_reader();
            scope.spawn(move || {
                for job in job_rx {
                    if stopping() || out_tx.send(context.process(job, &mut reader)).is_err() {
                        break;
                    }
                }
            });
        }
        drop(out_tx);

        let result = (|| {
            for outcome in &out_rx {
                match outcome {
                    Outcome::Added(doc) => {
                        report.added += 1;
                        report.names.push(doc.name.clone());
                        report.pages += doc.pages.len();
                        report.blank_pages += doc
                            .pages
                            .iter()
                            .filter(|p| store::is_blank(&p.text))
                            .count();
                        batch.docs.push(doc);
                    }
                    Outcome::Restored(doc, name) => {
                        report.added += 1;
                        report.names.push(name);
                        batch.restored.push(doc);
                    }
                    Outcome::Duplicate(source) => {
                        report.duplicates += 1;
                        batch.sources.push(source);
                    }
                    Outcome::Unchanged => report.unchanged += 1,
                    Outcome::Failed(failure) => {
                        batch.failures.push(failure.clone());
                        report.failed.push(failure);
                    }
                }
                done += 1;
                progress(Progress { done, total });
                batch.save_if_due()?;
            }
            batch.save()
        })();
        // On an error, release workers blocked on a full channel before the scope joins them.
        stop.store(result.is_err(), Ordering::Relaxed);
        drop(out_rx);
        result
    })?;

    batch.writer.finish()?;
    library.refresh()?;
    report.cancelled = done < total;
    Ok(report)
}

/// Finished work waiting to be saved together.
struct Batch<'a> {
    library: &'a Library,
    writer: Writer,
    docs: Vec<NewDoc>,
    restored: Vec<Restored>,
    sources: Vec<Source>,
    failures: Vec<Failure>,
    pages_waiting: usize,
    saved: Instant,
}

impl<'a> Batch<'a> {
    fn new(library: &'a Library) -> Result<Self> {
        Ok(Self {
            library,
            writer: library.index().writer()?,
            docs: vec![],
            restored: vec![],
            sources: vec![],
            failures: vec![],
            pages_waiting: 0,
            saved: Instant::now(),
        })
    }

    fn save_if_due(&mut self) -> Result<()> {
        self.pages_waiting = self.docs.iter().map(|d| d.pages.len()).sum();
        if self.saved.elapsed() >= SAVE_EVERY || self.pages_waiting >= 20_000 {
            self.save()?;
        }
        Ok(())
    }

    /// Database first, then index, then note that they agree. If we die in
    /// between, the documents are still marked as unindexed and get redone.
    fn save(&mut self) -> Result<()> {
        let mut store = self.library.store();
        let tx = store.conn.transaction()?;
        let mut ids = Vec::with_capacity(self.docs.len());
        for doc in &self.docs {
            ids.push(store::insert_doc(&tx, doc)?);
        }
        for doc in &self.restored {
            store::restore(&tx, doc)?;
        }
        for source in &self.sources {
            store::insert_source(&tx, source)?;
        }
        for failure in &self.failures {
            store::insert_failure(&tx, &failure.path, &failure.reason)?;
        }
        tx.commit()?;
        drop(store); // Searches can run while the index is being written.

        if !ids.is_empty() {
            for (id, doc) in ids.iter().zip(&self.docs) {
                self.writer.put(*id, &doc.pages)?;
            }
            self.writer.commit()?;
            let mut store = self.library.store();
            let tx = store.conn.transaction()?;
            store::mark_indexed(&tx, &ids)?;
            tx.commit()?;
            drop(store);
            self.library.refresh()?;
        }
        self.docs.clear();
        self.restored.clear();
        self.sources.clear();
        self.failures.clear();
        self.saved = Instant::now();
        Ok(())
    }
}

struct Workers {
    files: PathBuf,
    sources: HashMap<String, Source>,
    /// Contents already in the library, and whether they have been removed from it.
    hashes: Mutex<HashMap<String, bool>>,
}

impl Workers {
    fn process(&self, job: Job, reader: &mut PdfReader) -> Outcome {
        let path = job.path.to_string_lossy().into_owned();
        let failed = |reason: String| {
            Outcome::Failed(Failure {
                path: path.clone(),
                reason,
            })
        };
        match catch_unwind(AssertUnwindSafe(|| self.read(&job, &path, reader))) {
            Ok(Ok(outcome)) => outcome,
            Ok(Err(reason)) => failed(reason),
            Err(_) => failed("the PDF reader crashed on this file".into()),
        }
    }

    fn read(&self, job: &Job, path: &str, reader: &mut PdfReader) -> Result<Outcome, String> {
        let meta = fs::metadata(&job.path).map_err(|e| e.to_string())?;
        let (size, modified) = stamp(&meta);
        let name = job.path.file_stem().map_or_else(
            || "Untitled".into(),
            |s| s.to_string_lossy().trim().to_string(),
        );
        let in_use = |hash: &str| self.hashes.lock().unwrap().get(hash) == Some(&false);
        if let Some(s) = self.sources.get(path)
            && (s.size, s.modified) == (size, modified)
            && in_use(&s.hash)
            && stored_path(&self.files, &s.hash).exists()
        {
            return Ok(Outcome::Unchanged);
        }

        let hash = hash_of(&job.path).map_err(|e| e.to_string())?;
        let source = Source {
            path: path.to_string(),
            size,
            modified,
            hash: hash.clone(),
        };
        // Claim the contents, so two copies in one import are read only once.
        let before = self.hashes.lock().unwrap().insert(hash.clone(), false);
        if let Some(removed) = before {
            // Puts the library's copy back if it has gone missing.
            self.keep_copy(&job.path, &hash)
                .map_err(|e| format!("could not copy into the library: {e}"))?;
            return Ok(if removed {
                let folder = job.folder.clone();
                Outcome::Restored(Restored { source, folder }, name)
            } else {
                Outcome::Duplicate(source)
            });
        }
        let pages = reader
            .text(&job.path)
            .and_then(|pages| {
                self.keep_copy(&job.path, &hash)
                    .map_err(|e| format!("could not copy into the library: {e}"))?;
                Ok(text::clean(pages))
            })
            .inspect_err(|_| {
                self.hashes.lock().unwrap().remove(&hash);
            })?;
        Ok(Outcome::Added(NewDoc {
            source,
            name,
            folder: job.folder.clone(),
            pages,
        }))
    }

    fn keep_copy(&self, from: &Path, hash: &str) -> std::io::Result<()> {
        copy_once(from, &stored_path(&self.files, hash))
    }
}

/// Under a temporary name first, so a half-written file never looks finished.
pub(crate) fn copy_once(from: &Path, to: &Path) -> std::io::Result<()> {
    if to.exists() {
        return Ok(());
    }
    fs::create_dir_all(to.parent().expect("stored files have a folder"))?;
    static COPIES: AtomicUsize = AtomicUsize::new(0);
    let copy = COPIES.fetch_add(1, Ordering::Relaxed);
    let partial = to.with_extension(format!("{copy}.partial"));
    fs::copy(from, &partial)?;
    fs::rename(&partial, to)
}

pub(crate) fn hash_of(path: &Path) -> std::io::Result<String> {
    let mut hasher = blake3::Hasher::new();
    hasher.update_reader(fs::File::open(path)?)?;
    Ok(hasher.finalize().to_hex().to_string())
}

pub(crate) fn stored_path(files: &Path, hash: &str) -> PathBuf {
    files.join(&hash[..2]).join(format!("{hash}.pdf"))
}

/// Size and time of last change, which tell whether a file is still the same.
pub(crate) fn stamp(meta: &fs::Metadata) -> (i64, i64) {
    let modified = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_millis() as i64);
    (meta.len() as i64, modified)
}

/// Skips ".DS_Store"-style clutter, including the "._paper.pdf" stubs Macs leave
/// on USB drives, and Safari's unfinished downloads.
pub(crate) fn is_clutter(entry: &DirEntry) -> bool {
    let name = entry.file_name().to_string_lossy();
    entry.depth() > 0 && (name.starts_with('.') || name.ends_with(".download"))
}

/// The folder of `path` as seen from `base`, written the way the library does.
pub(crate) fn folder_from(base: &Path, path: &Path) -> String {
    path.parent()
        .and_then(|p| p.strip_prefix(base).ok())
        .map(|p| p.to_string_lossy().replace('\\', "/").nfc().collect())
        .unwrap_or_default()
}

pub(crate) fn is_pdf(path: &Path) -> bool {
    path.extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("pdf"))
}

/// Every PDF under `paths`, each with its folder relative to what the user picked.
pub(crate) fn find(library: &Library, paths: &[PathBuf], into: &str) -> Work {
    let own = library.own_dirs();
    let mut seen = HashSet::new();
    let mut jobs = Vec::new();
    let mut failed = Vec::new();
    let mut fail = |path: &Path, reason: String| {
        failed.push(Failure {
            path: path.to_string_lossy().into_owned(),
            reason,
        })
    };
    for picked in paths {
        let root = match picked.canonicalize() {
            Ok(root) => root,
            Err(e) => {
                fail(picked, e.to_string());
                continue;
            }
        };
        if root.is_file() && !is_pdf(&root) {
            fail(picked, "not a PDF".into());
            continue;
        }
        let base = if root.is_file() {
            root.parent()
        } else {
            root.parent().or(Some(&root))
        };
        let base = base.unwrap_or(&root).to_path_buf();
        let walk = WalkDir::new(&root)
            .sort_by_file_name()
            .into_iter()
            .filter_entry(|e| {
                !is_clutter(e) && (e.depth() == 0 || !own.iter().any(|dir| dir == e.path()))
            });
        for entry in walk {
            match entry {
                Ok(e) if e.file_type().is_file() && is_pdf(e.path()) => {
                    let path = e.into_path();
                    let folder = match (into, folder_from(&base, &path)) {
                        ("", folder) => folder,
                        (into, folder) if folder.is_empty() => into.to_string(),
                        (into, folder) => format!("{into}/{folder}"),
                    };
                    if seen.insert(path.clone()) {
                        jobs.push(Job { path, folder });
                    }
                }
                Ok(_) => {}
                Err(e) => {
                    let path = e.path().unwrap_or(&root).to_path_buf();
                    fail(&path, e.to_string());
                }
            }
        }
    }
    Work { jobs, failed }
}
