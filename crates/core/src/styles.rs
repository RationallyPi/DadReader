//! Finds headings and bold text from how letters are printed.
//!
//! Journals differ: some set headings larger, some bold at the size of the text.
//! So each document is measured against its own ordinary text.

use std::collections::{HashMap, HashSet};

/// Headings are at least this much larger than the text, unless they are bold.
const LARGER: f32 = 1.12;
/// Bold headings are not smaller than the text. Bold table cells usually are.
const AS_LARGE: f32 = 0.95;
/// Anything longer is a paragraph in a large font.
const MOST_WORDS: usize = 40;
/// A heading on this many pages is printed at the top of every page.
const RUNNING: usize = 3;
/// With more of the document than this in bold, bold means nothing.
const MOST_BOLD: f32 = 0.3;

#[derive(Default)]
pub struct Styles {
    pages: Vec<Vec<Line>>,
    line: Line,
}

#[derive(Default)]
struct Line {
    text: String,
    /// Bold stretches within the line.
    bold: Vec<String>,
    in_bold: bool,
    letters: usize,
    bold_letters: usize,
    sizes: f32,
}

impl Line {
    fn size(&self) -> f32 {
        self.sizes / self.letters.max(1) as f32
    }

    fn is_bold(&self) -> bool {
        self.bold_letters * 10 >= self.letters * 8
    }
}

/// Headings and bold text of one page.
type Emphasis = (Vec<String>, Vec<String>);

impl Styles {
    pub fn next_page(&mut self) {
        self.pages.push(vec![]);
        self.line = Line::default();
    }

    pub fn letter(&mut self, c: char, size: f32, bold: bool) {
        let line = &mut self.line;
        line.text.push(c);
        if c.is_alphanumeric() {
            line.letters += 1;
            line.sizes += size;
            line.bold_letters += usize::from(bold);
        }
        if bold {
            if !line.in_bold {
                line.bold.push(String::new());
            }
            line.bold.last_mut().expect("just added").push(c);
        }
        line.in_bold = bold;
    }

    pub fn end_line(&mut self) {
        let line = std::mem::take(&mut self.line);
        if line.letters > 0
            && let Some(page) = self.pages.last_mut()
        {
            page.push(line);
        }
    }

    pub fn emphasis(self) -> Vec<Emphasis> {
        let lines = || self.pages.iter().flatten();
        let mut sizes: HashMap<i32, usize> = HashMap::new();
        for line in lines() {
            *sizes.entry((line.size() * 2.0).round() as i32).or_default() += line.letters;
        }
        let ordinary = sizes
            .iter()
            .max_by_key(|(size, letters)| (**letters, **size))
            .map_or(1.0, |(size, _)| *size as f32 / 2.0);
        let letters: usize = lines().map(|l| l.letters).sum();
        let bold: usize = lines().map(|l| l.bold_letters).sum();
        let bold_counts = bold as f32 <= letters as f32 * MOST_BOLD;

        let found: Vec<Emphasis> = self
            .pages
            .iter()
            .map(|page| {
                let mut headings: Vec<String> = Vec::new();
                let mut bold = Vec::new();
                let mut before: Option<&Line> = None;
                for line in page {
                    let bold_line = bold_counts && line.is_bold();
                    let heading = line.letters >= 3
                        && (line.size() >= ordinary * LARGER
                            || (bold_line && line.size() >= ordinary * AS_LARGE));
                    if !heading {
                        before = None;
                        if bold_counts {
                            bold.extend(line.bold.iter().map(|b| b.trim().to_string()));
                        }
                        continue;
                    }
                    let text = line.text.trim();
                    // The next line of a long heading, unless it has a number of its own.
                    let goes_on = before.is_some_and(|b| {
                        (b.size() - line.size()).abs() < 0.3
                            && b.is_bold() == line.is_bold()
                            && !text.starts_with(|c: char| c.is_ascii_digit())
                    });
                    match headings.last_mut() {
                        Some(last) if goes_on => {
                            last.push('\n');
                            last.push_str(text);
                        }
                        _ => headings.push(text.to_string()),
                    }
                    before = Some(line);
                }
                headings.retain(|h| h.split_whitespace().count() <= MOST_WORDS);
                bold.retain(|b| b.chars().filter(|c| c.is_alphabetic()).count() >= 2);
                (headings, bold)
            })
            .collect();
        without_running_titles(found)
    }
}

fn without_running_titles(mut pages: Vec<Emphasis>) -> Vec<Emphasis> {
    // Page numbers differ from page to page.
    let plain = |h: &str| h.chars().filter(|c| c.is_alphabetic()).collect::<String>();
    let mut seen: HashMap<String, usize> = HashMap::new();
    for (headings, _) in &pages {
        let on_page: HashSet<String> = headings.iter().map(|h| plain(h)).collect();
        for heading in on_page {
            *seen.entry(heading).or_default() += 1;
        }
    }
    for (headings, _) in &mut pages {
        headings.retain(|h| seen[&plain(h)] < RUNNING);
    }
    pages
}

#[cfg(test)]
mod tests {
    use super::*;

    fn print(styles: &mut Styles, text: &str, size: f32, bold: bool) {
        text.chars().for_each(|c| styles.letter(c, size, bold));
    }

    #[test]
    fn finds_headings_by_size_and_by_weight() {
        let mut s = Styles::default();
        for page in 0..4 {
            s.next_page();
            print(&mut s, &format!("{page} Journal of Yaks"), 14.0, false);
            s.end_line();
            if page == 0 {
                print(&mut s, "Climate risk", 18.0, false);
                s.end_line();
                print(&mut s, "in Nepal", 18.0, false);
                s.end_line();
                print(&mut s, "1 Methods", 10.0, true);
                s.end_line();
                print(&mut s, "2 Results", 10.0, true);
                s.end_line();
                print(&mut s, "Table 1", 8.0, true);
                print(&mut s, " Yields by year", 8.0, false);
                s.end_line();
            }
            for _ in 0..20 {
                print(
                    &mut s,
                    "ordinary text of the paper goes on here",
                    10.0,
                    false,
                );
                s.end_line();
            }
        }
        let found = s.emphasis();
        assert_eq!(
            found[0].0,
            ["Climate risk\nin Nepal", "1 Methods", "2 Results"]
        );
        assert_eq!(found[0].1, ["Table 1"]);
        assert_eq!(found[1], (vec![], vec![]));
    }

    #[test]
    fn a_document_all_in_bold_has_no_bold_text() {
        let mut s = Styles::default();
        s.next_page();
        for _ in 0..9 {
            print(&mut s, "everything is bold in here", 10.0, true);
            s.end_line();
        }
        assert_eq!(s.emphasis(), [(vec![], vec![])]);
    }
}
