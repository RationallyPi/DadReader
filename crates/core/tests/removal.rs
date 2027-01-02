//! Ranking, removing and restoring, the refresh check, and moving the library.
mod common;

use std::fs;
use std::path::{Path, PathBuf};

use dadreader_core::{ImportOptions, ImportReport, Library, Mark, Query, Watcher};
use tempfile::TempDir;

struct Desk {
    dir: TempDir,
    library: Library,
}

impl Desk {
    fn new() -> Self {
        let dir = TempDir::new().unwrap();
        fs::create_dir(dir.path().join("papers")).unwrap();
        let library = Library::open(dir.path().join("library")).unwrap();
        Self { dir, library }
    }
    fn at(&self, path: &str) -> PathBuf {
        self.dir.path().join(path)
    }
    fn add(&self, name: &str, pages: &[&str]) -> PathBuf {
        let path = self.at("papers").join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, common::pdf(pages)).unwrap();
        path
    }
    fn import(&self) -> ImportReport {
        import(&self.library, &self.at("papers"))
    }
    fn names(&self, query: &str) -> Vec<String> {
        names(&self.library, query)
    }
    fn id(&self, name: &str) -> i64 {
        let docs = self.library.documents("").unwrap();
        docs.iter().find(|d| d.name == name).unwrap().id
    }
    fn gone(&self) -> (Vec<String>, usize) {
        let missing = self.library.missing(Path::new("/nobody")).unwrap();
        let gone = missing.gone.into_iter().map(|d| d.name).collect();
        (gone, missing.moved)
    }
}

fn import(library: &Library, path: &Path) -> ImportReport {
    library
        .import(&[path.into()], &ImportOptions::default(), |_| {})
        .unwrap()
}

fn names(library: &Library, query: &str) -> Vec<String> {
    let found = library.search(&Query::parse(query)).unwrap();
    found.same_page.into_iter().map(|d| d.name).collect()
}

fn stored(dir: &Path) -> usize {
    let files = fs::read_dir(dir.join("files")).into_iter().flatten();
    files
        .flatten()
        .flat_map(|d| fs::read_dir(d.path()).unwrap())
        .count()
}

const FILLER: &str = "The villagers spoke about harvests and seasons at length.\n";

#[test]
fn headings_then_bold_beat_repetition_and_references_come_last() {
    let desk = Desk::new();
    let text = FILLER.repeat(20);
    desk.add(
        "heading.pdf",
        &[&format!("{text}# Glacier floods\nWater came.\n{text}")],
    );
    desk.add(
        "bold.pdf",
        &[&format!(
            "{text}* Glacier\nIt moved as glacier ice.\n{text}"
        )],
    );
    desk.add(
        "repeats.pdf",
        &[&format!(
            "{text}glacier and glacier and more glacier\n{text}"
        )],
    );
    desk.add("once.pdf", &[&format!("{text}a glacier\n{text}")]);
    let entry = "Rai P. 2019. Glacier glacier glacier studies. Glacier Journal 2020, 12.\n";
    desk.add(
        "cites.pdf",
        &[&format!("# References\n{}", entry.repeat(9))],
    );
    desk.import();
    let order = desk.names("glacier");
    assert_eq!(order[0], "heading");
    assert_eq!(order[4], "cites");
    let place = |name: &str| order.iter().position(|n| n == name).unwrap();
    assert!(place("bold") < place("once"), "{order:?}");

    let found = desk.library.search(&Query::parse("glacier")).unwrap();
    assert_eq!(found.same_page[4].reference_pages, [1]);
    assert!(found.same_page[0].reference_pages.is_empty());
}

#[test]
fn older_libraries_get_their_headings_later() {
    let desk = Desk::new();
    let text = FILLER.repeat(20);
    desk.add(
        "repeats.pdf",
        &[&format!("{text}glacier and glacier\n{text}")],
    );
    desk.add("heading.pdf", &[&format!("{text}# Glacier\n{text}")]);
    desk.import();
    let db = rusqlite::Connection::open(desk.at("library/library.db")).unwrap();
    db.execute_batch("DELETE FROM emphasis; UPDATE docs SET styled = 0, indexed = 0;")
        .unwrap();
    drop(db);
    let library = Library::open(desk.at("library")).unwrap();
    assert_eq!(names(&library, "glacier")[0], "repeats");
    library.add_styles(|_| {}).unwrap();
    assert_eq!(names(&library, "glacier")[0], "heading");
    library
        .add_styles(|_| panic!("nothing is left to do"))
        .unwrap();
}

#[test]
fn a_page_can_end_with_references() {
    let desk = Desk::new();
    let entry = "Rai P. 2019. Yak studies in the hills. Journal 2020, 12.\n";
    let last = format!("{}Goats did well.\nReferences\n{entry}", FILLER.repeat(30));
    desk.add("paper.pdf", &["Yak herders", &last]);
    desk.import();
    let found = |q: &str| {
        let r = desk.library.search(&Query::parse(q)).unwrap();
        let d = &r.same_page[0];
        (d.pages.clone(), d.reference_pages.clone(), d.best_page)
    };
    assert_eq!(found("yak"), (vec![1, 2], vec![2], 1));
    assert_eq!(found("goat"), (vec![2], vec![], 2));
    // Partly above the list and partly in it.
    assert_eq!(found("goat yak"), (vec![2], vec![2], 2));
}

#[test]
fn finds_within_one_document_while_typing() {
    let desk = Desk::new();
    desk.add(
        "a.pdf",
        &["climate risk", "nothing", "the climate of change", "change"],
    );
    desk.add("b.pdf", &["climate"]);
    desk.import();
    let doc = desk.id("a");
    let find = |q: &str| desk.library.find_in(doc, &Query::parse_typing(q)).unwrap();
    assert_eq!(find("clim"), [1, 3]);
    assert_eq!(find("climate chan"), [3]);
    assert_eq!(find("risk change"), [1, 3, 4]);
    assert!(find("zebra").is_empty() && find("").is_empty());
    let shown = desk
        .library
        .page_hits(doc, 1, &Query::parse_typing("clim"))
        .unwrap();
    assert_eq!(shown.areas.len(), 1);
}

#[test]
fn refresh_finds_files_moved_to_another_folder() {
    let desk = Desk::new();
    let up = desk.add("climate/deep/up.pdf", &["yak one"]);
    desk.add("climate/deep/stays.pdf", &["yak two"]);
    let across = desk.add("climate/deep/across.pdf", &["yak three"]);
    desk.add("goats/other.pdf", &["yak four"]);
    desk.import();
    fs::rename(up, desk.at("papers/climate/renamed.pdf")).unwrap();
    fs::rename(across, desk.at("papers/goats/across.pdf")).unwrap();
    assert_eq!(desk.gone(), (vec![], 2));
}

#[test]
fn removed_documents_can_be_restored_until_they_are_purged() {
    let desk = Desk::new();
    desk.add("goats/a.pdf", &["yak one"]);
    desk.add("goats/b.pdf", &["yak two"]);
    desk.import();
    let (library, a) = (&desk.library, desk.id("a"));
    library.remove_documents(&[a]).unwrap();
    assert_eq!(desk.names("yak"), ["b"]);
    assert_eq!(library.stats().unwrap().documents, 1);
    assert_eq!(library.folders().unwrap()[0].documents, 1);
    assert_eq!(library.removed().unwrap()[0].name, "a");
    assert!(library.page_sizes(a).is_err());
    assert_eq!(library.purge(30).unwrap(), 0);

    library.remove_folder("papers/goats").unwrap();
    library.restore_documents(&[a]).unwrap();
    assert_eq!(desk.names("yak").len(), 2);
    assert!(library.removed().unwrap().is_empty());

    library.remove_documents(&[a]).unwrap();
    assert_eq!(stored(&desk.at("library")), 2);
    assert_eq!(library.purge(0).unwrap(), 1);
    assert_eq!(stored(&desk.at("library")), 1);
    assert!(library.removed().unwrap().is_empty());
    assert!(desk.at("papers/goats/a.pdf").exists());
}

#[test]
fn importing_a_removed_document_brings_it_back() {
    let desk = Desk::new();
    desk.add("a.pdf", &["yak one"]);
    desk.import();
    desk.library.remove_documents(&[desk.id("a")]).unwrap();
    let again = desk.import();
    assert_eq!((again.added, again.names), (1, vec!["a".to_string()]));
    assert_eq!(desk.names("yak"), ["a"]);
}

#[test]
fn the_watched_folder_does_not_bring_removed_documents_back() {
    let desk = Desk::new();
    desk.add("a.pdf", &["yak one"]);
    let look = || {
        let mut watcher = Watcher::new(desk.at("papers"));
        watcher.check(&desk.library).unwrap();
        let files = watcher.check(&desk.library).unwrap();
        watcher.import(&desk.library, files, |_| {}).unwrap().added
    };
    assert_eq!(look(), 1);
    desk.library.remove_documents(&[desk.id("a")]).unwrap();
    assert_eq!(look(), 0);
    desk.library.purge(0).unwrap();
    assert_eq!(look(), 0);
}

#[test]
fn refresh_tells_deleted_files_from_moved_ones() {
    let desk = Desk::new();
    let kept = desk.add("kept.pdf", &["yak one"]);
    let moved = desk.add("sub/moved.pdf", &["yak two"]);
    let deleted = desk.add("sub/deleted.pdf", &["yak three"]);
    desk.import();
    assert_eq!(desk.gone(), (vec![], 0));
    let new_place = desk.at("papers/renamed.pdf");
    fs::rename(&moved, &new_place).unwrap();
    fs::remove_file(deleted).unwrap();
    fs::remove_dir(desk.at("papers/sub")).unwrap();
    assert_eq!(desk.gone(), (vec!["deleted".to_string()], 1));
    // The new place is remembered.
    assert_eq!(desk.gone(), (vec!["deleted".to_string()], 0));
    let file = desk.library.file_of(desk.id("moved")).unwrap();
    assert_eq!(file, new_place.canonicalize().unwrap());
    assert!(kept.exists());
    // Checking changes nothing by itself.
    assert_eq!(desk.names("yak").len(), 3);
}

#[test]
fn a_note_collects_passages_from_many_papers() {
    let desk = Desk::new();
    desk.add("a.pdf", &["yak one"]);
    desk.add("b.pdf", &["yak two"]);
    desk.import();
    let library = &desk.library;
    let (a, b) = (desk.id("a"), desk.id("b"));
    let id = library.create_note().unwrap();
    let note = || library.note(id).unwrap();
    assert_eq!(note().title, "");
    let before = library.changes().unwrap();
    library.add_papers(id, &[a]).unwrap();
    let first = library.add_clip(id, a, (1, 1), "yak one").unwrap();
    library.add_clip(id, b, (1, 2), "yak two").unwrap();
    library.save_comment(first, "Good").unwrap();
    library.save_note(id, "Yaks", "All of them").unwrap();
    assert!(library.changes().unwrap() > before);
    let clips: Vec<_> = note()
        .clips
        .into_iter()
        .map(|c| (c.name, c.doc, c.page, c.last_page, c.passage, c.comment))
        .collect();
    let clip = |name: &str, doc, last, text: &str, comment: &str| {
        (name.into(), Some(doc), 1, last, text.into(), comment.into())
    };
    assert_eq!(
        clips,
        [
            clip("a", a, 1, "yak one", "Good"),
            clip("b", b, 2, "yak two", "")
        ]
    );
    let colors = || -> Vec<_> {
        let all = note().papers.into_iter();
        all.map(|p| (p.name, p.color)).collect()
    };
    let both = [("a".to_string(), 0), ("b".to_string(), 1)];
    assert_eq!(colors(), both);

    // A paper stays listed while there are passages from it.
    let clip = note().clips[0].clone();
    library.remove_paper(id, &clip.paper).unwrap();
    assert_eq!(note().papers.len(), 2);
    library.remove_clip(first).unwrap();
    library.remove_paper(id, &clip.paper).unwrap();
    assert_eq!((note().clips.len(), note().papers.len()), (1, 1));
    assert_eq!(colors(), both[1..], "the other one keeps its colour");
    library.restore_clip(id, &clip).unwrap();
    assert_eq!(note().clips[0], clip);
    assert!(both.iter().all(|c| colors().contains(c)));

    // Passages say where they came from even without the paper, and find it again.
    library.remove_documents(&[a]).unwrap();
    library.purge(0).unwrap();
    let left = &note().clips[0];
    assert_eq!((left.name.as_str(), left.doc), ("a", None));
    desk.import();
    assert_eq!(note().clips[0].doc, Some(desk.id("a")));

    library.move_note(id, " Animals ").unwrap();
    assert_eq!(note().folder, "Animals");
    library.rename_note_folder("Animals", "Yaks").unwrap();
    assert_eq!(note().folder, "Yaks");

    library.delete_note(id).unwrap();
    assert!(library.move_note(id, "Yaks").is_err());
    assert!(library.notes().unwrap().is_empty());
    assert!(library.save_note(id, "x", "").is_err());
    assert!(library.add_clip(id, b, (1, 1), "x").is_err());
}

#[test]
fn notes_keep_another_library_from_taking_this_place() {
    let desk = Desk::new();
    desk.library.create_note().unwrap();
    desk.add("a.pdf", &["yak one"]);
    let other = Library::open(desk.at("other")).unwrap();
    import(&other, &desk.at("papers"));
    fs::create_dir(desk.at("cloud")).unwrap();
    let home = other.set_home(&desk.at("cloud"), |_| {}).unwrap();
    assert!(desk.library.set_home(&home, |_| {}).is_err());
}

#[test]
fn marks_stay_with_their_paper() {
    let desk = Desk::new();
    desk.add("a.pdf", &["yak one"]);
    desk.import();
    let library = &desk.library;
    let a = desk.id("a");
    let mut mark = Mark {
        id: 0,
        page: 1,
        kind: "highlight".into(),
        color: "yellow".into(),
        shape: "[[0.1,0.1,0.2,0.2]]".into(),
        text: "yak".into(),
    };
    mark.id = library.save_mark(a, &mark).unwrap();
    assert_eq!(library.marks(a).unwrap(), [mark.clone()]);
    mark.color = "green".into();
    library.save_mark(a, &mark).unwrap();
    assert_eq!(library.marks(a).unwrap(), [mark.clone()]);
    library.remove_mark(mark.id).unwrap();
    assert!(library.marks(a).unwrap().is_empty());
    assert_eq!(library.save_mark(a, &mark).unwrap(), mark.id);

    library.remove_documents(&[a]).unwrap();
    assert!(library.save_mark(a, &mark).is_err());
    library.purge(0).unwrap();
    desk.import();
    assert_eq!(library.marks(desk.id("a")).unwrap(), [mark]);
}

#[test]
fn the_library_can_move_and_be_opened_elsewhere() {
    let desk = Desk::new();
    desk.add("a.pdf", &["yak one"]);
    desk.add("b.pdf", &["yak two"]);
    desk.import();
    fs::create_dir(desk.at("cloud")).unwrap();
    let home = desk.library.set_home(&desk.at("cloud"), |_| {}).unwrap();
    assert_eq!(
        home,
        desk.at("cloud/DadReader Library").canonicalize().unwrap()
    );
    assert_eq!((stored(&home), stored(&desk.at("library"))), (2, 0));
    assert_eq!(desk.library.page_sizes(desk.id("a")).unwrap().len(), 1);
    assert!(desk.library.set_home(&home, |_| {}).is_err());

    // New papers go there too, and the copy of the database follows.
    desk.add("c.pdf", &["yak three"]);
    desk.import();
    assert_eq!(stored(&home), 3);
    assert!(desk.library.save_copy().unwrap());
    assert!(!desk.library.save_copy().unwrap());
    // Its own files are never imported, even when it is inside a folder that is.
    assert_eq!(import(&desk.library, &desk.at("cloud")).added, 0);

    // Another computer.
    let other = Library::open(desk.at("other")).unwrap();
    assert_eq!(other.set_home(&desk.at("cloud"), |_| {}).unwrap(), home);
    assert_eq!(names(&other, "yak").len(), 3);
    assert_eq!(other.missing(Path::new("/nobody")).unwrap().gone.len(), 0);
    drop(other);
    let other = Library::open(desk.at("other")).unwrap();
    assert_eq!(other.home(), home);

    // A library with papers in it never takes over another one's folder.
    let third = Library::open(desk.at("third")).unwrap();
    import(&third, &desk.at("papers"));
    assert!(third.set_home(&desk.at("cloud"), |_| {}).is_err());
    assert_eq!(stored(&home), 3);
}
