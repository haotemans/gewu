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
    legacy_metadata: bool,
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
        "WITH literature AS (
             SELECT e.doc,h.rev,e.part,
                CASE WHEN json_type(e.metadata,'$.doi_raw') IS NULL
                    THEN json_extract(e.metadata,'$.doi')
                    ELSE json_extract(e.metadata,'$.doi_raw')
                END AS raw,
                json_type(e.metadata,'$.doi_raw') IS NULL AS legacy
             FROM heads h JOIN extracted e ON e.doc=h.id JOIN heads b ON b.id=h.book
             WHERE h.book=?1 AND NOT b.archived AND NOT h.archived
               AND json_type(e.metadata,'$.key')='text'
         )
         SELECT doc,rev,part,raw,legacy FROM literature
         WHERE typeof(raw)='text' ORDER BY doc,part",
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
            legacy_metadata: row.get(4)?,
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
                    "doi":slot.key(), "first":slot.get().source(), "candidate":entry.source(),
                    "legacy_metadata":slot.get().legacy_metadata || entry.legacy_metadata,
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
    use super::*;

    #[test]
    fn legacy_records_remain_candidates_but_are_marked_for_reextraction() -> Result<()> {
        let db = Connection::open_in_memory()?;
        db.execute_batch(
            "CREATE TABLE heads(id TEXT,book TEXT,rev INTEGER,archived INTEGER);
             CREATE TABLE extracted(doc TEXT,part INTEGER,metadata TEXT);",
        )?;
        let book = Uuid::from_u128(1).to_string();
        let doc = Uuid::from_u128(2).to_string();
        db.execute(
            "INSERT INTO heads VALUES(?1,?1,1,0),(?2,?1,1,0)",
            params![book, doc],
        )?;
        for (i, metadata) in [
            json!({"key":"legacy","doi":"10.0000/k"}),
            json!({"key":"new","doi":"10.0000/k","doi_raw":"10.0000/K"}),
            json!({"key":"ambiguous","doi":"10.0000/k","doi_raw":"10.0000/K"}),
            json!({"key":"invalid","doi":"10.0000/k","doi_raw":null}),
        ]
        .into_iter()
        .enumerate()
        {
            db.execute(
                "INSERT INTO extracted VALUES(?,?,?)",
                params![doc, i, metadata.to_string()],
            )?;
        }
        let matches = literature_duplicates(&db, book.parse()?, None)?;
        assert_eq!(matches.as_array().unwrap().len(), 1);
        assert_eq!(matches[0]["legacy_metadata"], true);
        assert_eq!(matches[0]["first"]["part"], 0);
        assert_eq!(matches[0]["candidate"]["part"], 1);
        Ok(())
    }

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
