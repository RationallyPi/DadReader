use std::path::PathBuf;

pub type Result<T, E = Error> = std::result::Result<T, E>;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("{path}: {source}")]
    Io {
        path: PathBuf,
        source: std::io::Error,
    },
    #[error("library database: {0}")]
    Database(#[from] rusqlite::Error),
    #[error("search index: {0}")]
    Index(#[from] tantivy::TantivyError),
    #[error("{0}")]
    Pdf(String),
    #[error("{0}")]
    Folder(String),
    #[error("{0}")]
    Home(String),
    #[error("that document is no longer in the library")]
    NoSuchDocument,
    #[error("that note has been deleted")]
    NoSuchNote,
    #[error("this library was made by a newer version of DadReader (format {found})")]
    NewerLibrary { found: i64 },
}

impl Error {
    pub(crate) fn io(path: impl Into<PathBuf>) -> impl FnOnce(std::io::Error) -> Error {
        let path = path.into();
        move |source| Error::Io { path, source }
    }
}
