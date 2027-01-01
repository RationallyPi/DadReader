//! What the user typed, turned into something searchable.
//!
//! `climate change and nepal`   every word, in any order
//! `"climate change" nepal`     an exact phrase plus a word
//! `drought OR flood`           either
//! `nepal -india`               leave out documents that mention India

use crate::text::{exact_analyzer, stem_analyzer, words};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Atom {
    /// Matches any form of the word.
    Word { word: String, stem: String },
    /// Matches these words exactly, in this order.
    Phrase(Vec<String>),
    /// Matches every word that begins like this.
    Prefix(String),
}

/// Every clause must match; a clause matches if any of its atoms does.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Query {
    pub clauses: Vec<Vec<Atom>>,
    pub exclude: Vec<Atom>,
}

/// Dropped from a search unless quoted, or unless there is nothing else in it.
const STOP_WORDS: &[&str] = &[
    "a", "an", "and", "are", "as", "at", "be", "by", "for", "from", "in", "is", "it", "of", "on",
    "or", "that", "the", "this", "to", "was", "were", "with",
];

impl Query {
    pub fn parse(input: &str) -> Query {
        let mut clauses: Vec<(Vec<Atom>, bool)> = Vec::new();
        let mut exclude = Vec::new();
        let mut either = false;

        for piece in split(input) {
            if !piece.quoted && !piece.negated {
                match piece.text {
                    "OR" | "|" => {
                        either = !clauses.is_empty();
                        continue;
                    }
                    "AND" | "&" => continue,
                    _ => {}
                }
            }
            let Some(atom) = atom(piece.text, piece.quoted) else {
                continue;
            };
            if piece.negated {
                exclude.push(atom);
                continue;
            }
            let filler =
                matches!(&atom, Atom::Word { word, .. } if STOP_WORDS.contains(&word.as_str()));
            match clauses.last_mut() {
                Some((atoms, last_filler)) if either => {
                    atoms.push(atom);
                    *last_filler = false;
                }
                _ => clauses.push((vec![atom], filler)),
            }
            either = false;
        }

        if clauses.iter().any(|(_, filler)| !filler) {
            clauses.retain(|(_, filler)| !filler);
        }
        let mut unique: Vec<Vec<Atom>> = Vec::new();
        for (atoms, _) in clauses {
            if !unique.contains(&atoms) {
                unique.push(atoms);
            }
        }
        Query {
            clauses: unique,
            exclude,
        }
    }

    /// For searching while typing: the last word may be unfinished, so "clim" finds "climate".
    pub fn parse_typing(input: &str) -> Query {
        let mut query = Self::parse(input);
        let unfinished = input.ends_with(|c: char| c.is_alphanumeric());
        if unfinished && let Some(atoms) = query.clauses.last_mut() {
            let typed = words(&mut exact_analyzer(), input)
                .pop()
                .unwrap_or_default();
            if let Some(Atom::Word { word, .. }) = atoms.last()
                && *word == typed
            {
                atoms.push(Atom::Prefix(typed));
            }
        }
        query
    }

    pub fn is_empty(&self) -> bool {
        self.clauses.is_empty()
    }
}

fn atom(text: &str, quoted: bool) -> Option<Atom> {
    let mut found = words(&mut exact_analyzer(), text);
    match found.len() {
        0 => None,
        1 if !quoted => {
            let word = found.remove(0);
            let stem = words(&mut stem_analyzer(), &word).pop()?;
            Some(Atom::Word { word, stem })
        }
        // "rain-fed" typed without quotes is still two adjacent words.
        _ => Some(Atom::Phrase(found)),
    }
}

struct Piece<'a> {
    text: &'a str,
    quoted: bool,
    negated: bool,
}

fn is_quote(c: char) -> bool {
    matches!(c, '"' | '“' | '”' | '„' | '«' | '»')
}

fn split(input: &str) -> Vec<Piece<'_>> {
    let mut pieces = Vec::new();
    let mut rest = input.trim_start();
    while !rest.is_empty() {
        let negated = rest.starts_with('-') && rest.len() > 1;
        if negated {
            rest = &rest[1..];
        }
        let first = rest.chars().next().unwrap_or(' ');
        let quoted = is_quote(first);
        if quoted {
            rest = &rest[first.len_utf8()..];
        }
        // An unclosed quote runs to the end, which suits searching while typing.
        let end = rest
            .find(|c: char| is_quote(c) || (!quoted && c.is_whitespace()))
            .unwrap_or(rest.len());
        pieces.push(Piece {
            text: &rest[..end],
            quoted,
            negated,
        });
        rest = &rest[end..];
        if quoted {
            rest = rest.strip_prefix(is_quote).unwrap_or(rest);
        }
        rest = rest.trim_start();
    }
    pieces
}

#[cfg(test)]
mod tests {
    use super::*;

    fn show(input: &str) -> String {
        let atom = |a: &Atom| match a {
            Atom::Word { word, .. } => word.clone(),
            Atom::Phrase(p) => format!("\"{}\"", p.join(" ")),
            Atom::Prefix(start) => format!("{start}*"),
        };
        let q = match input.strip_prefix("typing:") {
            Some(input) => Query::parse_typing(input),
            None => Query::parse(input),
        };
        let mut parts: Vec<String> = q
            .clauses
            .iter()
            .map(|c| c.iter().map(atom).collect::<Vec<_>>().join("|"))
            .collect();
        parts.extend(q.exclude.iter().map(|a| format!("-{}", atom(a))));
        parts.join(" ")
    }

    #[test]
    fn plain_words_drop_filler() {
        assert_eq!(show("Climate change and nepal"), "climate change nepal");
        assert_eq!(show("climate AND nepal nepal"), "climate nepal");
        assert_eq!(show("to be"), "to be");
    }

    #[test]
    fn phrases_or_and_exclusions() {
        assert_eq!(show("“climate change” nepal"), "\"climate change\" nepal");
        assert_eq!(show("drought OR flood nepal"), "drought|flood nepal");
        assert_eq!(
            show("nepal -india -\"sri lanka\""),
            "nepal -india -\"sri lanka\""
        );
        assert_eq!(show("rain-fed"), "\"rain fed\"");
        assert_eq!(show("\"state of the art"), "\"state of the art\"");
        assert_eq!(show("\"farmers\""), "\"farmers\"");
    }

    #[test]
    fn the_word_being_typed_may_be_unfinished() {
        assert_eq!(show("typing:climate cha"), "climate cha|cha*");
        assert_eq!(show("typing:climate change "), "climate change");
        assert_eq!(show("typing:\"climate ch"), "\"climate ch\"");
        assert_eq!(show("typing:climate and"), "climate");
        assert_eq!(show("typing:"), "");
    }

    #[test]
    fn odd_input_does_not_break() {
        for s in [
            "", "  ", "-", "\"", "\"\"", "OR", "OR nepal", "nepal OR", "--", "-\"", "!!! ???",
        ] {
            Query::parse(s);
        }
        assert_eq!(show("OR nepal OR"), "nepal");
        assert!(Query::parse("-india").is_empty());
    }

    #[test]
    fn stems_words() {
        assert_eq!(
            Query::parse("Farmers").clauses[0][0],
            Atom::Word {
                word: "farmers".into(),
                stem: "farmer".into()
            }
        );
    }
}
