use std::io::{IsTerminal, Write};
use std::path::PathBuf;
use std::time::Instant;

use anyhow::Result;
use clap::{Parser, Subcommand};
use dadreader_core::{DocResult, ImportOptions, Library, Query, Snippet, WorkerCommand};

#[derive(Parser)]
#[command(version, about = "Import PDFs and search every page")]
struct Cli {
    /// Folder that holds the library
    #[arg(long, short, global = true, default_value = "library")]
    library: PathBuf,
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Import PDF files, or folders of them
    Import {
        #[arg(required = true)]
        paths: Vec<PathBuf>,
        /// Files to read at once (0 = automatic)
        #[arg(long, default_value_t = 0)]
        threads: usize,
    },
    /// Search the library, e.g. climate change nepal -india "food security"
    Search {
        #[arg(required = true, allow_hyphen_values = true)]
        query: Vec<String>,
        /// How many documents to show
        #[arg(long, short = 'n', default_value_t = 10)]
        limit: usize,
        /// Only look in this folder and the folders inside it
        #[arg(long, short, default_value = "")]
        folder: String,
    },
    /// List the folders in the library
    Folders,
    /// Show what is in the library
    Stats,
}

const PDF_WORKER: &str = "--pdf-worker";

fn main() -> Result<()> {
    // Imports start this same program again to read PDFs.
    if std::env::args_os().nth(1).is_some_and(|a| a == PDF_WORKER) {
        return Ok(dadreader_core::serve_pdf_worker()?);
    }
    let cli = Cli::parse();
    let library = Library::open(&cli.library)?.with_worker(WorkerCommand {
        program: std::env::current_exe()?,
        args: vec![PDF_WORKER.into()],
    });
    library.add_styles(|_| {})?;
    match cli.command {
        Command::Import { paths, threads } => import(&library, &paths, threads),
        Command::Search {
            query,
            limit,
            folder,
        } => search(&library, &query.join(" "), &folder, limit),
        Command::Folders => {
            for f in library.folders()? {
                println!("{} ({})", f.path, f.documents);
            }
            Ok(())
        }
        Command::Stats => {
            let s = library.stats()?;
            println!("{} documents, {} pages", s.documents, s.pages);
            println!(
                "{} pages without readable text; {} documents with none at all",
                s.blank_pages, s.documents_without_text
            );
            Ok(())
        }
    }
}

fn import(library: &Library, paths: &[PathBuf], threads: usize) -> Result<()> {
    let start = Instant::now();
    let live = std::io::stderr().is_terminal();
    let options = ImportOptions {
        threads,
        ..Default::default()
    };
    let report = library.import(paths, &options, |p| {
        if live {
            eprint!("\r{} / {}", p.done, p.total);
            let _ = std::io::stderr().flush();
        }
    })?;
    if live {
        eprintln!();
    }
    println!(
        "Added {} documents ({} pages) in {:.1}s",
        report.added,
        report.pages,
        start.elapsed().as_secs_f32()
    );
    println!(
        "Skipped {} duplicates, {} already imported",
        report.duplicates, report.unchanged
    );
    println!("{} pages have no readable text", report.blank_pages);
    println!("{} failed", report.failed.len());
    for f in &report.failed {
        println!("  {}: {}", f.path, f.reason);
    }
    Ok(())
}

fn search(library: &Library, input: &str, folder: &str, limit: usize) -> Result<()> {
    let query = Query::parse(input);
    let start = Instant::now();
    let results = library.search_in(&query, folder)?;
    let took = start.elapsed();
    let pages: usize = results.same_page.iter().map(|d| d.pages.len()).sum();
    println!(
        "{} documents, {pages} pages in {:.1} ms",
        results.same_page.len(),
        took.as_secs_f64() * 1e3
    );
    show(library, &query, &results.same_page, limit)?;
    if !results.across_pages.is_empty() {
        println!(
            "\nWords found, but on different pages: {} documents",
            results.across_pages.len()
        );
        show(library, &query, &results.across_pages, limit)?;
    }
    Ok(())
}

fn show(library: &Library, query: &Query, docs: &[DocResult], limit: usize) -> Result<()> {
    for doc in docs.iter().take(limit) {
        let pages: Vec<String> = doc.pages.iter().map(i64::to_string).collect();
        println!(
            "\n{}\n  best page {} of {}",
            doc.name,
            doc.best_page,
            pages.join(", ")
        );
        for page in doc.pages.iter().take(3) {
            println!(
                "  p{page}: {}",
                mark(&library.snippet(doc.id, *page, query)?)
            );
        }
    }
    Ok(())
}

fn mark(snippet: &Snippet) -> String {
    let mut out = String::new();
    let mut at = 0;
    for r in &snippet.highlights {
        out.push_str(&snippet.text[at..r.start]);
        out.push_str(&format!("[{}]", &snippet.text[r.clone()]));
        at = r.end;
    }
    out + &snippet.text[at..]
}
