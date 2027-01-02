//! The library database: documents, their page text, and what has been imported.

use std::collections::{HashMap, HashSet};
use std::path::Path;

use rusqlite::{Connection, OptionalExtension, Transaction, params};

use crate::text::Page;
use crate::{Error, Result};

const FORMAT: i64 = 7;
/// Added in format 2. Folders are listed here so that empty ones are remembered too.
const FOLDERS: &str = "
CREATE TABLE folders (path TEXT PRIMARY KEY) WITHOUT ROWID;
CREATE TABLE settings (name TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
INSERT INTO folders SELECT DISTINCT folder FROM docs WHERE folder <> '';
";
/// Added in format 3. Removed documents stay in `docs` for a while, so that they can be
/// restored; `live` leaves them out. `changes` counts edits, to know when a copy is stale.
const REMOVAL_AND_STYLES: &str = "
ALTER TABLE docs ADD COLUMN removed_at INTEGER;
ALTER TABLE docs ADD COLUMN styled INTEGER NOT NULL DEFAULT 0;
CREATE VIEW live AS SELECT * FROM docs WHERE removed_at IS NULL;
CREATE TABLE emphasis (
    key      INTEGER PRIMARY KEY,
    headings TEXT NOT NULL,
    bold     TEXT NOT NULL
);
CREATE TABLE changes (n INTEGER NOT NULL);
INSERT INTO changes VALUES (1);
CREATE TRIGGER docs_added AFTER INSERT ON docs BEGIN UPDATE changes SET n = n + 1; END;
CREATE TRIGGER docs_changed AFTER UPDATE OF name, folder, removed_at, styled ON docs
    BEGIN UPDATE changes SET n = n + 1; END;
CREATE TRIGGER docs_deleted AFTER DELETE ON docs BEGIN UPDATE changes SET n = n + 1; END;
CREATE TRIGGER folders_added AFTER INSERT ON folders BEGIN UPDATE changes SET n = n + 1; END;
CREATE TRIGGER folders_deleted AFTER DELETE ON folders BEGIN UPDATE changes SET n = n + 1; END;
";
/// Added in format 4. A document has at most one note.
const NOTES: &str = "
CREATE TABLE notes (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    doc        INTEGER UNIQUE,
    title      TEXT NOT NULL,
    body       TEXT NOT NULL,
    changed_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE TRIGGER notes_added AFTER INSERT ON notes BEGIN UPDATE changes SET n = n + 1; END;
CREATE TRIGGER notes_changed AFTER UPDATE ON notes BEGIN UPDATE changes SET n = n + 1; END;
CREATE TRIGGER notes_deleted AFTER DELETE ON notes BEGIN UPDATE changes SET n = n + 1; END;
";
/// Added in format 5. A note is about any number of papers, and keeps passages from them.
/// Papers are named by their hash, which stays the same when they are imported again.
const CLIPS_AND_MARKS: &str = "
CREATE TABLE note_papers (
    note  INTEGER NOT NULL,
    paper TEXT NOT NULL,
    name  TEXT NOT NULL,
    PRIMARY KEY (note, paper)
);
INSERT INTO note_papers SELECT notes.id, hash, name FROM notes JOIN docs ON docs.id = notes.doc;
ALTER TABLE notes RENAME TO old_notes;
CREATE TABLE notes (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    title      TEXT NOT NULL,
    body       TEXT NOT NULL,
    changed_at INTEGER NOT NULL DEFAULT (unixepoch())
);
INSERT INTO notes SELECT id, title, body, changed_at FROM old_notes;
DROP TABLE old_notes;
CREATE TABLE clips (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    note      INTEGER NOT NULL,
    paper     TEXT NOT NULL,
    page      INTEGER NOT NULL,
    last_page INTEGER NOT NULL,
    passage   TEXT NOT NULL,
    comment   TEXT NOT NULL,
    added_at  INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX clips_by_note ON clips(note);
CREATE TABLE marks (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    paper    TEXT NOT NULL,
    page     INTEGER NOT NULL,
    kind     TEXT NOT NULL,
    color    TEXT NOT NULL,
    shape    TEXT NOT NULL,
    text     TEXT NOT NULL,
    added_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX marks_by_paper ON marks(paper);
CREATE TRIGGER notes_added AFTER INSERT ON notes BEGIN UPDATE changes SET n = n + 1; END;
CREATE TRIGGER notes_changed AFTER UPDATE ON notes BEGIN UPDATE changes SET n = n + 1; END;
CREATE TRIGGER notes_deleted AFTER DELETE ON notes BEGIN UPDATE changes SET n = n + 1; END;
CREATE TRIGGER note_papers_added AFTER INSERT ON note_papers BEGIN UPDATE changes SET n = n + 1; END;
CREATE TRIGGER note_papers_changed AFTER UPDATE ON note_papers BEGIN UPDATE changes SET n = n + 1; END;
CREATE TRIGGER note_papers_deleted AFTER DELETE ON note_papers BEGIN UPDATE changes SET n = n + 1; END;
CREATE TRIGGER clips_added AFTER INSERT ON clips BEGIN UPDATE changes SET n = n + 1; END;
CREATE TRIGGER clips_changed AFTER UPDATE ON clips BEGIN UPDATE changes SET n = n + 1; END;
CREATE TRIGGER clips_deleted AFTER DELETE ON clips BEGIN UPDATE changes SET n = n + 1; END;
CREATE TRIGGER marks_added AFTER INSERT ON marks BEGIN UPDATE changes SET n = n + 1; END;
CREATE TRIGGER marks_changed AFTER UPDATE ON marks BEGIN UPDATE changes SET n = n + 1; END;
CREATE TRIGGER marks_deleted AFTER DELETE ON marks BEGIN UPDATE changes SET n = n + 1; END;
";
/// Added in format 6. Each paper in a note has its own colour, counted from zero.
const PAPER_COLORS: &str = "
ALTER TABLE note_papers ADD COLUMN color INTEGER NOT NULL DEFAULT 0;
UPDATE note_papers SET color = (
    SELECT count(*) FROM note_papers AS p
    WHERE p.note = note_papers.note AND p.rowid < note_papers.rowid
);
";
/// Added in format 7. A folder of notes is there as long as a note is in it.
const NOTE_FOLDERS: &str = "ALTER TABLE notes ADD COLUMN folder TEXT NOT NULL DEFAULT '';";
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
    pub pages: Vec<Page>,
}

/// A removed document that was imported again.
pub struct Restored {
    pub source: Source,
    pub folder: String,
}

pub struct DocRow {
    pub hash: String,
    pub name: String,
    pub folder: String,
    pub pages: i64,
}

impl Store {
    pub fn open(path: &Path) -> Result<Self> {
        let mut store = Self {
            conn: Connection::open(path)?,
        };
        // FULL: the index must never get ahead of the database after a power cut.
        store.conn.execute_batch(
            "PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 5000;",
        )?;
        store.upgrade()?;
        Ok(store)
    }

    pub fn upgrade(&mut self) -> Result<()> {
        let conn = &mut self.conn;
        let found: i64 = conn.pragma_query_value(None, "user_version", |r| r.get(0))?;
        if found > FORMAT {
            return Err(Error::NewerLibrary { found });
        }
        if found < FORMAT {
            let tx = conn.transaction()?;
            if found == 0 {
                tx.execute_batch(SCHEMA)?;
            }
            if found < 2 {
                tx.execute_batch(FOLDERS)?;
            }
            if found < 3 {
                tx.execute_batch(REMOVAL_AND_STYLES)?;
            }
            if found < 4 {
                tx.execute_batch(NOTES)?;
            }
            if found < 5 {
                tx.execute_batch(CLIPS_AND_MARKS)?;
            }
            if found < 6 {
                tx.execute_batch(PAPER_COLORS)?;
            }
            tx.execute_batch(NOTE_FOLDERS)?;
            tx.pragma_update(None, "user_version", FORMAT)?;
            tx.commit()?;
        }
        Ok(())
    }

    pub fn changes(&self) -> Result<i64> {
        Ok(self
            .conn
            .query_row("SELECT n FROM changes", [], |r| r.get(0))?)
    }

    /// A document, unless it has been removed.
    pub fn doc(&self, id: i64) -> Result<Option<DocRow>> {
        Ok(self
            .conn
            .prepare_cached("SELECT hash, name, folder, pages FROM live WHERE id = ?1")?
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

    /// A page as it was indexed. Empty if there is no such page.
    pub fn page(&self, doc: i64, page: i64) -> Result<Page> {
        let found = self
            .conn
            .prepare_cached(
                "SELECT text, coalesce(headings, ''), coalesce(bold, '')
                 FROM pages LEFT JOIN emphasis USING (key) WHERE key = ?1",
            )?
            .query_row([doc * PAGE_SPAN + page], |r| {
                Ok(Page {
                    text: r.get(0)?,
                    headings: r.get(1)?,
                    bold: r.get(2)?,
                })
            })
            .optional()?;
        Ok(found.unwrap_or_default())
    }

    pub fn doc_pages(&self, doc: i64) -> Result<Vec<Page>> {
        let mut q = self.conn.prepare_cached(
            "SELECT text, coalesce(headings, ''), coalesce(bold, '')
             FROM pages LEFT JOIN emphasis USING (key) WHERE key > ?1 AND key < ?2 ORDER BY key",
        )?;
        let rows = q.query_map([doc * PAGE_SPAN, (doc + 1) * PAGE_SPAN], |r| {
            Ok(Page {
                text: r.get(0)?,
                headings: r.get(1)?,
                bold: r.get(2)?,
            })
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    /// Contents of every document, each with whether it has been removed.
    pub fn hashes(&self) -> Result<HashMap<String, bool>> {
        let mut q = self
            .conn
            .prepare("SELECT hash, removed_at IS NOT NULL FROM docs")?;
        let rows = q.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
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
    let blank = doc.pages.iter().filter(|p| is_blank(&p.text)).count();
    tx.prepare_cached(
        "INSERT INTO docs (hash, name, folder, size, pages, blank_pages, styled)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1)",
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
    for (i, page) in doc.pages.iter().enumerate() {
        insert.execute(params![id * PAGE_SPAN + i as i64 + 1, page.text])?;
    }
    insert_emphasis(tx, id, &doc.pages)?;
    insert_source(tx, &doc.source)?;
    Ok(id)
}

/// Notes the headings and bold text of a document that is already there.
pub fn insert_emphasis(tx: &Transaction, doc: i64, pages: &[Page]) -> Result<()> {
    let mut insert = tx.prepare_cached("INSERT OR REPLACE INTO emphasis VALUES (?1, ?2, ?3)")?;
    for (i, page) in pages.iter().enumerate() {
        if !page.headings.is_empty() || !page.bold.is_empty() {
            insert.execute(params![
                doc * PAGE_SPAN + i as i64 + 1,
                page.headings,
                page.bold
            ])?;
        }
    }
    Ok(())
}

pub fn restore(tx: &Transaction, doc: &Restored) -> Result<()> {
    tx.execute(
        "UPDATE docs SET removed_at = NULL, folder = ?2 WHERE hash = ?1",
        [&doc.source.hash, &doc.folder],
    )?;
    if !doc.folder.is_empty() {
        insert_folder(tx, &doc.folder)?;
    }
    insert_source(tx, &doc.source)
}

/// Deletes documents for good. Their sources are kept, so that the watched folder
/// does not bring them back.
pub fn delete_docs(tx: &Transaction, ids: &[i64]) -> Result<()> {
    for id in ids {
        let span = [id * PAGE_SPAN, (id + 1) * PAGE_SPAN];
        tx.execute("DELETE FROM pages WHERE key > ?1 AND key < ?2", span)?;
        tx.execute("DELETE FROM emphasis WHERE key > ?1 AND key < ?2", span)?;
        tx.execute("DELETE FROM docs WHERE id = ?1", [id])?;
    }
    Ok(())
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
