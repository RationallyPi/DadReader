mod common;

use std::fs;
use std::path::{Path, PathBuf};

use dadreader_core::{ImportOptions, ImportReport, Library, Query, Watcher};
use tempfile::TempDir;

fn write(path: PathBuf, page: &str) -> PathBuf {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(&path, common::pdf(&[page])).unwrap();
    path
}

fn open(dir: &TempDir) -> Library {
    Library::open(dir.path().join("library")).unwrap()
}

fn import_into(library: &Library, path: &Path, into: &str) -> ImportReport {
    let options = ImportOptions {
        into,
        ..Default::default()
    };
    library.import(&[path.into()], &options, |_| {}).unwrap()
}

/// Papers about water in folders with names that are easy to mix up.
fn shelves(dir: &TempDir) -> Library {
    let root = dir.path().join("R");
    write(root.join("Livestock/goats.pdf"), "water for goats");
    write(root.join("Livestock/Dairy/cows.pdf"), "water for cows");
    write(root.join("Livestock 100%/pigs.pdf"), "water for pigs");
    write(root.join("Climate/rain.pdf"), "water from rain");
    write(
        root.join("Climate/apart.pdf"),
        "goats appear without the other word",
    );
    let library = open(dir);
    assert_eq!(import_into(&library, &root, "").added, 5);
    library
}

fn names(library: &Library, query: &str, folder: &str) -> Vec<String> {
    let found = library.search_in(&Query::parse(query), folder).unwrap();
    let mut names: Vec<_> = found.same_page.into_iter().map(|d| d.name).collect();
    names.sort();
    names
}

fn folders(library: &Library) -> Vec<(String, i64)> {
    let folders = library.folders().unwrap();
    folders.into_iter().map(|f| (f.path, f.documents)).collect()
}

fn pairs(expected: &[(&str, i64)]) -> Vec<(String, i64)> {
    expected.iter().map(|(p, n)| (p.to_string(), *n)).collect()
}

#[test]
fn searches_only_the_chosen_folder() {
    let dir = TempDir::new().unwrap();
    let library = shelves(&dir);
    assert_eq!(names(&library, "water", "").len(), 4);
    assert_eq!(names(&library, "water", "R/Livestock"), ["cows", "goats"]);
    assert_eq!(names(&library, "water", "R/Livestock/Dairy"), ["cows"]);
    assert_eq!(names(&library, "water", "R/Livestock 100%"), ["pigs"]);
    assert!(names(&library, "water", "R/Live").is_empty());
    assert!(names(&library, "water", "R/Nowhere").is_empty());
}

#[test]
fn scattered_matches_also_stay_in_the_folder() {
    let dir = TempDir::new().unwrap();
    for folder in ["Livestock", "Climate"] {
        let path = dir.path().join(format!("R/{folder}/{folder}.pdf"));
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let pages = [format!("drought {folder}"), "milk yields".into()];
        fs::write(path, common::pdf(&[&pages[0], &pages[1]])).unwrap();
    }
    let library = open(&dir);
    import_into(&library, &dir.path().join("R"), "");
    let found = library
        .search_in(&Query::parse("drought milk"), "R/Livestock")
        .unwrap();
    assert!(found.same_page.is_empty());
    assert_eq!(found.across_pages.len(), 1);
    assert_eq!(found.across_pages[0].name, "Livestock");
}

#[test]
fn lists_folders_and_what_is_in_them() {
    let dir = TempDir::new().unwrap();
    let library = shelves(&dir);
    assert_eq!(
        folders(&library),
        pairs(&[
            ("R", 5),
            ("R/Climate", 2),
            ("R/Livestock", 2),
            ("R/Livestock/Dairy", 1),
            ("R/Livestock 100%", 1),
        ])
    );
    let docs = library.documents("R/Livestock").unwrap();
    let docs: Vec<_> = docs.iter().map(|d| d.name.as_str()).collect();
    assert_eq!(docs, ["cows", "goats"]);
    assert_eq!(library.documents("").unwrap().len(), 5);
}

#[test]
fn creates_renames_and_removes_folders() {
    let dir = TempDir::new().unwrap();
    let library = shelves(&dir);
    assert_eq!(
        library.create_folder(" Soil / Terraces ").unwrap(),
        "Soil/Terraces"
    );
    assert!(folders(&library).contains(&("Soil/Terraces".into(), 0)));

    for bad in ["", "  ", "Soil//x", "r/livestock"] {
        assert!(library.create_folder(bad).is_err(), "{bad:?}");
    }
    assert!(library.rename_folder("R/Livestock", "R/Climate").is_err());
    assert!(library.rename_folder("R", "R/Inner").is_err());

    // Only the capitals change, and everything inside comes along.
    library.rename_folder("R/Livestock", "R/LIVESTOCK").unwrap();
    library.rename_folder("R/LIVESTOCK", "Animals").unwrap();
    assert_eq!(names(&library, "water", "Animals"), ["cows", "goats"]);
    assert_eq!(names(&library, "water", "Animals/Dairy"), ["cows"]);
    assert_eq!(names(&library, "water", "R/Livestock 100%"), ["pigs"]);

    // Papers in a removed folder move up, and so do the folders inside it.
    assert_eq!(library.remove_folder("Animals").unwrap(), "");
    assert_eq!(names(&library, "water", "Dairy"), ["cows"]);
    assert_eq!(names(&library, "water", "").len(), 4);
    assert_eq!(library.remove_folder("R/Climate").unwrap(), "R");
    assert_eq!(
        folders(&library),
        pairs(&[
            ("Dairy", 1),
            ("R", 3),
            ("R/Livestock 100%", 1),
            ("Soil", 0),
            ("Soil/Terraces", 0),
        ])
    );
}

#[test]
fn moves_documents_and_remembers_emptied_folders() {
    let dir = TempDir::new().unwrap();
    let library = shelves(&dir);
    let cows = library.documents("R/Livestock/Dairy").unwrap()[0].id;
    library.move_documents(&[cows], "R/Climate").unwrap();
    assert_eq!(names(&library, "water", "R/Climate"), ["cows", "rain"]);
    drop(library);

    let library = open(&dir);
    assert!(folders(&library).contains(&("R/Livestock/Dairy".into(), 0)));
    assert_eq!(names(&library, "water", "R/Climate"), ["cows", "rain"]);
    // Importing the same files again must not undo the move.
    import_into(&library, &dir.path().join("R"), "");
    assert_eq!(names(&library, "water", "R/Climate"), ["cows", "rain"]);
}

#[test]
fn imports_into_the_open_folder() {
    let dir = TempDir::new().unwrap();
    let library = open(&dir);
    let single = write(dir.path().join("one.pdf"), "single paper");
    import_into(&library, &single, "Livestock");
    write(dir.path().join("Goats/two.pdf"), "second paper");
    import_into(&library, &dir.path().join("Goats"), "Livestock");
    assert_eq!(
        folders(&library),
        pairs(&[("Livestock", 2), ("Livestock/Goats", 1)])
    );
}

#[test]
fn shows_the_original_or_else_the_copy() {
    let dir = TempDir::new().unwrap();
    let original = write(dir.path().join("a.pdf"), "some paper")
        .canonicalize()
        .unwrap();
    let library = open(&dir);
    import_into(&library, &original, "");
    let doc = library.documents("").unwrap()[0].id;
    assert_eq!(library.file_of(doc).unwrap(), original);
    fs::remove_file(&original).unwrap();
    let copy = library.file_of(doc).unwrap();
    assert!(copy.starts_with(library.root()) && copy.exists());
    assert!(library.file_of(99).is_err());
}

/// What the app does every few seconds.
fn look(watcher: &mut Watcher, library: &Library) -> Option<ImportReport> {
    let ready = watcher.check(library).unwrap();
    (!ready.is_empty()).then(|| watcher.import(library, ready, |_| {}).unwrap())
}

#[test]
fn watched_folder_imports_finished_files_once() {
    let dir = TempDir::new().unwrap();
    let inbox = dir.path().join("inbox");
    write(inbox.join("Early Rain.pdf"), "water from rain");
    write(inbox.join("Livestock/Goats.pdf"), "water for goats");
    // Safari keeps unfinished downloads in a folder like this.
    write(inbox.join("late.pdf.download/late.pdf"), "not yet");
    let library = open(&dir);
    let mut watcher = Watcher::new(&inbox);

    // A file seen for the first time may still be being copied.
    assert!(look(&mut watcher, &library).is_none());
    let mut report = look(&mut watcher, &library).unwrap();
    report.names.sort();
    assert_eq!(report.names, ["Early Rain", "Goats"]);
    assert_eq!(
        folders(&library),
        pairs(&[("Livestock", 1), ("Watchlist", 1)])
    );
    assert!(look(&mut watcher, &library).is_none());

    // One that keeps growing waits until it stops.
    let whole = common::pdf(&["water in rivers"]);
    let slow = inbox.join("slow.pdf");
    fs::write(&slow, &whole[..whole.len() / 3]).unwrap();
    assert!(look(&mut watcher, &library).is_none());
    fs::write(&slow, &whole).unwrap();
    assert!(look(&mut watcher, &library).is_none());
    assert_eq!(look(&mut watcher, &library).unwrap().names, ["slow"]);

    // After a restart only what was added in the meantime is new.
    write(inbox.join("offline.pdf"), "water at night");
    let mut watcher = Watcher::new(&inbox);
    assert!(look(&mut watcher, &library).is_none());
    assert_eq!(look(&mut watcher, &library).unwrap().names, ["offline"]);
    assert_eq!(names(&library, "water", "Watchlist").len(), 3);
}

#[test]
fn watched_folder_reports_a_bad_file_once() {
    let dir = TempDir::new().unwrap();
    let inbox = dir.path().join("inbox");
    fs::create_dir_all(&inbox).unwrap();
    fs::write(inbox.join("broken.pdf"), "not a pdf").unwrap();
    let library = open(&dir);
    for expected in [1, 0] {
        let mut watcher = Watcher::new(&inbox);
        assert!(look(&mut watcher, &library).is_none());
        let report = look(&mut watcher, &library).unwrap();
        assert_eq!((report.added, report.failed.len()), (0, expected));
        assert!(look(&mut watcher, &library).is_none());
    }
    fs::remove_dir_all(&inbox).unwrap();
    assert!(Watcher::new(&inbox).check(&library).is_err());
}

#[test]
fn opens_a_library_from_before_folders() {
    let dir = TempDir::new().unwrap();
    drop(shelves(&dir));
    let path = dir.path().join("library/library.db");
    let db = rusqlite::Connection::open(path).unwrap();
    db.execute_batch(
        "DROP TABLE notes; DROP TABLE note_papers; DROP TABLE clips; DROP TABLE marks; DROP TRIGGER folders_added; DROP TRIGGER folders_deleted;
         DROP VIEW live; DROP TABLE emphasis;
         DROP TRIGGER docs_added; DROP TRIGGER docs_changed; DROP TRIGGER docs_deleted;
         DROP TABLE changes;
         ALTER TABLE docs DROP COLUMN removed_at; ALTER TABLE docs DROP COLUMN styled;
         DROP TABLE folders; DROP TABLE settings; PRAGMA user_version = 1;",
    )
    .unwrap();
    drop(db);
    let library = open(&dir);
    assert_eq!(folders(&library).len(), 5);
    assert_eq!(names(&library, "water", "R/Livestock"), ["cows", "goats"]);
    library.set_setting("watch", "/somewhere").unwrap();
    assert_eq!(library.setting("watch").unwrap().unwrap(), "/somewhere");
    assert_eq!(library.setting("other").unwrap(), None);
}

#[test]
fn details_list_recent_papers_and_failures_that_still_exist() {
    let dir = TempDir::new().unwrap();
    let root = dir.path().join("R");
    write(root.join("a.pdf"), "first");
    fs::write(root.join("broken.pdf"), "not a pdf").unwrap();
    let library = open(&dir);
    import_into(&library, &root, "");
    let late = write(dir.path().join("b.pdf"), "second");
    import_into(&library, &late, "Soil");

    let details = library.details().unwrap();
    assert_eq!(details.stats.documents, 2);
    assert!(details.bytes > 0);
    let recent: Vec<_> = details.recent.iter().map(|r| r.name.as_str()).collect();
    assert_eq!(recent, ["b", "a"]);
    assert_eq!(details.recent[0].folder, "Soil");
    assert_eq!(details.failed.len(), 1);
    fs::remove_file(root.join("broken.pdf")).unwrap();
    assert!(library.details().unwrap().failed.is_empty());
}
