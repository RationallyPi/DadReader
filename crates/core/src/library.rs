use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError, RwLock};

use crate::highlight::{self, PageHits};
use crate::import::{self, ImportOptions, ImportReport, Progress};
use crate::index::{self, DocHit, PageIndex};
use crate::pdf::Letters;
use crate::store::Store;
use crate::text::{self, Snippet};
use crate::worker::{PdfReader, WorkerCommand};
use crate::{Error, Query, Result, home, store};

/// A folder holding the PDFs, the database and the search index.
pub struct Library {
    root: PathBuf,
    /// Where the PDFs and a copy of the database are, if not in `root`.
    pub(crate) chosen_home: RwLock<Option<PathBuf>>,
    store: Mutex<Store>,
    index: PageIndex,
    worker: Option<WorkerCommand>,
    /// Draws the pages being read. Kept running so turning pages is quick.
    viewer: Mutex<PdfReader>,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct DocResult {
    pub id: i64,
    pub name: String,
    pub folder: String,
    pub page_count: i64,
    pub score: f32,
    /// Matching pages, numbered from 1.
    pub pages: Vec<i64>,
    /// Those of them where only the list of references matches.
    pub reference_pages: Vec<i64>,
    /// The one that matches best.
    pub best_page: i64,
}

#[derive(Debug, Default, serde::Serialize)]
pub struct SearchResults {
    /// Documents where one page matches the whole search, best first.
    pub same_page: Vec<DocResult>,
    /// Documents that contain everything searched for, but never on one page.
    pub across_pages: Vec<DocResult>,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct Stats {
    pub documents: i64,
    pub pages: i64,
    pub blank_pages: i64,
    pub documents_without_text: i64,
}

impl Library {
    /// Opens the library in `root`, creating it if needed.
    pub fn open(root: impl Into<PathBuf>) -> Result<Self> {
        let root = root.into();
        fs::create_dir_all(root.join("files")).map_err(Error::io(&root))?;
        let store = Store::open(&root.join("library.db"))?;
        let index_dir = root.join(format!("index-v{}", index::VERSION));
        if !index_dir.join("meta.json").exists() {
            store.mark_all_unindexed()?;
        }
        let chosen = store.setting(home::SETTING)?.map(PathBuf::from);
        let library = Self {
            chosen_home: RwLock::new(chosen),
            index: PageIndex::open(&index_dir)?,
            store: Mutex::new(store),
            root,
            worker: None,
            viewer: Mutex::new(PdfReader::new(None)),
        };
        library.index_leftovers()?;
        library.remove_old_indexes();
        Ok(library)
    }

    /// Read PDFs in separate processes: much faster imports, and safe from crashes.
    pub fn with_worker(mut self, command: WorkerCommand) -> Self {
        self.viewer = Mutex::new(PdfReader::new(Some(command.clone())));
        self.worker = Some(command);
        self
    }

    /// Indexes from earlier versions of the app are only taking up space.
    fn remove_old_indexes(&self) {
        for version in 1..index::VERSION {
            let _ = fs::remove_dir_all(self.root.join(format!("index-v{version}")));
        }
    }

    /// Finish what an interrupted import or a missing index left undone.
    pub(crate) fn index_leftovers(&self) -> Result<()> {
        let mut store = self.store();
        let ids = store.unindexed()?;
        if ids.is_empty() {
            return Ok(());
        }
        let mut writer = self.index.writer()?;
        for id in &ids {
            writer.put(*id, &store.doc_pages(*id)?)?;
        }
        writer.commit()?;
        let tx = store.conn.transaction()?;
        store::mark_indexed(&tx, &ids)?;
        tx.commit()?;
        writer.finish()?;
        self.index.refresh()
    }

    /// Imports files and folders, keeping the folders they are in.
    pub fn import(
        &self,
        paths: &[PathBuf],
        options: &ImportOptions,
        progress: impl FnMut(Progress),
    ) -> Result<ImportReport> {
        let work = import::find(self, paths, options.into);
        import::run(self, work, options, progress)
    }

    /// Searches the whole library.
    pub fn search(&self, query: &Query) -> Result<SearchResults> {
        self.search_in(query, "")
    }

    /// Searches one folder and the folders inside it. An empty name means everything.
    pub fn search_in(&self, query: &Query, folder: &str) -> Result<SearchResults> {
        let within = match folder {
            "" => None,
            folder => Some(self.docs_in(folder)?),
        };
        let hits = self.index.search(query, within.as_ref())?;
        Ok(SearchResults {
            same_page: self.describe(hits.same_page)?,
            across_pages: self.describe(hits.across_pages)?,
        })
    }

    fn describe(&self, hits: Vec<DocHit>) -> Result<Vec<DocResult>> {
        let store = self.store();
        let mut out = Vec::with_capacity(hits.len());
        for hit in hits {
            if let Some(doc) = store.doc(hit.doc)? {
                out.push(DocResult {
                    id: hit.doc,
                    name: doc.name,
                    folder: doc.folder,
                    page_count: doc.pages,
                    score: hit.score,
                    pages: hit.pages,
                    reference_pages: hit.reference_pages,
                    best_page: hit.best_page,
                });
            }
        }
        Ok(out)
    }

    /// Pages of one document that match, or that match any of it if none matches all.
    pub fn find_in(&self, doc: i64, query: &Query) -> Result<Vec<i64>> {
        self.index.find_in(doc, query)
    }

    /// The best extract of one page for this search.
    pub fn snippet(&self, doc: i64, page: i64, query: &Query) -> Result<Snippet> {
        let page = self.store().page(doc, page)?;
        Ok(text::snippet(&page.text, &page.headings, query))
    }

    pub fn page_text(&self, doc: i64, page: i64) -> Result<Option<String>> {
        self.store().page_text(doc, page)
    }

    /// Width and height of each page of a document, in points.
    pub fn page_sizes(&self, doc: i64) -> Result<Vec<(f32, f32)>> {
        let path = self.stored_pdf(doc)?;
        self.viewer().sizes(&path).map_err(Error::Pdf)
    }

    /// One page as a PNG, `width` pixels wide.
    pub fn page_image(&self, doc: i64, page: i64, width: u32) -> Result<Vec<u8>> {
        let path = self.stored_pdf(doc)?;
        self.viewer().image(&path, page, width).map_err(Error::Pdf)
    }

    /// The characters of a page and where they are printed, to select text with.
    pub fn letters(&self, doc: i64, page: i64) -> Result<Letters> {
        let path = self.stored_pdf(doc)?;
        self.viewer().letters(&path, page).map_err(Error::Pdf)
    }

    /// A passage selected on a page, ready to be pasted somewhere else.
    pub fn readable(&self, doc: i64, page: i64, passage: &str) -> Result<String> {
        let page = self.store().page_text(doc, page)?.unwrap_or_default();
        Ok(text::readable(passage, &page))
    }

    /// Where on the page to highlight this search.
    pub fn page_hits(&self, doc: i64, page: i64, query: &Query) -> Result<PageHits> {
        let path = self.stored_pdf(doc)?;
        let stored = self.store().page(doc, page)?;
        let letters = self.viewer().letters(&path, page).map_err(Error::Pdf)?;
        Ok(highlight::locate(
            &stored.text,
            &stored.headings,
            &letters,
            query,
        ))
    }

    /// The file to show for a document: the original if it is still where it was
    /// imported from, otherwise the library's own copy.
    pub fn file_of(&self, doc: i64) -> Result<PathBuf> {
        let sources = {
            let store = self.store();
            let doc = store.doc(doc)?.ok_or(Error::NoSuchDocument)?;
            store.source_paths(&doc.hash)?
        };
        match sources.into_iter().map(PathBuf::from).find(|p| p.exists()) {
            Some(original) => Ok(original),
            None => self.stored_pdf(doc),
        }
    }

    pub fn setting(&self, name: &str) -> Result<Option<String>> {
        self.store().setting(name)
    }

    pub fn set_setting(&self, name: &str, value: &str) -> Result<()> {
        self.store().set_setting(name, value)
    }

    fn stored_pdf(&self, doc: i64) -> Result<PathBuf> {
        let doc = self.store().doc(doc)?.ok_or(Error::NoSuchDocument)?;
        let path = import::stored_path(&self.files_dir(), &doc.hash);
        if !path.exists() {
            return Err(Error::Pdf(format!(
                "The library's copy of “{}” is missing. Add the PDF again to restore it.",
                doc.name
            )));
        }
        Ok(path)
    }

    fn viewer(&self) -> MutexGuard<'_, PdfReader> {
        self.viewer.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub(crate) fn pdf_reader(&self) -> PdfReader {
        PdfReader::new(self.worker.clone())
    }

    pub fn stats(&self) -> Result<Stats> {
        Ok(self.store().conn.query_row(
            "SELECT count(*), coalesce(sum(pages), 0), coalesce(sum(blank_pages), 0),
                    count(*) FILTER (WHERE blank_pages = pages) FROM live",
            [],
            |r| {
                Ok(Stats {
                    documents: r.get(0)?,
                    pages: r.get(1)?,
                    blank_pages: r.get(2)?,
                    documents_without_text: r.get(3)?,
                })
            },
        )?)
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    /// The folder that holds the PDFs.
    pub fn home(&self) -> PathBuf {
        let chosen = self
            .chosen_home
            .read()
            .unwrap_or_else(PoisonError::into_inner);
        chosen.clone().unwrap_or_else(|| self.root.clone())
    }

    pub(crate) fn files_dir(&self) -> PathBuf {
        self.home().join("files")
    }

    /// Folders with the library's own PDFs, which must never be imported.
    pub(crate) fn own_dirs(&self) -> Vec<PathBuf> {
        [self.root.clone(), self.home()]
            .into_iter()
            .filter_map(|dir| dir.canonicalize().ok())
            .collect()
    }

    pub(crate) fn store(&self) -> MutexGuard<'_, Store> {
        self.store.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub(crate) fn index(&self) -> &PageIndex {
        &self.index
    }

    pub(crate) fn refresh(&self) -> Result<()> {
        self.index.refresh()
    }
}
