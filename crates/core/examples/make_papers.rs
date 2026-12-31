//! Generates a folder of synthetic papers for speed tests.
//!
//! make_papers <out dir> <documents> <pages each>
//!
//! Word frequencies follow Zipf's law, as in real prose, over a 60,000-word
//! vocabulary seeded with terms worth searching for.

#[path = "../tests/common/mod.rs"]
mod common;

use std::path::PathBuf;

const SEEDED: &[&str] = &[
    "the",
    "of",
    "and",
    "to",
    "in",
    "a",
    "is",
    "for",
    "that",
    "with",
    "was",
    "climate",
    "change",
    "farmers",
    "study",
    "water",
    "nepal",
    "data",
    "food",
    "risk",
    "adaptation",
    "drought",
    "soil",
    "yield",
    "flood",
    "policy",
    "pesticide",
    "glacier",
    "monsoon",
    "terrace",
];

struct Random(u64);

impl Random {
    fn next(&mut self) -> f64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 >> 11) as f64 / (1u64 << 53) as f64
    }
}

fn word(rank: usize) -> String {
    if let Some(w) = SEEDED.get(rank) {
        return w.to_string();
    }
    let syllables = [
        "ka", "ro", "mi", "ten", "sul", "ve", "por", "al", "ni", "ced", "ur", "bo", "lat", "es",
        "gri", "ho",
    ];
    let mut n = rank;
    let mut out = String::new();
    while n > 0 {
        out.push_str(syllables[n % 16]);
        n /= 16;
    }
    out
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let [_, out, docs, pages] = args.as_slice() else {
        panic!("usage: make_papers <out dir> <documents> <pages each>");
    };
    let (out, docs, pages) = (
        PathBuf::from(out),
        docs.parse::<usize>().unwrap(),
        pages.parse::<usize>().unwrap(),
    );
    std::fs::create_dir_all(&out).unwrap();
    let words: Vec<String> = (0..60_000).map(word).collect();
    let threads = std::thread::available_parallelism().map_or(2, |n| n.get());
    std::thread::scope(|s| {
        for t in 0..threads {
            let (out, words) = (&out, &words);
            s.spawn(move || {
                for d in (t..docs).step_by(threads) {
                    let mut random = Random(0x9E37_79B9_7F4A_7C15 ^ (d as u64 + 1));
                    let text: Vec<String> = (0..pages)
                        .map(|_| {
                            let mut page = String::new();
                            for i in 0..500 {
                                let rank = (words.len() as f64).powf(random.next()) as usize - 1;
                                page.push_str(&words[rank.min(words.len() - 1)]);
                                page.push(if i % 10 == 9 { '\n' } else { ' ' });
                            }
                            page
                        })
                        .collect();
                    std::fs::write(out.join(format!("paper-{d:05}.pdf")), common::pdf(&text))
                        .unwrap();
                }
            });
        }
    });
}
