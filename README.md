# DadReader

A fast, local library for research PDFs. Import a folder of papers, search every
page of all of them at once, and see exactly which pages match.

Everything stays on your computer.

**Status:** early. The app imports, searches, and opens pages with matches highlighted.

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

## Licence

AGPL-3.0-or-later, as required by MuPDF.
