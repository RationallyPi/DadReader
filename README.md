# DadReader

A fast, local library for research PDFs. Import a folder of papers, search every
page of all of them at once, and see exactly which pages match.

Everything stays on your computer.

**Status:** the engine works from the command line. The Mac app comes next.

## Try it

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

- `crates/core`: the engine. MuPDF reads the PDFs in separate processes, SQLite
  stores the page text, and Tantivy indexes it. The index can be deleted at any
  time and is rebuilt from the database.
- `crates/cli`: the command-line tool.

```sh
cargo test                                                        # tests
cargo run --release --example make_papers -- target/bench/p 2000 14  # papers for speed tests
```

## Licence

AGPL-3.0-or-later, as required by MuPDF.
