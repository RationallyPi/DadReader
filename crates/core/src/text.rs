//! Text clean-up, word splitting and snippets.
//!
//! Indexing, querying and highlighting all use the analyzers defined here, so a
//! page that matches a search can always show why it matched.

use std::collections::HashSet;
use std::ops::Range;

use tantivy::tokenizer::{
    AsciiFoldingFilter, Language, LowerCaser, RemoveLongFilter, SimpleTokenizer, Stemmer,
    TextAnalyzer, Token, TokenFilter, TokenStream, Tokenizer,
};
use unicode_normalization::UnicodeNormalization;
use unicode_normalization::char::compose;

use crate::pdf::PageText;
use crate::query::{Atom, Query};

const SOFT_HYPHEN: char = '\u{ad}';
const MAX_WORD_BYTES: usize = 80;

/// Lowercased, accent-free words, as written.
pub fn exact_analyzer() -> TextAnalyzer {
    TextAnalyzer::builder(SimpleTokenizer::default())
        .filter(RemoveLongFilter::limit(MAX_WORD_BYTES))
        .filter(LowerCaser)
        .filter(AsciiFoldingFilter)
        .build()
}

/// Same words reduced to their stem, so "farmer" finds "farmers".
pub fn stem_analyzer() -> TextAnalyzer {
    TextAnalyzer::builder(SimpleTokenizer::default())
        .filter(RemoveLongFilter::limit(MAX_WORD_BYTES))
        .filter(LowerCaser)
        .filter(AsciiFoldingFilter)
        .filter(FamilyFilter)
        .filter(Stemmer::new(Language::English))
        .build()
}

/// Word families the English stemmer gets wrong, as (beginning, stem to use).
///
/// It cuts "fertilizer" and "fertility" both to "fertil", so each family that
/// must stay apart gets its own stem. The digit keeps the stemmer from cutting
/// further. British spellings share a stem with American ones.
/// Changing this list requires a new `index::VERSION`.
const FAMILIES: &[(&str, &str)] = &[
    ("authorit", "authority0"),
    ("behaviour", "behavior"),
    ("colour", "color"),
    ("conservativ", "conservative0"),
    ("experienc", "experience0"),
    ("experiment", "experiment0"),
    ("favour", "favor"),
    ("fertilis", "fertilize0"),
    ("fertiliz", "fertilize0"),
    ("importan", "important0"),
    ("labour", "labor"),
    ("neighbour", "neighbor"),
    ("organic", "organic0"),
    ("organism", "organism0"),
    ("organis", "organize0"),
    ("organiz", "organize0"),
    ("positiv", "positive0"),
    ("publication", "publication0"),
    ("several", "several0"),
    ("vegetab", "vegetable0"),
    ("vegetati", "vegetation0"),
];

#[derive(Clone)]
struct FamilyFilter;

impl TokenFilter for FamilyFilter {
    type Tokenizer<T: Tokenizer> = Families<T>;

    fn transform<T: Tokenizer>(self, inner: T) -> Families<T> {
        Families(inner)
    }
}

#[derive(Clone)]
struct Families<T>(T);

impl<T: Tokenizer> Tokenizer for Families<T> {
    type TokenStream<'a> = FamilyStream<T::TokenStream<'a>>;

    fn token_stream<'a>(&'a mut self, text: &'a str) -> Self::TokenStream<'a> {
        FamilyStream(self.0.token_stream(text))
    }
}

struct FamilyStream<S>(S);

impl<S: TokenStream> TokenStream for FamilyStream<S> {
    fn advance(&mut self) -> bool {
        if !self.0.advance() {
            return false;
        }
        let word = &mut self.0.token_mut().text;
        if let Some((start, stem)) = FAMILIES.iter().find(|(s, _)| word.starts_with(s)) {
            if stem.ends_with('0') {
                word.clear();
                word.push_str(stem);
            } else {
                // Respelled only: the usual stemming still applies to the ending.
                word.replace_range(..start.len(), stem);
            }
        }
        true
    }

    fn token(&self) -> &Token {
        self.0.token()
    }

    fn token_mut(&mut self) -> &mut Token {
        self.0.token_mut()
    }
}

pub fn words(analyzer: &mut TextAnalyzer, text: &str) -> Vec<String> {
    let mut out = Vec::new();
    analyzer
        .token_stream(text)
        .process(&mut |t| out.push(t.text.clone()));
    out
}

/// Clean a document's pages for storage and search.
pub fn clean_pages(raw: Vec<String>) -> Vec<String> {
    let pages: Vec<String> = raw
        .iter()
        .map(|p| {
            attach_accents(p)
                .nfc()
                .filter(|c| *c == '\n' || !c.is_control())
                .collect::<String>()
        })
        .collect();
    let vocabulary = Vocabulary::of(&pages);
    pages.iter().map(|p| rejoin(p, &vocabulary)).collect()
}

/// A passage copied from a page: words split across lines are whole again, and only
/// paragraphs start a new line. `page` is the cleaned page it is from.
pub fn readable(passage: &str, page: &str) -> String {
    clean_pages(vec![passage.into(), page.into()])[0]
        .split("\n\n")
        .map(|p| p.split_whitespace().collect::<Vec<_>>().join(" "))
        .filter(|p| !p.is_empty())
        .collect::<Vec<_>>()
        .join("\n\n")
}

/// A document's pages as stored and searched.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Page {
    pub text: String,
    /// Headings on the page, one per line.
    pub headings: String,
    /// Other text printed in bold, one stretch per line.
    pub bold: String,
}

pub fn clean(raw: Vec<PageText>) -> Vec<Page> {
    let (mut texts, mut styles) = (Vec::new(), Vec::new());
    for page in raw {
        styles.push((lines(page.headings), lines(page.bold)));
        texts.push(page.text);
    }
    clean_pages(texts)
        .into_iter()
        .zip(styles)
        .map(|(text, (headings, bold))| Page {
            text,
            headings,
            bold,
        })
        .collect()
}

/// Each piece cleaned like a page, then put on a line of its own.
fn lines(pieces: Vec<String>) -> String {
    clean_pages(pieces)
        .iter()
        .map(|p| p.split_whitespace().collect::<Vec<_>>().join(" "))
        .collect::<Vec<_>>()
        .join("\n")
}

/// Some PDFs draw "ü" as "¨" then "u", which would hide Müller from a search for him.
/// Composes each such pair into the letter it was meant to be.
fn attach_accents(page: &str) -> String {
    let mut out = String::with_capacity(page.len());
    let mut chars = page.chars().peekable();
    while let Some(c) = chars.next() {
        let accent = match c {
            '¨' => '\u{308}',
            '´' => '\u{301}',
            'ˆ' => '\u{302}',
            '˜' => '\u{303}',
            'ˇ' => '\u{30c}',
            '¸' => '\u{327}',
            _ => {
                out.push(c);
                continue;
            }
        };
        let letter = chars.peek().map(|l| if *l == 'ı' { 'i' } else { *l });
        // Only where the result is a real letter, so "farmer´s" style quotes mostly survive.
        match letter.and_then(|l| compose(l, accent)) {
            Some(whole) if !(c == '´' && letter == Some('s')) => {
                out.push(whole);
                chars.next();
            }
            _ => out.push(c),
        }
    }
    out
}

fn is_hyphen(c: char) -> bool {
    matches!(c, '-' | '\u{2010}' | '\u{2011}' | SOFT_HYPHEN)
}

/// Words and in-line hyphenated pairs a document uses, to judge ambiguous line breaks.
struct Vocabulary {
    words: HashSet<String>,
    pairs: HashSet<(String, String)>,
}

impl Vocabulary {
    fn of(pages: &[String]) -> Self {
        let mut words = HashSet::new();
        let mut pairs = HashSet::new();
        for line in pages.iter().flat_map(|p| p.lines()) {
            for chunk in line.split(|c: char| !c.is_alphanumeric() && !is_hyphen(c)) {
                let parts: Vec<String> = chunk
                    .split(is_hyphen)
                    .filter(|p| !p.is_empty())
                    .map(str::to_lowercase)
                    .collect();
                // "inter-" at a line end is half a word, not evidence of one.
                if chunk.ends_with(is_hyphen) {
                    continue;
                }
                for pair in parts.windows(2) {
                    pairs.insert((pair[0].clone(), pair[1].clone()));
                }
                words.extend(parts);
            }
        }
        Self { words, pairs }
    }

    /// Should "left-" + "right" lose its hyphen?
    fn is_one_word(&self, left: &str, right: &str) -> bool {
        let (left, right) = (left.to_lowercase(), right.to_lowercase());
        if self.words.contains(&format!("{left}{right}")) {
            return true;
        }
        if self.pairs.contains(&(left.clone(), right.clone())) {
            return false;
        }
        !(self.words.contains(&left) && self.words.contains(&right))
    }
}

/// Rejoin words that were split across lines.
fn rejoin(page: &str, vocabulary: &Vocabulary) -> String {
    let mut out = String::with_capacity(page.len());
    let mut lines = page.lines().map(str::trim_end).peekable();
    while let Some(line) = lines.next() {
        let hyphen = line.chars().next_back().filter(|c| is_hyphen(*c));
        let body = match hyphen {
            Some(h) => &line[..line.len() - h.len_utf8()],
            None => line,
        };
        out.extend(body.chars().filter(|c| *c != SOFT_HYPHEN));
        let left = trailing_word(body);
        let Some(hyphen) = hyphen.filter(|_| !left.is_empty()) else {
            out.extend(hyphen);
            out.push('\n');
            continue;
        };
        // The rest of the word may be past a column or paragraph gap.
        while lines.peek().is_some_and(|l| l.trim().is_empty()) {
            lines.next();
        }
        let right = lines.peek().map_or("", |l| leading_word(l));
        if right.is_empty() {
            if hyphen != SOFT_HYPHEN {
                out.push('-');
            }
            out.push('\n');
            continue;
        }
        let splittable = left.chars().all(char::is_alphabetic)
            && right.chars().next().is_some_and(char::is_lowercase);
        let join = hyphen == SOFT_HYPHEN || (splittable && vocabulary.is_one_word(left, right));
        if !join {
            out.push('-');
        }
    }
    out.trim_end().to_string()
}

fn trailing_word(s: &str) -> &str {
    let start = s
        .char_indices()
        .rev()
        .take_while(|(_, c)| c.is_alphanumeric())
        .last()
        .map_or(s.len(), |(i, _)| i);
    &s[start..]
}

fn leading_word(s: &str) -> &str {
    let s = s.trim_start();
    let end = s.find(|c: char| !c.is_alphanumeric()).unwrap_or(s.len());
    &s[..end]
}

/// Where on each page a list of references begins, if it has one. They repeat a paper's
/// key words in every entry, so without this they would look like its best pages.
///
/// A list starts at a "References" heading with dated entries under it, and lasts while pages stay
/// dense with years. Neither sign is enough alone: contents pages have the heading,
/// and introductions can cite as densely as a bibliography.
pub fn references(pages: &[Page]) -> Vec<Option<usize>> {
    let mut in_list = false;
    pages
        .iter()
        .map(|Page { text, .. }| {
            let (words, years) = count_years(text);
            let goes_on = in_list && years >= 3 && dense(words, years);
            let from = starts_references(text).or(goes_on.then_some(0));
            in_list = from.is_some();
            from
        })
        .collect()
}

/// At least 25 years per 1,000 words. Measured on real papers, reference
/// lists have 25 to 70 and most other pages under 20.
fn dense(words: usize, years: usize) -> bool {
    years * 1000 >= words * 25
}

fn is_reference_heading(line: &str) -> bool {
    let title = line
        .trim_matches(|c: char| !c.is_alphabetic())
        .to_lowercase();
    matches!(
        title.as_str(),
        "references"
            | "reference"
            | "references cited"
            | "references and notes"
            | "bibliography"
            | "literature cited"
            | "works cited"
    )
}

/// Where the heading is. A contents page has one too, but no entries after it.
fn starts_references(page: &str) -> Option<usize> {
    let mut at = 0;
    for line in page.split_inclusive('\n') {
        if is_reference_heading(line) {
            let (words, years) = count_years(&page[at..]);
            if years > 0 && dense(words, years) {
                return Some(at);
            }
        }
        at += line.len();
    }
    None
}

/// How many words, and how many of them are years.
fn count_years(text: &str) -> (usize, usize) {
    let (mut words, mut years) = (0, 0);
    for word in text
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
    {
        words += 1;
        // Also "2021a", as used to tell apart papers from one year.
        let digits = word.strip_suffix(|c: char| c.is_ascii_lowercase());
        let digits = digits.unwrap_or(word);
        years += usize::from(
            digits.len() == 4
                && digits.bytes().all(|b| b.is_ascii_digit())
                && (digits.starts_with("19") || digits.starts_with("20")),
        );
    }
    (words, years)
}

/// A short extract of a page, with the byte ranges of `text` to highlight.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct Snippet {
    pub text: String,
    pub highlights: Vec<Range<usize>>,
}

const SNIPPET_WORDS: usize = 32;

/// Every word of a page, and which of them the search matched.
pub struct Found {
    /// Byte range of each word.
    pub spans: Vec<Range<usize>>,
    /// For each word, the part of the search it satisfies.
    pub matched: Vec<Option<usize>>,
    /// The word that starts the stretch showing the most of the search. A heading
    /// that shows as much goes first.
    pub best: usize,
}

pub fn find(page: &str, headings: &str, query: &Query) -> Found {
    let mut spans = Vec::new();
    let mut exact = Vec::new();
    exact_analyzer().token_stream(page).process(&mut |t| {
        spans.push(t.offset_from..t.offset_to);
        exact.push(t.text.clone());
    });
    let stems = words(&mut stem_analyzer(), page);
    let mut matched: Vec<Option<usize>> = vec![None; spans.len()];
    for (clause, atoms) in query.clauses.iter().enumerate() {
        for atom in atoms {
            match atom {
                Atom::Word { stem, .. } => {
                    for (i, s) in stems.iter().enumerate() {
                        if s == stem {
                            matched[i] = Some(clause);
                        }
                    }
                }
                Atom::Prefix(start) => {
                    for (i, w) in exact.iter().enumerate() {
                        if w.starts_with(start) {
                            matched[i] = Some(clause);
                        }
                    }
                }
                Atom::Phrase(phrase) => {
                    for (i, w) in exact.windows(phrase.len()).enumerate() {
                        if w == phrase.as_slice() {
                            matched[i..i + phrase.len()].fill(Some(clause));
                        }
                    }
                }
            }
        }
    }
    let (shown, window) = best_window(&matched);
    // A title can be repeated inside a citation. The real one starts a line.
    let starts_line = |word: usize| {
        let before = &page[..spans[word].start];
        !before[before.rfind('\n').map_or(0, |i| i + 1)..].contains(char::is_alphanumeric)
    };
    let heading = heading_showing(shown, headings, &exact, &matched, starts_line);
    Found {
        best: heading.unwrap_or(window),
        spans,
        matched,
    }
}

/// The part of the page that best shows the search, or its opening words if nothing matches.
pub fn snippet(page: &str, headings: &str, query: &Query) -> Snippet {
    let Found {
        spans,
        matched,
        best,
    } = find(page, headings, query);
    if spans.is_empty() {
        return Snippet {
            text: String::new(),
            highlights: vec![],
        };
    }
    // Leave a few words of lead-in before the first match.
    let start = best.saturating_sub(6);
    let end = (start + SNIPPET_WORDS).min(spans.len());
    let (from, to) = (spans[start].start, spans[end - 1].end);

    let mut text = String::new();
    if start > 0 {
        text.push('…');
    }
    let mut highlights: Vec<Range<usize>> = Vec::new();
    let mut at = from;
    for i in start..end {
        push_collapsed(&mut text, &page[at..spans[i].start]);
        let begin = text.len();
        text.push_str(&page[spans[i].clone()]);
        if matched[i].is_some() {
            highlights.push(begin..text.len());
        }
        at = spans[i].end;
    }
    debug_assert_eq!(at, to);
    if end < spans.len() {
        text.push('…');
    }
    Snippet { text, highlights }
}

/// The first matching word of a heading that has at least this many parts of the search.
fn heading_showing(
    parts: usize,
    headings: &str,
    exact: &[String],
    matched: &[Option<usize>],
    starts_line: impl Fn(usize) -> bool,
) -> Option<usize> {
    let mut analyzer = exact_analyzer();
    let mut best: Option<(usize, usize)> = None;
    for heading in headings.lines() {
        let heading = words(&mut analyzer, heading);
        if heading.is_empty() {
            continue;
        }
        for (i, _) in exact
            .windows(heading.len())
            .enumerate()
            .filter(|(i, w)| *w == heading.as_slice() && starts_line(*i))
        {
            let hits = &matched[i..i + heading.len()];
            let distinct = hits.iter().flatten().collect::<HashSet<_>>().len();
            let first = hits.iter().position(Option::is_some);
            if let Some(first) = first
                && distinct >= parts
                && best.is_none_or(|(most, _)| distinct > most)
            {
                best = Some((distinct, i + first));
            }
        }
    }
    best.map(|(_, at)| at)
}

/// How many parts of the search the best stretch shows, and where it starts.
fn best_window(matched: &[Option<usize>]) -> (usize, usize) {
    let mut best = (0, 0, 0);
    for start in (0..matched.len()).filter(|i| matched[*i].is_some()) {
        let window = &matched[start..(start + SNIPPET_WORDS).min(matched.len())];
        let hits = window.iter().flatten().count();
        let distinct = window.iter().flatten().collect::<HashSet<_>>().len();
        if (distinct, hits) > (best.0, best.1) {
            best = (distinct, hits, start);
        }
    }
    (best.0, best.2)
}

fn push_collapsed(out: &mut String, gap: &str) {
    for c in gap.chars() {
        if !c.is_whitespace() {
            out.push(c);
        } else if !out.ends_with(' ') {
            out.push(' ');
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn clean(page: &str) -> String {
        clean_pages(vec![page.into()]).remove(0)
    }

    #[test]
    fn rejoins_words_split_across_lines() {
        assert_eq!(clean("and inter-\npreted them"), "and interpreted them");
        assert_eq!(
            clean("and inter\u{ad}\npreted them"),
            "and interpreted them"
        );
        // Across a column gap.
        assert_eq!(clean("inter-\n\n\npreted"), "interpreted");
    }

    #[test]
    fn related_words_match_and_lookalikes_do_not() {
        let stem = |w: &str| words(&mut stem_analyzer(), w).remove(0);
        for (a, b) in [
            ("farmer", "farmers"),
            ("climate", "climatic"),
            ("fertilizer", "fertilisers"),
            ("vegetable", "vegetables"),
            ("colour", "colors"),
            ("organisation", "organized"),
        ] {
            assert_eq!(stem(a), stem(b), "{a} / {b}");
        }
        for (a, b) in [
            ("fertilizer", "fertility"),
            ("vegetable", "vegetation"),
            ("experience", "experiment"),
            ("import", "important"),
            ("severe", "several"),
            ("author", "authority"),
            ("organic", "organization"),
            ("public", "publication"),
        ] {
            assert_ne!(stem(a), stem(b), "{a} / {b}");
        }
    }

    #[test]
    fn reattaches_loose_accents() {
        assert_eq!(
            clean("K¨oppen, Hern´andez, Mu˜noz"),
            "Köppen, Hernández, Muñoz"
        );
        assert_eq!(clean("Vaˇsíˇckov´a Garc´ıa"), "Vašíčková García");
        assert_eq!(clean("farmer´s ~ 5 ¨ x"), "farmer´s ~ 5 ¨ x");
    }

    #[test]
    fn keeps_real_hyphens_at_line_ends() {
        // Used with a hyphen elsewhere in the document.
        assert_eq!(
            clean("a climate-smart farm\nis climate-\nsmart"),
            "a climate-smart farm\nis climate-smart"
        );
        // Both halves are words in their own right.
        assert_eq!(
            clean("the rain fed crops\nin rain-\nfed fields"),
            "the rain fed crops\nin rain-fed fields"
        );
        assert_eq!(clean("in 2010-\n2015 and"), "in 2010-2015 and");
        assert_eq!(clean("COVID-\n19 cases"), "COVID-19 cases");
    }

    #[test]
    fn a_word_seen_whole_wins_over_its_halves() {
        assert_eq!(
            clean("under standing understanding\nfull under-\nstanding"),
            "under standing understanding\nfull understanding"
        );
    }

    #[test]
    fn tells_reference_lists_from_pages_that_cite_a_lot() {
        let entry =
            "Adhikari P, Joshi R. 2024. Climate change in Nepal. Journal of Soil, 12: 3-9.\n";
        let cites =
            "As shown before (Joshi, 2019; Rai, 2020; Thapa, 2021a), yields fell.\n".repeat(9);
        let prose = "Farmers described how the rains had shifted over the years.\n".repeat(20);
        let heading = prose.len() + 1;
        let pages = [
            "Contents\nMethods\nReferences\n".to_string(),
            cites,
            prose.clone(),
            format!("{prose}\n7. REFERENCES\n{entry}"),
            entry.repeat(12),
            entry.repeat(9),
            prose,
            entry.repeat(9),
        ];
        let pages = pages.map(|text| Page {
            text,
            ..Default::default()
        });
        assert_eq!(
            references(&pages),
            [
                None,
                None,
                None,
                Some(heading),
                Some(0),
                Some(0),
                None,
                None
            ]
        );
    }

    #[test]
    fn leaves_dashes_and_page_ends_alone() {
        assert_eq!(clean("yes -\nno"), "yes -\nno");
        assert_eq!(clean("ends inter-"), "ends inter-");
        assert_eq!(clean(""), "");
    }

    #[test]
    fn snippet_shows_and_highlights_matches() {
        let filler = "word ".repeat(100);
        let page = format!("{filler}\nClimate   change threatens Népal's farmers. {filler}");
        let s = snippet(&page, "", &Query::parse("nepal farmer \"climate change\""));
        let lit: Vec<&str> = s.highlights.iter().map(|r| &s.text[r.clone()]).collect();
        assert_eq!(lit, ["Climate", "change", "Népal", "farmers"]);
        assert!(s.text.contains("Climate change threatens"));
        assert!(s.text.starts_with('…') && s.text.ends_with('…'));
    }

    #[test]
    fn snippet_shows_a_matching_heading_first() {
        let filler = "yak yak goat ".repeat(30);
        let page = format!("{filler} see 2.1 Yak herding, {filler}\n2.1 Yak\nherding\n{filler}");
        let shown = |q: &str| snippet(&page, "2.1 Yak herding", &Query::parse(q)).text;
        assert!(shown("yak").contains("goat 2.1 Yak herding yak"));
        // The heading lacks a part that other places have.
        assert!(!shown("yak goat").contains("herding"));
    }

    #[test]
    fn copied_passages_read_as_paragraphs() {
        let page = "climate-smart plots were interpreted";
        let passage = "farms were inter-\npreted as climate-\nsmart\n\nNext  one\n";
        assert_eq!(
            readable(passage, page),
            "farms were interpreted as climate-smart\n\nNext one"
        );
    }

    #[test]
    fn snippet_handles_blank_and_unmatched_pages() {
        assert_eq!(snippet(" \n", "", &Query::parse("x")).text, "");
        assert_eq!(
            snippet("some text", "", &Query::parse("x")).text,
            "some text"
        );
    }
}
