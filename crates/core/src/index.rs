//! The full-text index. Every page is one entry.

use std::collections::{HashMap, HashSet};
use std::path::Path;

use tantivy::collector::{Collector, SegmentCollector};
use tantivy::columnar::Column;
use tantivy::directory::MmapDirectory;
use tantivy::query::{
    BooleanQuery, BoostQuery, ConstScoreQuery, FuzzyTermQuery, Occur, PhraseQuery,
    Query as TantivyQuery, TermQuery, TermSetQuery,
};
use tantivy::schema::{
    FAST, Field, INDEXED, IndexRecordOption, Schema, TextFieldIndexing, TextOptions,
};
use tantivy::{
    DocId, Index, IndexReader, IndexWriter, ReloadPolicy, Score, Searcher, SegmentReader,
    TantivyDocument, Term,
};

use crate::query::{Atom, Query};
use crate::text::{Page, exact_analyzer, references, stem_analyzer};
use crate::{Error, Result};

/// Bump to have every library rebuild its index on next open.
pub const VERSION: u32 = 3;
/// How much more a match counts for also being in a heading, or in bold.
const HEADING_BOOST: f32 = 2.0;
const BOLD_BOOST: f32 = 0.5;
/// Added when the headings of a page have everything searched for, as a fitting title does.
const ALL_IN_HEADINGS: f32 = 8.0;
const WRITER_MEMORY: usize = 256 << 20;

pub struct PageIndex {
    index: Index,
    reader: IndexReader,
    fields: Fields,
}

#[derive(Clone, Copy)]
struct Fields {
    doc: Field,
    page: Field,
    references: Field,
    text: Words,
    headings: Words,
    bold: Words,
}

/// The same text twice: as stems, and as written.
#[derive(Clone, Copy)]
struct Words {
    stem: Field,
    exact: Field,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PageHit {
    pub doc: i64,
    pub page: i64,
    pub score: f32,
    /// Only the page's list of references matches.
    pub references: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct DocHit {
    pub doc: i64,
    pub score: f32,
    /// Matching page numbers, in reading order.
    pub pages: Vec<i64>,
    /// Those of them where only the list of references matches.
    pub reference_pages: Vec<i64>,
    /// The page that matches best.
    pub best_page: i64,
}

#[derive(Debug, Default)]
pub struct Hits {
    /// Documents with at least one page matching the whole search.
    pub same_page: Vec<DocHit>,
    /// Documents that match only when their pages are taken together.
    pub across_pages: Vec<DocHit>,
}

impl PageIndex {
    pub fn open(dir: &Path) -> Result<Self> {
        let mut schema = Schema::builder();
        let text = |tokenizer: &str, record| {
            TextOptions::default().set_indexing_options(
                TextFieldIndexing::default()
                    .set_tokenizer(tokenizer)
                    .set_index_option(record),
            )
        };
        let doc = schema.add_u64_field("doc", FAST | INDEXED);
        let page = schema.add_u64_field("page", FAST);
        let references = schema.add_bool_field("references", FAST);
        let mut words = |stem, exact| Words {
            stem: schema.add_text_field(stem, text("stem", IndexRecordOption::WithFreqs)),
            exact: schema.add_text_field(
                exact,
                text("exact", IndexRecordOption::WithFreqsAndPositions),
            ),
        };
        let fields = Fields {
            doc,
            page,
            references,
            text: words("stem", "exact"),
            headings: words("heading_stem", "heading_exact"),
            bold: words("bold_stem", "bold_exact"),
        };
        std::fs::create_dir_all(dir).map_err(Error::io(dir))?;
        let directory = MmapDirectory::open(dir).map_err(tantivy::TantivyError::from)?;
        let mut index = Index::open_or_create(directory, schema.build())?;
        index.tokenizers().register("stem", stem_analyzer());
        index.tokenizers().register("exact", exact_analyzer());
        index.set_default_multithread_executor()?;
        let reader = index
            .reader_builder()
            .reload_policy(ReloadPolicy::Manual)
            .try_into()?;
        Ok(Self {
            index,
            reader,
            fields,
        })
    }

    pub fn writer(&self) -> Result<Writer> {
        let threads = std::thread::available_parallelism()
            .map_or(2, |n| n.get().div_ceil(2))
            .min(4);
        Ok(Writer {
            inner: self.index.writer_with_num_threads(threads, WRITER_MEMORY)?,
            fields: self.fields,
        })
    }

    /// Make the latest commit visible to searches.
    pub fn refresh(&self) -> Result<()> {
        Ok(self.reader.reload()?)
    }

    /// Searches every document, or only those in `within`.
    pub fn search(&self, query: &Query, within: Option<&HashSet<i64>>) -> Result<Hits> {
        if query.is_empty() {
            return Ok(Hits::default());
        }
        let searcher = self.reader.searcher();
        let whole = self.combine(Occur::Must, &query.clauses, self.fields.text, true);
        let in_headings = self.combine(Occur::Must, &query.clauses, self.fields.headings, false);
        let whole = BooleanQuery::new(vec![
            (Occur::Must, Box::new(whole) as Box<dyn TantivyQuery>),
            (
                Occur::Should,
                Box::new(ConstScoreQuery::new(Box::new(in_headings), ALL_IN_HEADINGS)),
            ),
        ]);
        // Everything that can be asked independently is asked at the same time.
        let (same_page, excluded, by_clause) = std::thread::scope(|s| {
            let excluded = (!query.exclude.is_empty())
                .then(|| s.spawn(|| self.docs_with(&searcher, &query.exclude)));
            let by_clause: Vec<_> = match query.clauses.as_slice() {
                [_] => vec![],
                many => many
                    .iter()
                    .map(|c| s.spawn(|| self.docs_with(&searcher, c)))
                    .collect(),
            };
            let same_page = searcher.search(&whole, &Pages);
            (
                same_page,
                excluded.map(|t| t.join().expect("search thread")),
                by_clause
                    .into_iter()
                    .map(|t| t.join().expect("search thread"))
                    .collect::<Result<Vec<_>>>(),
            )
        });
        let excluded = excluded.transpose()?.unwrap_or_default();
        let mut same_page = same_page?;
        let wanted =
            |doc: &i64| !excluded.contains(doc) && within.is_none_or(|docs| docs.contains(doc));
        same_page.retain(|h| wanted(&h.doc));
        let same_page = group(same_page);

        let mut across_pages = Vec::new();
        let mut by_clause = by_clause?.into_iter();
        if let Some(mut docs) = by_clause.next() {
            for having in by_clause {
                docs.retain(|d| having.contains(d));
            }
            docs.retain(wanted);
            for hit in &same_page {
                docs.remove(&hit.doc);
            }
            if !docs.is_empty() {
                let only = TermSetQuery::new(
                    docs.iter()
                        .map(|d| Term::from_field_u64(self.fields.doc, *d as u64)),
                );
                let any = self.combine(Occur::Should, &query.clauses, self.fields.text, true);
                let pages = BooleanQuery::new(vec![
                    (
                        Occur::Must,
                        Box::new(ConstScoreQuery::new(Box::new(only), 0.0)),
                    ),
                    (Occur::Must, Box::new(any)),
                ]);
                across_pages = group(searcher.search(&pages, &Pages)?);
            }
        }
        Ok(Hits {
            same_page,
            across_pages,
        })
    }

    fn docs_with(&self, searcher: &Searcher, atoms: &[Atom]) -> Result<HashSet<i64>> {
        Ok(searcher.search(&self.any_of(atoms, self.fields.text, false), &Docs)?)
    }

    /// Pages of one document that match the whole search or, if none does, any part of it.
    pub fn find_in(&self, doc: i64, query: &Query) -> Result<Vec<i64>> {
        if query.is_empty() {
            return Ok(vec![]);
        }
        let searcher = self.reader.searcher();
        for occur in [Occur::Must, Occur::Should] {
            let only = Term::from_field_u64(self.fields.doc, doc as u64);
            let pages = BooleanQuery::new(vec![
                (
                    Occur::Must,
                    Box::new(TermQuery::new(only, IndexRecordOption::Basic)),
                ),
                (
                    Occur::Must,
                    Box::new(self.combine(occur, &query.clauses, self.fields.text, false)),
                ),
            ]);
            if let Some(found) = group(searcher.search(&pages, &Pages)?).pop() {
                return Ok(found.pages);
            }
        }
        Ok(vec![])
    }

    fn combine(
        &self,
        occur: Occur,
        clauses: &[Vec<Atom>],
        words: Words,
        rank: bool,
    ) -> BooleanQuery {
        BooleanQuery::new(
            clauses
                .iter()
                .map(|c| (occur, self.any_of(c, words, rank)))
                .collect(),
        )
    }

    /// `rank` also looks at headings and bold text. They are part of the page's text,
    /// so that changes which page comes first but never what is found.
    fn any_of(&self, atoms: &[Atom], words: Words, rank: bool) -> Box<dyn TantivyQuery> {
        let mut any: Vec<(Occur, Box<dyn TantivyQuery>)> = Vec::new();
        for atom in atoms {
            any.push((Occur::Should, self.atom(atom, words)));
            if rank {
                for (words, boost) in [
                    (self.fields.headings, HEADING_BOOST),
                    (self.fields.bold, BOLD_BOOST),
                ] {
                    let boosted = BoostQuery::new(self.atom(atom, words), boost);
                    any.push((Occur::Should, Box::new(boosted)));
                }
            }
        }
        match any.len() {
            1 => any.remove(0).1,
            _ => Box::new(BooleanQuery::new(any)),
        }
    }

    fn atom(&self, atom: &Atom, fields: Words) -> Box<dyn TantivyQuery> {
        let term = |field, word: &str| Term::from_field_text(field, word);
        let single = |t| Box::new(TermQuery::new(t, IndexRecordOption::WithFreqs));
        match atom {
            Atom::Word { stem, .. } => single(term(fields.stem, stem)),
            Atom::Prefix(start) => Box::new(FuzzyTermQuery::new_prefix(
                term(fields.exact, start),
                0,
                false,
            )),
            Atom::Phrase(words) => match words.as_slice() {
                [one] => single(term(fields.exact, one)),
                many => Box::new(PhraseQuery::new(
                    many.iter().map(|w| term(fields.exact, w)).collect(),
                )),
            },
        }
    }
}

pub struct Writer {
    inner: IndexWriter,
    fields: Fields,
}

impl Writer {
    /// Replaces whatever the index holds for this document.
    pub fn put(&self, doc: i64, pages: &[Page]) -> Result<()> {
        self.delete(doc);
        for (i, (page, references)) in pages.iter().zip(references(pages)).enumerate() {
            let body = &page.text[..references.unwrap_or(page.text.len())];
            if !body.trim().is_empty() {
                let mut entry = self.entry(doc, i, body, false);
                for (words, text) in [
                    (self.fields.headings, &page.headings),
                    (self.fields.bold, &page.bold),
                ] {
                    // Separate lines, so that no phrase runs from one into the next.
                    for line in text.lines() {
                        entry.add_text(words.stem, line);
                        entry.add_text(words.exact, line);
                    }
                }
                self.inner.add_document(entry)?;
            }
            if references.is_some() {
                // All of the page, to still find words that are partly above the list.
                self.inner
                    .add_document(self.entry(doc, i, &page.text, true))?;
            }
        }
        Ok(())
    }

    fn entry(&self, doc: i64, index: usize, text: &str, references: bool) -> TantivyDocument {
        let mut entry = TantivyDocument::default();
        entry.add_u64(self.fields.doc, doc as u64);
        entry.add_u64(self.fields.page, index as u64 + 1);
        entry.add_bool(self.fields.references, references);
        entry.add_text(self.fields.text.stem, text);
        entry.add_text(self.fields.text.exact, text);
        entry
    }

    pub fn delete(&self, doc: i64) {
        self.inner
            .delete_term(Term::from_field_u64(self.fields.doc, doc as u64));
    }

    pub fn commit(&mut self) -> Result<()> {
        self.inner.commit()?;
        Ok(())
    }

    /// Let background tidying finish, which keeps later searches fast.
    pub fn finish(self) -> Result<()> {
        Ok(self.inner.wait_merging_threads()?)
    }
}

/// Group pages by document, best document first. Documents that only match in their
/// references come after all others.
fn group(hits: Vec<PageHit>) -> Vec<DocHit> {
    let mut docs: HashMap<i64, Vec<PageHit>> = HashMap::new();
    for hit in hits {
        docs.entry(hit.doc).or_default().push(hit);
    }
    let mut out: Vec<DocHit> = docs
        .into_iter()
        .map(|(doc, mut pages)| {
            pages.sort_unstable_by(|a, b| {
                (a.references.cmp(&b.references))
                    .then(b.score.total_cmp(&a.score))
                    .then(a.page.cmp(&b.page))
            });
            let best = pages[0];
            // A document's three best pages decide its rank, so long books don't win on bulk.
            let score = pages
                .iter()
                .filter(|p| p.references == best.references)
                .take(3)
                .map(|p| p.score)
                .sum();
            // A page can match both above and inside its list of references.
            let text: HashSet<i64> = pages
                .iter()
                .filter(|p| !p.references)
                .map(|p| p.page)
                .collect();
            let mut numbers: Vec<i64> = pages.iter().map(|p| p.page).collect();
            numbers.sort_unstable();
            numbers.dedup();
            DocHit {
                doc,
                score,
                reference_pages: numbers
                    .iter()
                    .filter(|p| !text.contains(p))
                    .copied()
                    .collect(),
                pages: numbers,
                best_page: best.page,
            }
        })
        .collect();
    let only_references = |d: &DocHit| d.reference_pages.len() == d.pages.len();
    out.sort_unstable_by(|a, b| {
        (only_references(a).cmp(&only_references(b)))
            .then(b.score.total_cmp(&a.score))
            .then(a.doc.cmp(&b.doc))
    });
    out
}

/// Collects every matching page with its score.
struct Pages;

struct SegmentPages {
    doc: Column<u64>,
    page: Column<u64>,
    references: Column<bool>,
    hits: Vec<PageHit>,
}

impl Collector for Pages {
    type Fruit = Vec<PageHit>;
    type Child = SegmentPages;

    fn for_segment(&self, _: u32, segment: &SegmentReader) -> tantivy::Result<SegmentPages> {
        Ok(SegmentPages {
            doc: segment.fast_fields().u64("doc")?,
            page: segment.fast_fields().u64("page")?,
            references: segment.fast_fields().bool("references")?,
            hits: Vec::new(),
        })
    }

    fn requires_scoring(&self) -> bool {
        true
    }

    fn merge_fruits(&self, parts: Vec<Vec<PageHit>>) -> tantivy::Result<Vec<PageHit>> {
        Ok(parts.concat())
    }
}

impl SegmentCollector for SegmentPages {
    type Fruit = Vec<PageHit>;

    fn collect(&mut self, entry: DocId, score: Score) {
        self.hits.push(PageHit {
            doc: self.doc.first(entry).unwrap_or(0) as i64,
            page: self.page.first(entry).unwrap_or(0) as i64,
            score,
            references: self.references.first(entry).unwrap_or(false),
        });
    }

    fn harvest(self) -> Self::Fruit {
        self.hits
    }
}

/// Collects the set of documents with any matching page.
struct Docs;

struct SegmentDocs {
    doc: Column<u64>,
    last: i64,
    found: HashSet<i64>,
}

impl Collector for Docs {
    type Fruit = HashSet<i64>;
    type Child = SegmentDocs;

    fn for_segment(&self, _: u32, segment: &SegmentReader) -> tantivy::Result<SegmentDocs> {
        Ok(SegmentDocs {
            doc: segment.fast_fields().u64("doc")?,
            last: -1,
            found: HashSet::new(),
        })
    }

    fn requires_scoring(&self) -> bool {
        false
    }

    fn merge_fruits(&self, parts: Vec<HashSet<i64>>) -> tantivy::Result<HashSet<i64>> {
        Ok(parts.into_iter().flatten().collect())
    }
}

impl SegmentCollector for SegmentDocs {
    type Fruit = HashSet<i64>;

    fn collect(&mut self, entry: DocId, _: Score) {
        let doc = self.doc.first(entry).unwrap_or(0) as i64;
        // Pages of one document sit together, so most repeats stop here.
        if doc != self.last {
            self.last = doc;
            self.found.insert(doc);
        }
    }

    fn harvest(self) -> Self::Fruit {
        self.found
    }
}
