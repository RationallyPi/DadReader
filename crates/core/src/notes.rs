//! Notes, on their own or about a document.

use rusqlite::{OptionalExtension, Row, params};

use crate::library::Library;
use crate::{Error, Result};

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct Note {
    pub id: i64,
    /// The document it is about, unless that was removed from the library.
    pub doc: Option<i64>,
    pub doc_name: Option<String>,
    pub doc_pages: Option<i64>,
    pub title: String,
    pub body: String,
    /// Seconds since 1970.
    pub changed_at: i64,
}

const SELECT: &str = "SELECT notes.id, live.id, live.name, live.pages, title, body, changed_at
     FROM notes LEFT JOIN live ON live.id = notes.doc";

fn read(r: &Row) -> rusqlite::Result<Note> {
    Ok(Note {
        id: r.get(0)?,
        doc: r.get(1)?,
        doc_name: r.get(2)?,
        doc_pages: r.get(3)?,
        title: r.get(4)?,
        body: r.get(5)?,
        changed_at: r.get(6)?,
    })
}

impl Library {
    /// Every note, last changed first.
    pub fn notes(&self) -> Result<Vec<Note>> {
        let store = self.store();
        let mut q = store
            .conn
            .prepare(&format!("{SELECT} ORDER BY changed_at DESC, notes.id DESC"))?;
        let rows = q.query_map([], read)?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    fn note(&self, id: i64) -> Result<Note> {
        let store = self.store();
        let found = store
            .conn
            .prepare_cached(&format!("{SELECT} WHERE notes.id = ?1"))?
            .query_row([id], read)
            .optional()?;
        found.ok_or(Error::NoSuchNote)
    }

    /// Makes an empty note.
    pub fn create_note(&self) -> Result<Note> {
        let id = {
            let store = self.store();
            store
                .conn
                .execute("INSERT INTO notes (title, body) VALUES ('', '')", [])?;
            store.conn.last_insert_rowid()
        };
        self.note(id)
    }

    /// The note about a document, made the first time it is asked for.
    pub fn note_for(&self, doc: i64) -> Result<Note> {
        let id = {
            let store = self.store();
            let name = store.doc(doc)?.ok_or(Error::NoSuchDocument)?.name;
            store.conn.execute(
                "INSERT OR IGNORE INTO notes (doc, title, body) VALUES (?1, ?2, '')",
                params![doc, name],
            )?;
            store
                .conn
                .query_row("SELECT id FROM notes WHERE doc = ?1", [doc], |r| r.get(0))?
        };
        self.note(id)
    }

    pub fn save_note(&self, id: i64, title: &str, body: &str) -> Result<()> {
        let changed = self.store().conn.execute(
            "UPDATE notes SET title = ?2, body = ?3, changed_at = unixepoch() WHERE id = ?1",
            params![id, title, body],
        )?;
        if changed == 0 {
            return Err(Error::NoSuchNote);
        }
        Ok(())
    }

    /// Puts a passage at the end of the note about a document.
    pub fn quote(&self, doc: i64, page: i64, passage: &str) -> Result<Note> {
        let note = self.note_for(doc)?;
        let gap = if note.body.trim().is_empty() {
            ""
        } else {
            "\n\n"
        };
        let body = format!("{}{gap}“{passage}” (p. {page})\n", note.body.trim_end());
        self.save_note(note.id, &note.title, &body)?;
        self.note(note.id)
    }

    pub fn delete_note(&self, id: i64) -> Result<()> {
        self.store()
            .conn
            .execute("DELETE FROM notes WHERE id = ?1", [id])?;
        Ok(())
    }
}
