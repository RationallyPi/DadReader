//! Where on the printed page a search matches.
//!
//! Matches are found in the stored text, exactly as the search found them, then
//! traced back to the letters MuPDF reports. That way a word that was split
//! across lines or had loose accents is highlighted wherever its letters are.

use unicode_normalization::UnicodeNormalization;

use crate::pdf::{Area, Letters};
use crate::query::Query;
use crate::text;

#[derive(Debug, Default, Clone, PartialEq, serde::Serialize)]
pub struct PageHits {
    /// Areas to highlight, as fractions of the page: left, top, right, bottom.
    pub areas: Vec<Area>,
    /// The area to bring into view first.
    pub focus: Option<Area>,
}

pub fn locate(stored: &str, headings: &str, letters: &Letters, query: &Query) -> PageHits {
    let found = text::find(stored, headings, query);
    let source = trace(stored, &letters.text);
    let starts: Vec<usize> = stored.char_indices().map(|(i, _)| i).collect();
    let line_of: Vec<usize> = letters
        .text
        .chars()
        .scan(0, |line, c| {
            let this = *line;
            *line += usize::from(c == '\n');
            Some(this)
        })
        .collect();

    let mut hits = PageHits::default();
    for (i, span) in found.spans.iter().enumerate() {
        if found.matched[i].is_none() {
            continue;
        }
        let first = starts.partition_point(|s| *s < span.start);
        let last = starts.partition_point(|s| *s < span.end);
        let begin = hits.areas.len();
        let mut line = None;
        for letter in source[first..last].iter().flatten() {
            let Some(area) = letters.areas.get(*letter).filter(|a| a[2] > a[0]) else {
                continue;
            };
            if line == Some(line_of[*letter]) {
                let whole = hits.areas.last_mut().expect("an area was just added");
                *whole = [
                    whole[0].min(area[0]),
                    whole[1].min(area[1]),
                    whole[2].max(area[2]),
                    whole[3].max(area[3]),
                ];
            } else {
                line = Some(line_of[*letter]);
                hits.areas.push(*area);
            }
        }
        if i >= found.best && hits.focus.is_none() {
            hits.focus = hits.areas.get(begin).copied();
        }
    }
    hits.focus = hits.focus.or(hits.areas.first().copied());
    hits
}

/// For each character of the stored text, the raw character it came from.
///
/// Clean-up only ever drops characters (hyphens, line breaks, loose accents) or
/// composes accents, so one pass over both texts lines them up.
fn trace(stored: &str, raw: &str) -> Vec<Option<usize>> {
    let raw: Vec<char> = raw.chars().collect();
    let mut at = 0;
    stored
        .chars()
        .map(|c| {
            if c.is_whitespace() {
                return None;
            }
            while at < raw.len() && raw[at] != c && base(raw[at]) != base(c) && droppable(raw[at]) {
                at += 1;
            }
            let found = (at < raw.len()).then_some(at);
            at += 1;
            found
        })
        .collect()
}

fn droppable(c: char) -> bool {
    // Unicode calls these two loose accents letters.
    !c.is_alphanumeric() || matches!(c, 'ˆ' | 'ˇ')
}

fn base(c: char) -> char {
    match c {
        'ı' => 'i',
        c => std::iter::once(c).nfd().next().unwrap_or(c),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Lays text out on a grid: each character is 0.01 wide, each line 0.1 high.
    fn page(raw: &str) -> Letters {
        let (mut x, mut y) = (0.0, 0.0);
        let areas = raw
            .chars()
            .map(|c| {
                if c == '\n' {
                    (x, y) = (0.0, y + 0.1);
                    return [0.0; 4];
                }
                x += 0.01;
                [x - 0.01, y, x, y + 0.1]
            })
            .collect();
        Letters {
            text: raw.into(),
            areas,
        }
    }

    /// The raw letters under each highlight.
    fn lit(raw: &str, query: &str) -> Vec<String> {
        let letters = page(raw);
        let stored = text::clean_pages(vec![raw.into()]).remove(0);
        locate(&stored, "", &letters, &Query::parse(query))
            .areas
            .iter()
            .map(|h| {
                raw.chars()
                    .zip(&letters.areas)
                    .filter(|(_, a)| {
                        let (x, y) = ((a[0] + a[2]) / 2.0, (a[1] + a[3]) / 2.0);
                        a[2] > a[0] && x > h[0] && x < h[2] && y > h[1] && y < h[3]
                    })
                    .map(|(c, _)| c)
                    .collect()
            })
            .collect()
    }

    #[test]
    fn highlights_the_right_letters() {
        let raw = "Climate risk (2026) in\nNepal: farmers' climate-smart plots";
        assert_eq!(
            lit(raw, "climate farmer nepal"),
            ["Climate", "Nepal", "farmers", "climate"]
        );
        assert_eq!(lit(raw, "\"climate smart\""), ["climate", "smart"]);
        assert!(lit(raw, "zebra").is_empty());
    }

    #[test]
    fn follows_split_words_and_loose_accents() {
        let raw = "x\u{ad}y Vaˇs they were inter-\n\npreted by Hern´andez and Garc´ıa in rain-\nfed plots";
        assert_eq!(lit(raw, "interpreted"), ["inter", "preted"]);
        // The accent mark sits inside the word, so it is covered too.
        assert_eq!(lit(raw, "hernandez garcia"), ["Hern´andez", "Garc´ıa"]);
        assert_eq!(lit(raw, "vas"), ["Vaˇs"]);
        assert_eq!(lit(raw, "plots"), ["plots"]);
    }
}
