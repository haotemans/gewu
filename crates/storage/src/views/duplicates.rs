//! Offline, non-destructive comparison of already extracted bibliography entries.
use super::*;
use std::collections::{HashMap, hash_map::Entry};

/// A conservative subset, not a registry lookup. Don't strip punctuation,
/// decode escaped separators or guess a DOI from the title or URL field.
fn comparison_key(raw: &str) -> Option<String> {
    if raw.len() > 1024 {
        return None;
    }
    let normalized = raw.trim().to_ascii_lowercase();
    let value = normalized
        .strip_prefix("doi:")
        .unwrap_or(&normalized)
        .trim();
    let doi = [
        "https://doi.org/",
        "http://doi.org/",
        "https://dx.doi.org/",
        "http://dx.doi.org/",
    ]
    .into_iter()
    .find_map(|prefix| value.strip_prefix(prefix))
    .unwrap_or(value);
    let (registrant, suffix) = doi.strip_prefix("10.")?.split_once('/')?;
    if !(4..=9).contains(&registrant.len())
        || !registrant.bytes().all(|b| b.is_ascii_digit())
        || !suffix.bytes().any(|b| b.is_ascii_alphanumeric())
        || !suffix
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-._;()/:".contains(&b))
    {
        return None;
    }
    Some(doi.to_string())
}

#[derive(Clone, Copy)]
struct EntryRef {
    id: Uuid,
    rev: i64,
    part: usize,
}

impl EntryRef {
    fn source(self) -> Value {
        json!({"id":self.id,"rev":self.rev,"part":self.part})
    }
}

/// N records with the same comparison key produce N−1 pairs, not N².
/// Replay the prefix on later pages to retain first occurrences across
/// cursors. Only DOI strings and locators live in memory, never file bodies.
pub fn literature_duplicates(
    db: &Connection,
    book: Uuid,
    after: Option<(Uuid, usize)>,
) -> Result<Value> {
    let mut stmt = db.prepare(
        "SELECT e.doc,h.rev,e.part,json_extract(e.metadata,'$.doi')
         FROM heads h JOIN extracted e ON e.doc=h.id JOIN heads b ON b.id=h.book
         WHERE h.book=?1 AND NOT b.archived AND NOT h.archived
           AND json_type(e.metadata,'$.key')='text' AND json_type(e.metadata,'$.doi')='text'
         ORDER BY e.doc,e.part",
    )?;
    let mut rows = stmt.query([book.to_string()])?;
    let mut first = HashMap::new();
    let mut out = Vec::new();
    while let Some(row) = rows.next()? {
        let Some(doi) = comparison_key(row.get_ref(3)?.as_str()?) else {
            continue;
        };
        let entry = EntryRef {
            id: row.get_ref(0)?.as_str()?.parse()?,
            rev: row.get(1)?,
            part: row.get(2)?,
        };
        match first.entry(doi) {
            Entry::Vacant(slot) => {
                slot.insert(entry);
            }
            Entry::Occupied(slot) => {
                if after.is_some_and(|cursor| (entry.id, entry.part) <= cursor) {
                    continue;
                }
                out.push(json!({
                    "doi":slot.key(), "first":slot.get().source(), "candidate":entry.source()
                }));
                if out.len() == 50 {
                    break;
                }
            }
        }
    }
    Ok(Value::Array(out))
}

#[cfg(test)]
mod tests {
    use super::comparison_key;

    #[test]
    fn compare_only_unambiguous_identifier_spellings() {
        for value in [
            "10.0000/a(b)/c.",
            " DOI: 10.0000/A(B)/c. ",
            "HTTP://DX.DOI.ORG/10.0000/a(b)/C.",
            "https://doi.org/10.0000/A(B)/C.",
        ] {
            assert_eq!(comparison_key(value).as_deref(), Some("10.0000/a(b)/c."));
        }
        for value in [
            "10.123/x",
            "11.1234/x",
            "10.abcd/x",
            "10.1234/",
            "10.1234/a b",
            "10.1234/a?b",
            "10.1234/a#b",
            "10.1234/a%2Fb",
            "https://other.example/10.0000/a",
            "10.1234/a\0b",
            &format!("10.1234/{}", "a".repeat(1024)),
        ] {
            assert_eq!(comparison_key(value), None);
        }
    }
}
