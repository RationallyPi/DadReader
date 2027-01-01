mod common;

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use dadreader_core::{DocResult, ImportOptions, ImportReport, Library, Query, WorkerCommand};
use tempfile::TempDir;

struct Desk {
    dir: TempDir,
}

impl Desk {
    fn new() -> Self {
        let dir = TempDir::new().unwrap();
        fs::create_dir(dir.path().join("papers")).unwrap();
        Self { dir }
    }
    fn papers(&self) -> PathBuf {
        self.dir.path().join("papers")
    }
    fn library_dir(&self) -> PathBuf {
        self.dir.path().join("library")
    }
    fn add(&self, name: &str, pages: &[&str]) -> PathBuf {
        let path = self.papers().join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, common::pdf(pages)).unwrap();
        path
    }
    fn open(&self) -> Library {
        Library::open(self.library_dir()).unwrap()
    }
}

fn import(library: &Library, path: impl AsRef<Path>) -> ImportReport {
    library
        .import(&[path.as_ref().into()], &ImportOptions::default(), |_| {})
        .unwrap()
}

fn found(docs: &[DocResult]) -> Vec<(&str, &[i64])> {
    let mut out: Vec<_> = docs
        .iter()
        .map(|d| (d.name.as_str(), d.pages.as_slice()))
        .collect();
    out.sort();
    out
}

fn search(library: &Library, q: &str) -> dadreader_core::SearchResults {
    library.search(&Query::parse(q)).unwrap()
}

#[test]
fn finds_every_matching_page_and_separates_scattered_matches() {
    let desk = Desk::new();
    desk.add(
        "both.pdf",
        &[
            "Climate change in Nepal",
            "nothing here",
            "Nepal faces a changing climate",
        ],
    );
    desk.add(
        "scattered.pdf",
        &["Climate change is real", "blank", "We visited Nepal"],
    );
    desk.add("other.pdf", &["Climate change in Peru"]);
    let library = desk.open();
    assert_eq!(import(&library, desk.papers()).added, 3);

    let r = search(&library, "Climate change and nepal");
    assert_eq!(found(&r.same_page), [("both", &[1, 3][..])]);
    assert_eq!(found(&r.across_pages), [("scattered", &[1, 3][..])]);

    let r = search(&library, "\"climate change\" nepal");
    assert_eq!(found(&r.same_page), [("both", &[1][..])]);
}

#[test]
fn or_and_exclusions() {
    let desk = Desk::new();
    desk.add("a.pdf", &["drought in Nepal", "also India"]);
    desk.add("b.pdf", &["flood in Nepal"]);
    desk.add("c.pdf", &["harvest in Nepal"]);
    let library = desk.open();
    import(&library, desk.papers());
    let r = search(&library, "nepal drought OR flood");
    assert_eq!(found(&r.same_page), [("a", &[1][..]), ("b", &[1][..])]);
    // The excluded word is on another page, but the document is still left out.
    let r = search(&library, "nepal drought OR flood -india");
    assert_eq!(found(&r.same_page), [("b", &[1][..])]);
    assert!(search(&library, "").same_page.is_empty());
    assert!(search(&library, "zebra").same_page.is_empty());
}

#[test]
fn finds_words_broken_across_lines() {
    let desk = Desk::new();
    desk.add("split.pdf", &["the labels were inter-\npreted by farmers"]);
    let library = desk.open();
    import(&library, desk.papers());
    let r = search(&library, "interpreted farmer");
    assert_eq!(r.same_page.len(), 1);
    let s = library
        .snippet(r.same_page[0].id, 1, &Query::parse("interpreted"))
        .unwrap();
    assert_eq!(&s.text[s.highlights[0].clone()], "interpreted");
}

#[test]
fn skips_duplicates_unchanged_files_and_clutter() {
    let desk = Desk::new();
    desk.add("one.PDF", &["alpha text"]);
    desk.add("sub/copy.pdf", &["alpha text"]);
    desk.add("sub/._one.pdf", &["mac clutter"]);
    fs::write(desk.papers().join("notes.txt"), "not a pdf").unwrap();
    let library = desk.open();

    let first = import(&library, desk.papers());
    assert_eq!(
        (first.added, first.duplicates, first.failed.len()),
        (1, 1, 0)
    );
    let again = import(&library, desk.papers());
    assert_eq!((again.added, again.unchanged), (0, 2));

    desk.add("one.PDF", &["alpha text, revised edition"]);
    assert_eq!(import(&library, desk.papers()).added, 1);
}

#[test]
fn bad_files_are_reported_and_do_not_stop_the_rest() {
    let desk = Desk::new();
    desk.add("good.pdf", &["fine paper"]);
    fs::write(desk.papers().join("broken.pdf"), "this is not a pdf at all").unwrap();
    fs::write(desk.papers().join("empty.pdf"), "").unwrap();
    let library = desk.open();
    let report = library
        .import(
            &[desk.papers(), desk.dir.path().join("missing")],
            &ImportOptions::default(),
            |_| {},
        )
        .unwrap();
    assert_eq!(
        (report.added, report.failed.len()),
        (1, 3),
        "{:?}",
        report.failed
    );
    assert_eq!(search(&library, "fine").same_page.len(), 1);
}

#[test]
fn counts_pages_without_text() {
    let desk = Desk::new();
    desk.add("scan.pdf", &["", ""]);
    desk.add("mixed.pdf", &["", "A page with plenty of real text on it"]);
    let library = desk.open();
    assert_eq!(import(&library, desk.papers()).blank_pages, 3);
    let stats = library.stats().unwrap();
    assert_eq!((stats.blank_pages, stats.documents_without_text), (3, 1));
}

#[test]
fn keeps_folders_and_its_own_copy() {
    let desk = Desk::new();
    let original = desk.add("soil/2020/a.pdf", &["loam"]);
    let library = desk.open();
    import(&library, desk.papers());
    let r = search(&library, "loam");
    assert_eq!(r.same_page[0].folder, "papers/soil/2020");
    assert!(original.exists());
    let copies = walkdir::WalkDir::new(desk.library_dir().join("files"))
        .into_iter()
        .filter(|e| e.as_ref().unwrap().file_type().is_file())
        .count();
    assert_eq!(copies, 1);
}

#[test]
fn rebuilds_a_lost_index() {
    let desk = Desk::new();
    desk.add("a.pdf", &["resilient terraces"]);
    let library = desk.open();
    import(&library, desk.papers());
    drop(library);
    for e in fs::read_dir(desk.library_dir()).unwrap() {
        let path = e.unwrap().path();
        if path
            .file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with("index-")
        {
            fs::remove_dir_all(path).unwrap();
        }
    }
    assert_eq!(search(&desk.open(), "terrace").same_page.len(), 1);
}

#[test]
fn cancelled_import_keeps_finished_work_and_resumes() {
    let desk = Desk::new();
    for i in 0..60 {
        desk.add(&format!("{i}.pdf"), &[&format!("common words number {i}")]);
    }
    let library = desk.open();
    let cancel = AtomicBool::new(false);
    let options = ImportOptions {
        threads: 2,
        cancel: Some(&cancel),
        ..Default::default()
    };
    let first = library
        .import(&[desk.papers()], &options, |p| {
            if p.done == 5 {
                cancel.store(true, Ordering::Relaxed);
            }
        })
        .unwrap();
    assert!(
        first.cancelled && first.added >= 5 && first.added < 60,
        "{first:?}"
    );
    assert_eq!(search(&library, "common").same_page.len(), first.added);

    let rest = import(&library, desk.papers());
    assert_eq!(
        (rest.added, rest.unchanged),
        (60 - first.added, first.added)
    );
    assert_eq!(search(&library, "common").same_page.len(), 60);
}

fn worker(program: &str) -> WorkerCommand {
    WorkerCommand {
        program: program.into(),
        args: vec![],
    }
}

#[test]
fn separate_processes_read_the_same_text() {
    let desk = Desk::new();
    for i in 0..30 {
        desk.add(
            &format!("{i}.pdf"),
            &["Terraces in Nepal", &format!("page two of {i}")],
        );
    }
    fs::write(desk.papers().join("broken.pdf"), "not a pdf").unwrap();
    let library = desk
        .open()
        .with_worker(worker(env!("CARGO_BIN_EXE_pdf-worker")));
    let report = import(&library, desk.papers());
    assert_eq!(
        (report.added, report.pages, report.failed.len()),
        (30, 60, 1)
    );
    assert_eq!(search(&library, "terrace").same_page.len(), 30);
}

#[test]
#[cfg(unix)]
fn a_crashing_reader_fails_files_without_hanging_or_losing_the_app() {
    let desk = Desk::new();
    desk.add("a.pdf", &["one"]);
    desk.add("b.pdf", &["two"]);
    let library = desk.open().with_worker(worker("false"));
    let report = import(&library, desk.papers());
    assert_eq!((report.added, report.failed.len()), (0, 2));
    assert!(
        report.failed[0].reason.contains("crashed"),
        "{:?}",
        report.failed
    );
    drop(library);
    // The files were not remembered as imported, so another try works.
    assert_eq!(import(&desk.open(), desk.papers()).added, 2);
}

#[test]
fn shows_pages_with_highlights() {
    let desk = Desk::new();
    desk.add("a.pdf", &["cover", "soil and\nmore terraces here"]);
    let library = desk
        .open()
        .with_worker(worker(env!("CARGO_BIN_EXE_pdf-worker")));
    import(&library, desk.papers());
    let doc = search(&library, "terrace").same_page[0].id;

    assert_eq!(library.page_sizes(doc).unwrap(), [(595.0, 842.0); 2]);
    let png = library.page_image(doc, 2, 600).unwrap();
    assert!(png.starts_with(b"\x89PNG"));
    assert_eq!(u32::from_be_bytes(png[16..20].try_into().unwrap()), 600);

    let hits = library.page_hits(doc, 2, &Query::parse("terrace")).unwrap();
    let [area] = hits.areas[..] else {
        panic!("{hits:?}")
    };
    assert_eq!(hits.focus, Some(area));
    // Second line of the page, after the word "more".
    assert!(area[0] > 0.1 && area[2] < 0.2, "{area:?}");
    assert!(area[1] > 0.09 && area[3] < 0.13, "{area:?}");
    assert!(
        library
            .page_hits(doc, 1, &Query::parse("terrace"))
            .unwrap()
            .areas
            .is_empty()
    );

    assert!(library.page_image(doc, 3, 600).is_err());
    assert!(library.page_sizes(999).is_err());
    fs::remove_dir_all(desk.library_dir().join("files")).unwrap();
    assert!(
        library
            .page_image(doc, 2, 600)
            .unwrap_err()
            .to_string()
            .contains("missing")
    );
    // Adding the paper again puts the copy back.
    assert_eq!(import(&library, desk.papers()).added, 0);
    assert!(library.page_image(doc, 2, 600).is_ok());
}

#[test]
fn points_to_the_strongest_page() {
    let desk = Desk::new();
    let filler = "other words about something else entirely ".repeat(8);
    desk.add(
        "a.pdf",
        &[
            &format!("glacier {filler}"),
            "glacier melt, glacier retreat, glacier lakes",
            &format!("glacier {filler}"),
        ],
    );
    let library = desk.open();
    import(&library, desk.papers());
    let r = search(&library, "glacier");
    assert_eq!(r.same_page[0].pages, [1, 2, 3]);
    assert_eq!(r.same_page[0].best_page, 2);
}

#[test]
fn prefers_pages_that_discuss_it_over_reference_lists() {
    let desk = Desk::new();
    let entry = "Rai P. 2021. Climate change in Nepal. Climate change and Nepal, 12: 3-9.\n";
    let text = "Climate change is altering when farmers in Nepal sow their wheat.\n";
    let references = format!("References\n{}", entry.repeat(20));
    desk.add("a.pdf", &["Title page", text, &references]);
    desk.add("only-cites.pdf", &["Something else entirely", &references]);
    let library = desk.open();
    import(&library, desk.papers());
    let r = search(&library, "climate change nepal");
    assert_eq!(
        (r.same_page[0].name.as_str(), r.same_page[0].best_page),
        ("a", 2)
    );
    // Still found, just ranked lower.
    assert_eq!(r.same_page[0].pages, [2, 3]);
    assert_eq!(r.same_page[1].name, "only-cites");
}
