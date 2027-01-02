//! DadReader's engine: import PDFs into a local library and search every page.
//!
//! SQLite holds the truth (documents and their page text). The Tantivy index is
//! derived from it and can be thrown away and rebuilt at any time.

mod details;
mod error;
mod folders;
mod highlight;
mod home;
mod import;
mod index;
mod library;
mod marks;
mod notes;
mod pdf;
mod query;
mod removal;
mod store;
mod styles;
mod text;
mod watch;
mod worker;

pub use details::{Details, Recent};
pub use error::{Error, Result};
pub use folders::{DocInfo, Folder};
pub use highlight::PageHits;
pub use import::{Failure, ImportOptions, ImportReport, Progress};
pub use library::{DocResult, Library, SearchResults, Stats};
pub use marks::Mark;
pub use notes::{Clip, Note, NotePaper};
pub use pdf::{Area, Letters};
pub use query::{Atom, Query};
pub use removal::{Missing, Removed};
pub use text::Snippet;
pub use watch::Watcher;
pub use worker::{WorkerCommand, serve_pdf_worker};
