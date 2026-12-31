//! Text extraction with MuPDF.

use std::path::Path;

use mupdf::text_page::TextBlockType;
use mupdf::{Document, TextPageFlags};

#[derive(Debug, thiserror::Error)]
pub enum PdfError {
    #[error("password protected")]
    Locked,
    #[error("not a readable PDF ({0})")]
    Unreadable(String),
    #[error("has no pages")]
    Empty,
}

impl From<mupdf::Error> for PdfError {
    fn from(e: mupdf::Error) -> Self {
        PdfError::Unreadable(e.to_string())
    }
}

/// Raw text of each page: one line per printed line, blank line between blocks.
/// A page that cannot be read yields an empty string rather than failing the document.
pub fn extract(path: &Path) -> Result<Vec<String>, PdfError> {
    let name = path
        .to_str()
        .ok_or_else(|| PdfError::Unreadable("file name is not valid text".into()))?;
    let doc = Document::open(name)?;
    if doc.needs_password()? {
        return Err(PdfError::Locked);
    }
    let count = doc.page_count()?;
    if count <= 0 {
        return Err(PdfError::Empty);
    }
    Ok((0..count)
        .map(|n| page_text(&doc, n).unwrap_or_default())
        .collect())
}

fn page_text(doc: &Document, n: i32) -> Result<String, mupdf::Error> {
    let page = doc.load_page(n)?.to_text_page(TextPageFlags::CLIP)?;
    let mut out = String::new();
    for block in page.blocks() {
        if block.r#type() != TextBlockType::Text {
            continue;
        }
        for line in block.lines() {
            out.extend(line.chars().filter_map(|c| c.char()));
            out.push('\n');
        }
        out.push('\n');
    }
    Ok(out)
}
