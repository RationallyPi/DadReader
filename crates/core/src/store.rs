//! The library database: documents, their page text, and what has been imported.

use std::collections::{HashMap, HashSet};
use std::path::Path;

use rusqlite::{Connection, OptionalExtension, Transaction, params};

use crate::{Error, Result};

const FORMAT: i64 = 2;
/// Added in format 2. Folders are listed here so that empty ones are remembered too.
const FOLDERS: &str = "
CREATE TABLE folders (path TEXT PRIMARY KEY) WITHOUT ROWID;
CREATE TABLE settings (name TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
INSERT INTO folders SELECT DISTINCT folder FROM docs WHERE folder <> '';
";
/// Page rows are keyed `document * PAGE_SPAN + page`, keeping a document's pages together.
const PAGE_SPAN: i64 = 1_000_000;

const SCHEMA: &str = "
CREATE TABLE docs (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    hash        TEXT NOT NULL UNIQUE,
    name        TEXT NOT NULL,
    folder      TEXT NOT NULL,
    size        INTEGER NOT NULL,
    pages       INTEGER NOT NULL,
    blank_pages INTEGER NOT NULL,
    added_at    INTEGER NOT NULL DEFAULT (unixepoch()),
    indexed     INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX docs_unindexed ON docs(id) WHERE indexed = 0;
CREATE TABLE pages (key INTEGER PRIMARY KEY, text TEXT NOT NULL);
CREATE TABLE sources (
    path     TEXT PRIMARY KEY,
    size     INTEGER NOT NULL,
    modified INTEGER NOT NULL,
    hash     TEXT NOT NULL
) WITHOUT ROWID;
CREATE TABLE failures (
    path   TEXT PRIMARY KEY,
    reason TEXT NOT NULL,
    at     INTEGER NOT NULL DEFAULT (unixepoch())
) WITHOUT ROWID;
";

pub struct Store {
    pub conn: Connection,
}

/// Where a file was imported from, to recognise it next time without reading it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Source {
    pub path: String,
    pub size: i64,
    pub modified: i64,
    pub hash: String,
}

pub struct NewDoc {
    pub source: Source,
    pub name: String,
    pub folder: String,
    pub pages: Vec<String>,
}

pub struct DocRow {
    pub hash: String,
    pub name: String,
    pub folder: String,
    pub pages: i64,
}

impl Store {
    pub fn open(path: &Path) -> Result<Self> {
        let mut conn = Connection::open(path)?;
        // FULL: the index must never get ahead of the database after a power cut.
        conn.execute_batch(
            "PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 5000;",
        )?;
        let found: i64 = conn.pragma_query_value(None, "user_version", |r| r.get(0))?;
        if found > FORMAT {
            return Err(Error::NewerLibrary { found });
        }
        if found < FORMAT {
            let tx = conn.transaction()?;
            if found == 0 {
                tx.execute_batch(SCHEMA)?;
            }
            tx.execute_batch(FOLDERS)?;
            tx.pragma_update(None, "user_version", FORMAT)?;
            tx.commit()?;
        }
        Ok(Self { conn })
    }

    pub fn doc(&self, id: i64) -> Result<Option<DocRow>> {
        Ok(self
            .conn
            .prepare_cached("SELECT hash, name, folder, pages FROM docs WHERE id = ?1")?
            .query_row([id], |r| {
                Ok(DocRow {
                    hash: r.get(0)?,
                    name: r.get(1)?,
                    folder: r.get(2)?,
                    pages: r.get(3)?,
                })
            })
            .optional()?)
    }

    pub fn page_text(&self, doc: i64, page: i64) -> Result<Option<String>> {
        Ok(self
            .conn
            .prepare_cached("SELECT text FROM pages WHERE key = ?1")?
            .query_row([doc * PAGE_SPAN + page], |r| r.get(0))
            .optional()?)
    }

    pub fn doc_pages(&self, doc: i64) -> Result<Vec<String>> {
        let mut q = self
            .conn
            .prepare_cached("SELECT text FROM pages WHERE key > ?1 AND key < ?2 ORDER BY key")?;
        let rows = q.query_map([doc * PAGE_SPAN, (doc + 1) * PAGE_SPAN], |r| r.get(0))?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub fn hashes(&self) -> Result<Vec<String>> {
        let mut q = self.conn.prepare("SELECT hash FROM docs")?;
        let rows = q.query_map([], |r| r.get(0))?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub fn sources(&self) -> Result<HashMap<String, Source>> {
        let mut q = self
            .conn
            .prepare("SELECT path, size, modified, hash FROM sources")?;
        let rows = q.query_map([], |r| {
            let path: String = r.get(0)?;
            Ok((
                path.clone(),
                Source {
                    path,
                    size: r.get(1)?,
                    modified: r.get(2)?,
                    hash: r.get(3)?,
                },
            ))
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    /// Where documents with these contents were imported from.
    pub fn source_paths(&self, hash: &str) -> Result<Vec<String>> {
        let mut q = self
            .conn
            .prepare("SELECT path FROM sources WHERE hash = ?1")?;
        let rows = q.query_map([hash], |r| r.get(0))?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub fn failed_paths(&self) -> Result<HashSet<String>> {
        let mut q = self.conn.prepare("SELECT path FROM failures")?;
        let rows = q.query_map([], |r| r.get(0))?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub fn setting(&self, name: &str) -> Result<Option<String>> {
        Ok(self
            .conn
            .query_row("SELECT value FROM settings WHERE name = ?1", [name], |r| {
                r.get(0)
            })
            .optional()?)
    }

    pub fn set_setting(&self, name: &str, value: &str) -> Result<()> {
        self.conn.execute(
            "INSERT OR REPLACE INTO settings VALUES (?1, ?2)",
            [name, value],
        )?;
        Ok(())
    }

    pub fn unindexed(&self) -> Result<Vec<i64>> {
        let mut q = self.conn.prepare("SELECT id FROM docs WHERE indexed = 0")?;
        let rows = q.query_map([], |r| r.get(0))?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub fn mark_all_unindexed(&self) -> Result<()> {
        self.conn.execute("UPDATE docs SET indexed = 0", [])?;
        Ok(())
    }
}

/// Adds a document that still has to be indexed. Pages are numbered from 1.
pub fn insert_doc(tx: &Transaction, doc: &NewDoc) -> Result<i64> {
    let blank = doc.pages.iter().filter(|p| is_blank(p)).count();
    tx.prepare_cached(
        "INSERT INTO docs (hash, name, folder, size, pages, blank_pages)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
    )?
    .execute(params![
        doc.source.hash,
        doc.name,
        doc.folder,
        doc.source.size,
        doc.pages.len() as i64,
        blank as i64
    ])?;
    let id = tx.last_insert_rowid();
    if !doc.folder.is_empty() {
        insert_folder(tx, &doc.folder)?;
    }
    let mut insert = tx.prepare_cached("INSERT INTO pages (key, text) VALUES (?1, ?2)")?;
    for (i, text) in doc.pages.iter().enumerate() {
        insert.execute(params![id * PAGE_SPAN + i as i64 + 1, text])?;
    }
    insert_source(tx, &doc.source)?;
    Ok(id)
}

pub fn insert_folder(tx: &Transaction, path: &str) -> Result<()> {
    tx.prepare_cached("INSERT OR IGNORE INTO folders VALUES (?1)")?
        .execute([path])?;
    Ok(())
}

pub fn insert_source(tx: &Transaction, s: &Source) -> Result<()> {
    tx.prepare_cached("INSERT OR REPLACE INTO sources VALUES (?1, ?2, ?3, ?4)")?
        .execute(params![s.path, s.size, s.modified, s.hash])?;
    tx.prepare_cached("DELETE FROM failures WHERE path = ?1")?
        .execute([&s.path])?;
    Ok(())
}

pub fn insert_failure(tx: &Transaction, path: &str, reason: &str) -> Result<()> {
    tx.prepare_cached("INSERT OR REPLACE INTO failures (path, reason) VALUES (?1, ?2)")?
        .execute([path, reason])?;
    Ok(())
}

pub fn mark_indexed(tx: &Transaction, ids: &[i64]) -> Result<()> {
    let mut q = tx.prepare_cached("UPDATE docs SET indexed = 1 WHERE id = ?1")?;
    for id in ids {
        q.execute([id])?;
    }
    Ok(())
}

/// A page with no real text is probably a scanned picture.
pub fn is_blank(text: &str) -> bool {
    text.chars()
        .filter(|c| c.is_alphanumeric())
        .take(20)
        .count()
        < 20
}
