//! Everything that touches MuPDF. Runs inside a worker process; see `worker`.

use std::path::Path;

use mupdf::text_page::{TextBlockType, TextChar, TextCharFlags};
use mupdf::{Colorspace, Document, ImageFormat, Matrix, Page, Rect, TextPageFlags};
use serde::{Deserialize, Serialize};

use crate::styles::Styles;

impl Styles {
    fn add(&mut self, c: char, letter: Option<&TextChar>) {
        match letter {
            Some(l) => self.letter(c, l.size(), l.flags().contains(TextCharFlags::BOLD)),
            None => self.end_line(),
        }
    }
}

/// Widest page image we draw, in pixels, to keep memory in check at high zoom.
const MAX_WIDTH: u32 = 5000;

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

/// A rectangle as fractions of the page: left, top, right, bottom.
pub type Area = [f32; 4];

/// A page's raw text and where each of its characters is printed.
/// Line breaks count as characters and have an empty area.
#[derive(Debug, Default, Serialize, Deserialize)]
pub struct Letters {
    pub text: String,
    pub areas: Vec<Area>,
}

/// A page's raw text, and the parts of it printed to stand out.
#[derive(Debug, Default, Clone, Serialize, Deserialize)]
pub struct PageText {
    pub text: String,
    pub headings: Vec<String>,
    pub bold: Vec<String>,
}

pub fn open(path: &Path) -> Result<Document, PdfError> {
    let name = path
        .to_str()
        .ok_or_else(|| PdfError::Unreadable("file name is not valid text".into()))?;
    let doc = Document::open(name)?;
    if doc.needs_password()? {
        return Err(PdfError::Locked);
    }
    Ok(doc)
}

fn page_count(doc: &Document) -> Result<i32, PdfError> {
    match doc.page_count()? {
        n if n > 0 => Ok(n),
        _ => Err(PdfError::Empty),
    }
}

/// Raw text of each page: one line per printed line, blank line between blocks.
/// A page that cannot be read comes out empty rather than failing the document.
pub fn text(doc: &Document) -> Result<Vec<PageText>, PdfError> {
    let mut styles = Styles::default();
    let pages = (0..page_count(doc)?)
        .map(|n| {
            let mut out = String::new();
            let read = doc.load_page(n).and_then(|page| {
                styles.next_page();
                each_letter(&page, |c, letter| {
                    out.push(c);
                    styles.add(c, letter);
                })
            });
            if read.is_ok() { out } else { String::new() }
        })
        .collect::<Vec<_>>();
    Ok(pages
        .into_iter()
        .zip(styles.emphasis())
        .map(|(text, (headings, bold))| PageText {
            text,
            headings,
            bold,
        })
        .collect())
}

/// Width and height of each page, in points.
pub fn sizes(doc: &Document) -> Result<Vec<(f32, f32)>, PdfError> {
    Ok((0..page_count(doc)?)
        .map(|n| {
            doc.load_page(n)
                .and_then(|p| p.bounds())
                .map(|b| (b.width(), b.height()))
                .ok()
                .filter(|(w, h)| *w > 0.0 && *h > 0.0)
                .unwrap_or((595.0, 842.0))
        })
        .collect())
}

/// Same characters as [`text`] gives for this page (numbered from 1), with their places.
pub fn letters(doc: &Document, number: i64) -> Result<Letters, PdfError> {
    let page = load(doc, number)?;
    let b = page.bounds()?;
    let (w, h) = (b.width().max(1.0), b.height().max(1.0));
    let mut out = Letters::default();
    each_letter(&page, |c, letter| {
        out.text.push(c);
        let area = letter.map(|l| Rect::from(l.quad()));
        out.areas.push(area.map_or([0.0; 4], |r| {
            [
                (r.x0 - b.x0) / w,
                (r.y0 - b.y0) / h,
                (r.x1 - b.x0) / w,
                (r.y1 - b.y0) / h,
            ]
        }));
    })?;
    Ok(out)
}

/// The page (numbered from 1) as a PNG, `width` pixels wide.
pub fn image(doc: &Document, number: i64, width: u32) -> Result<Vec<u8>, PdfError> {
    let page = load(doc, number)?;
    let scale = width.clamp(16, MAX_WIDTH) as f32 / page.bounds()?.width().max(1.0);
    let drawn = page.to_pixmap(
        &Matrix::new_scale(scale, scale),
        &Colorspace::device_rgb(),
        false,
        true,
    )?;
    let mut png = Vec::new();
    drawn.write_to(&mut png, ImageFormat::PNG)?;
    Ok(png)
}

fn load(doc: &Document, number: i64) -> Result<Page, PdfError> {
    let index = i32::try_from(number - 1).unwrap_or(-1);
    if !(0..page_count(doc)?).contains(&index) {
        return Err(PdfError::Unreadable(format!("there is no page {number}")));
    }
    Ok(doc.load_page(index)?)
}

/// Line ends come without a letter.
fn each_letter(
    page: &Page,
    mut visit: impl FnMut(char, Option<&TextChar>),
) -> Result<(), mupdf::Error> {
    let text = page.to_text_page(TextPageFlags::CLIP)?;
    for block in text.blocks() {
        if block.r#type() != TextBlockType::Text {
            continue;
        }
        for line in block.lines() {
            for letter in line.chars() {
                if let Some(c) = letter.char() {
                    visit(c, Some(&letter));
                }
            }
            visit('\n', None);
        }
        visit('\n', None);
    }
    Ok(())
}
