# DadReader

A fast, local library for research PDFs. Import a folder of papers, search every
page of all of them at once, and see exactly which pages match.

Everything stays on your computer.

**Status:** early. The app imports, searches, opens pages with matches highlighted, and sorts papers into folders.

- **Folders:** open one on the left to see its papers and to search only inside it, including the folders it contains. Right-click a
  folder to rename or remove it, and right-click papers to move them. Folders exist only in the library; your
  own files are never moved.
- **Zoom:** Ctrl or Cmd with the scroll wheel, or pinch on a trackpad. Drag an empty spot with the left
  button, or any spot with the right button, to move the page around.
- **Copy text:** drag over words to select them, double-click for a word, three clicks for a paragraph. Copy with
  Ctrl or Cmd+C, or right-click for **Copy**, **Highlight** and **Add to note**.
- **Marking tools** (the pencil at the top right): highlight, underline, strike out, draw and write on the page, with
  undo and an eraser. Drag the thick bar at one end to move the tools, and the two thin lines at the other end to
  resize them. The turning arrow lays them flat or upright. Marks are kept in the library; the PDF itself never
  changes, so other programs don't show them.
- **Notes:** the button at the far right of the top bar shows or hides your notes beside the paper. Select text,
  right-click and choose **Add to note**: it goes into the note that is open, or into a new one. A note can collect
  passages from any number of papers, and every paper in it has its own colour. Click a paper at the top of the note
  to open it, or right-click a passage and choose **Open in source** to go to the place it was copied from. Right-click
  a note in the list to put it in a folder. Drag the line beside the notes to resize them. Notes save by themselves and
  are kept with the library.
- **Order of results:** pages with your words in a heading come first, then bold text. Papers that only mention
  them in their references come last.
- **Find in this paper:** the box above an open paper (Ctrl or Cmd+F) searches only that paper. Ctrl or
  Cmd+Shift+F goes to the library search.
- **Split screen** (the two pages at the top right): read two papers side by side. Papers open on the side you clicked last.
- **Remove from library:** right-click a paper. It can be restored from **Recently removed** for 30 days. Your own
  files are never deleted.
- **Refresh (↻):** finds papers whose original files were deleted, and asks before removing them. It only looks at
  file names and sizes, so it is quick.
- **Where the library is kept:** see **Settings** at the top right, where you can also move it, for example to iCloud Drive. Use it on
  one computer at a time.
- **Update** (the double arrow at the top right) installs the newest release and restarts the app.
- **Open in Finder:** right-click a paper to see the file it came from.
- **Watchlist folder:** PDFs put in `Documents/DadReader Watchlist` are added by themselves, also the ones that
  arrived while the app was closed. Choose another folder under **Settings**.

## The app

Download [DadReader.dmg](https://github.com/RationallyPi/DadReader/releases/latest/download/DadReader.dmg)
for Apple Silicon Macs, open it, and drag DadReader into Applications. It is not signed by Apple, so the
first time you open it, macOS blocks it: go to System Settings → Privacy & Security and choose Open Anyway.

To run it from source you need Node and the [Tauri prerequisites](https://tauri.app/start/prerequisites/):

```sh
cd app && npm install && npm run tauri dev
```

## Command line

You need [Rust](https://rustup.rs), a C compiler and libclang.

```sh
cargo build --release
target/release/dadreader import ~/Papers
target/release/dadreader search climate change and nepal
target/release/dadreader search --folder Papers/Livestock disease
```

The library is created in `./library`; use `--library <folder>` to put it elsewhere.

| Search | Finds |
| --- | --- |
| `climate change nepal` | all the words on one page, in any order and any form |
| `"climate change" nepal` | the exact phrase, plus a word |
| `drought OR flood` | either word |
| `nepal -india` | leaves out documents that mention India |

Documents that contain all the words, but never on one page, are listed separately.

## How it works

- `crates/core`: the engine. MuPDF reads and draws PDFs in separate processes, SQLite
  stores the page text, and Tantivy indexes it. The index can be deleted at any
  time and is rebuilt from the database.
- `crates/cli`: the command-line tool.
- `app`: the desktop app, built with Tauri and React.

```sh
cargo test                                                        # tests
cargo run --release --example make_papers -- target/bench/p 2000 14  # papers for speed tests
```

## Releasing

`scripts/release.sh <run id> <notes file>` publishes the app from a passed GitHub Actions run, signed with the
private key in `~/.tauri/dadreader.key`. Installed apps only accept updates signed with that key.

## Licence

AGPL-3.0-or-later, as required by MuPDF.
