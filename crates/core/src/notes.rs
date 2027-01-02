//! Notes, and the passages from papers collected in them.
//!
//! Papers are remembered by their contents, not their number in the library, so a note
//! finds its papers again after they were deleted and imported once more.

use rusqlite::{Connection, OptionalExtension, params};

use crate::library::Library;
use crate::{Error, Result};

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct Note {
    pub id: i64,
    /// Empty until it is given one.
    pub title: String,
    pub body: String,
    /// Empty if it is in none.
    pub folder: String,
    /// Seconds since 1970.
    pub changed_at: i64,
    /// Every paper it is about, in the order they were added.
    pub papers: Vec<NotePaper>,
    pub clips: Vec<Clip>,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct NotePaper {
    /// Names its contents.
    pub paper: String,
    /// The document in the library, unless it was removed.
    pub doc: Option<i64>,
    pub name: String,
    pub folder: Option<String>,
    pub page_count: Option<i64>,
    /// Which colour it has in this note. No two papers share one.
    pub color: i64,
}

/// A passage and where it came from.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct Clip {
    pub id: i64,
    pub paper: String,
    pub doc: Option<i64>,
    /// The paper's name.
    pub name: String,
    pub page: i64,
    pub last_page: i64,
    pub passage: String,
    /// What the reader wrote about it.
    pub comment: String,
    pub added_at: i64,
}

fn touch(conn: &Connection, note: i64) -> Result<()> {
    let changed = conn.execute(
        "UPDATE notes SET changed_at = unixepoch() WHERE id = ?1",
        [note],
    )?;
    if changed == 0 {
        return Err(Error::NoSuchNote);
    }
    Ok(())
}

/// The first colour that no paper in the note has.
fn free_color(conn: &Connection, note: i64) -> Result<i64> {
    let mut q =
        conn.prepare_cached("SELECT color FROM note_papers WHERE note = ?1 ORDER BY color")?;
    let mut free = 0;
    for color in q.query_map([note], |r| r.get::<_, i64>(0))? {
        if color? == free {
            free += 1;
        }
    }
    Ok(free)
}

fn attach(conn: &Connection, note: i64, doc: i64) -> Result<()> {
    let added = conn.execute(
        "INSERT INTO note_papers (note, paper, name, color)
         SELECT ?1, hash, name, ?3 FROM live WHERE id = ?2
         ON CONFLICT DO UPDATE SET name = excluded.name",
        [note, doc, free_color(conn, note)?],
    )?;
    if added == 0 {
        return Err(Error::NoSuchDocument);
    }
    Ok(())
}

impl Library {
    /// Every note, last changed first.
    pub fn notes(&self) -> Result<Vec<Note>> {
        self.read_notes(None)
    }

    pub fn note(&self, id: i64) -> Result<Note> {
        self.read_notes(Some(id))?.pop().ok_or(Error::NoSuchNote)
    }

    fn read_notes(&self, only: Option<i64>) -> Result<Vec<Note>> {
        let store = self.store();
        let mut q = store.conn.prepare_cached(
            "SELECT id, title, body, changed_at, folder FROM notes WHERE ?1 IS NULL OR id = ?1
             ORDER BY changed_at DESC, id DESC",
        )?;
        let mut papers = store.conn.prepare_cached(
            "SELECT live.id, note_papers.name, live.folder, live.pages, paper, color
             FROM note_papers LEFT JOIN live ON live.hash = paper
             WHERE note = ?1 ORDER BY note_papers.rowid",
        )?;
        let mut clips = store.conn.prepare_cached(
            "SELECT clips.id, live.id, note_papers.name, page, last_page, passage, comment,
                 clips.added_at, paper
             FROM clips JOIN note_papers USING (note, paper) LEFT JOIN live ON live.hash = paper
             WHERE note = ?1 ORDER BY clips.id",
        )?;
        let rows = q.query_map([only], |r| {
            Ok(Note {
                id: r.get(0)?,
                title: r.get(1)?,
                body: r.get(2)?,
                changed_at: r.get(3)?,
                folder: r.get(4)?,
                papers: Vec::new(),
                clips: Vec::new(),
            })
        })?;
        let mut notes = rows.collect::<Result<Vec<_>, _>>()?;
        for note in &mut notes {
            let rows = papers.query_map([note.id], |r| {
                Ok(NotePaper {
                    doc: r.get(0)?,
                    name: r.get(1)?,
                    folder: r.get(2)?,
                    page_count: r.get(3)?,
                    paper: r.get(4)?,
                    color: r.get(5)?,
                })
            })?;
            note.papers = rows.collect::<Result<_, _>>()?;
            let rows = clips.query_map([note.id], |r| {
                Ok(Clip {
                    id: r.get(0)?,
                    doc: r.get(1)?,
                    name: r.get(2)?,
                    page: r.get(3)?,
                    last_page: r.get(4)?,
                    passage: r.get(5)?,
                    comment: r.get(6)?,
                    added_at: r.get(7)?,
                    paper: r.get(8)?,
                })
            })?;
            note.clips = rows.collect::<Result<_, _>>()?;
        }
        Ok(notes)
    }

    /// Makes an empty note without a title.
    pub fn create_note(&self) -> Result<i64> {
        let store = self.store();
        store
            .conn
            .execute("INSERT INTO notes (title, body) VALUES ('', '')", [])?;
        Ok(store.conn.last_insert_rowid())
    }

    pub fn save_note(&self, id: i64, title: &str, body: &str) -> Result<()> {
        let store = self.store();
        touch(&store.conn, id)?;
        store.conn.execute(
            "UPDATE notes SET title = ?2, body = ?3 WHERE id = ?1",
            params![id, title, body],
        )?;
        Ok(())
    }

    /// Puts a note in a folder, or in none if the name is empty.
    pub fn move_note(&self, id: i64, folder: &str) -> Result<()> {
        let moved = self.store().conn.execute(
            "UPDATE notes SET folder = ?2 WHERE id = ?1",
            params![id, folder.trim()],
        )?;
        if moved == 0 {
            return Err(Error::NoSuchNote);
        }
        Ok(())
    }

    /// Renames a folder of notes. If the new name is taken, the two become one.
    pub fn rename_note_folder(&self, from: &str, to: &str) -> Result<()> {
        self.store().conn.execute(
            "UPDATE notes SET folder = ?2 WHERE folder = ?1",
            params![from, to.trim()],
        )?;
        Ok(())
    }

    pub fn delete_note(&self, id: i64) -> Result<()> {
        let mut store = self.store();
        let tx = store.conn.transaction()?;
        tx.execute("DELETE FROM clips WHERE note = ?1", [id])?;
        tx.execute("DELETE FROM note_papers WHERE note = ?1", [id])?;
        tx.execute("DELETE FROM notes WHERE id = ?1", [id])?;
        tx.commit()?;
        Ok(())
    }

    /// Lists papers in a note. Those already there are left as they are.
    pub fn add_papers(&self, note: i64, docs: &[i64]) -> Result<()> {
        let mut store = self.store();
        let tx = store.conn.transaction()?;
        touch(&tx, note)?;
        for doc in docs {
            attach(&tx, note, *doc)?;
        }
        tx.commit()?;
        Ok(())
    }

    /// Takes a paper off a note, unless the note has passages from it.
    pub fn remove_paper(&self, note: i64, paper: &str) -> Result<()> {
        let store = self.store();
        touch(&store.conn, note)?;
        store.conn.execute(
            "DELETE FROM note_papers WHERE note = ?1 AND paper = ?2 AND NOT EXISTS
                 (SELECT 1 FROM clips WHERE note = ?1 AND paper = note_papers.paper)",
            params![note, paper],
        )?;
        Ok(())
    }

    /// Adds a passage from a document to a note. `pages` are the first and last it is on.
    pub fn add_clip(&self, note: i64, doc: i64, pages: (i64, i64), passage: &str) -> Result<i64> {
        let mut store = self.store();
        let tx = store.conn.transaction()?;
        touch(&tx, note)?;
        attach(&tx, note, doc)?;
        tx.execute(
            "INSERT INTO clips (note, paper, page, last_page, passage, comment)
             SELECT ?1, hash, ?3, ?4, ?5, '' FROM live WHERE id = ?2",
            params![note, doc, pages.0, pages.1, passage],
        )?;
        let id = tx.last_insert_rowid();
        tx.commit()?;
        Ok(id)
    }

    pub fn save_comment(&self, clip: i64, comment: &str) -> Result<()> {
        let store = self.store();
        let note = store
            .conn
            .query_row("SELECT note FROM clips WHERE id = ?1", [clip], |r| r.get(0))
            .optional()?
            .ok_or(Error::NoSuchNote)?;
        store.conn.execute(
            "UPDATE clips SET comment = ?2 WHERE id = ?1",
            params![clip, comment],
        )?;
        touch(&store.conn, note)
    }

    pub fn remove_clip(&self, clip: i64) -> Result<()> {
        self.store()
            .conn
            .execute("DELETE FROM clips WHERE id = ?1", [clip])?;
        Ok(())
    }

    /// Puts a passage back that was removed.
    pub fn restore_clip(&self, note: i64, clip: &Clip) -> Result<()> {
        let mut store = self.store();
        let tx = store.conn.transaction()?;
        touch(&tx, note)?;
        tx.execute(
            "INSERT OR IGNORE INTO note_papers (note, paper, name, color) VALUES (?1, ?2, ?3, ?4)",
            params![note, clip.paper, clip.name, free_color(&tx, note)?],
        )?;
        tx.execute(
            "INSERT OR IGNORE INTO clips
                 (id, note, paper, page, last_page, passage, comment, added_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                clip.id,
                note,
                clip.paper,
                clip.page,
                clip.last_page,
                clip.passage,
                clip.comment,
                clip.added_at
            ],
        )?;
        tx.commit()?;
        Ok(())
    }
}
