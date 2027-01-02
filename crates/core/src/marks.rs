//! Highlights, drawings and text that the reader puts on top of pages.
//!
//! They are kept in the library and drawn over the page. The PDF itself never changes.

use rusqlite::params;

use crate::library::Library;
use crate::{Error, Result};

#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct Mark {
    /// Zero for one that isn't saved yet.
    #[serde(default)]
    pub id: i64,
    pub page: i64,
    /// What it is, such as "highlight" or "pen". Only the window needs to know.
    pub kind: String,
    pub color: String,
    /// Where it is on the page, as JSON made by the window.
    pub shape: String,
    /// The words that are marked, or the text that was written.
    pub text: String,
}

impl Library {
    /// Every mark on a document, oldest first.
    pub fn marks(&self, doc: i64) -> Result<Vec<Mark>> {
        let store = self.store();
        let mut q = store.conn.prepare_cached(
            "SELECT marks.id, page, kind, color, shape, text
             FROM marks JOIN live ON live.hash = paper WHERE live.id = ?1 ORDER BY marks.id",
        )?;
        let rows = q.query_map([doc], |r| {
            Ok(Mark {
                id: r.get(0)?,
                page: r.get(1)?,
                kind: r.get(2)?,
                color: r.get(3)?,
                shape: r.get(4)?,
                text: r.get(5)?,
            })
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    /// Saves a mark and returns its number. One that has a number already is replaced, or
    /// put back if it was removed.
    pub fn save_mark(&self, doc: i64, mark: &Mark) -> Result<i64> {
        let store = self.store();
        let saved = store.conn.execute(
            "INSERT INTO marks (id, paper, page, kind, color, shape, text)
             SELECT nullif(?2, 0), hash, ?3, ?4, ?5, ?6, ?7 FROM live WHERE id = ?1
             ON CONFLICT (id) DO UPDATE SET
                 page = excluded.page, color = excluded.color, shape = excluded.shape,
                 text = excluded.text",
            params![
                doc, mark.id, mark.page, mark.kind, mark.color, mark.shape, mark.text
            ],
        )?;
        match (saved, mark.id) {
            (0, _) => Err(Error::NoSuchDocument),
            (_, 0) => Ok(store.conn.last_insert_rowid()),
            (_, id) => Ok(id),
        }
    }

    pub fn remove_mark(&self, id: i64) -> Result<()> {
        self.store()
            .conn
            .execute("DELETE FROM marks WHERE id = ?1", [id])?;
        Ok(())
    }
}
