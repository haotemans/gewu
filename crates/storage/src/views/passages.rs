//! Pin the exact excerpt, not just the title of a matching document.
use super::*;
use sha2::{Digest, Sha256};

fn validate(text: &str) -> Result<()> {
    if text.trim().is_empty() || text.contains('\0') || text.chars().count() > 256 {
        return Err("expected 1–256 literal characters without NUL".into());
    }
    Ok(())
}

/// Fetch one active part at a time; never sort a result set containing whole
/// document bodies. Exclude chat, quiz and unpublished editor drafts.
fn read_part<T>(
    db: &Connection,
    book: Uuid,
    id: Uuid,
    part: usize,
    read: impl FnOnce(i64, &str, &str, &str) -> T,
) -> Result<Option<T>> {
    let mut stmt = db.prepare_cached(
        "SELECT h.rev,h.title,substr(e.label,1,128),coalesce(e.body,h.body)
         FROM heads h JOIN heads b ON b.id=h.book AND b.archived=0
         LEFT JOIN extracted e ON e.doc=h.id AND e.part=?3
         WHERE h.book=?1 AND h.id=?2 AND h.archived=0 AND
           (e.doc IS NOT NULL OR (?3=0 AND EXISTS(SELECT 1 FROM note_names n WHERE n.id=h.id)))",
    )?;
    let mut rows = stmt.query(params![book.to_string(), id.to_string(), part])?;
    let Some(row) = rows.next()? else {
        return Ok(None);
    };
    Ok(Some(read(
        row.get(0)?,
        row.get_ref(1)?.as_str()?,
        row.get_ref(2)?.as_str_or_null()?.unwrap_or("Markdown"),
        row.get_ref(3)?.as_str()?,
    )))
}

/// First literal match per part, in (UUID, part) order. SQLite's trigram
/// index is a candidate filter only; verify the exact text even on FTS hits.
pub fn passage_hits(
    db: &Connection,
    book: Uuid,
    text: &str,
    after: Option<(Uuid, usize)>,
) -> Result<Value> {
    validate(text)?;
    let (id, part) = after.map(|(id, p)| (id.to_string(), p)).unwrap_or_default();
    let mut sql = String::from(
        "SELECT h.id,0 FROM heads h JOIN note_names n ON n.id=h.id
         WHERE h.book=?1 AND h.archived=0 AND h.id>?2 AND instr(h.body,?4)>0 ",
    );
    let indexed = text.chars().count() >= 3;
    if indexed {
        sql.push_str("AND h.id IN (SELECT id FROM search_index WHERE search_index MATCH ?5) ");
    }
    sql.push_str(
        "UNION ALL
         SELECT e.doc,e.part FROM extracted e JOIN heads h ON h.id=e.doc
         WHERE h.book=?1 AND h.archived=0 AND (e.doc,e.part)>(?2,?3) AND instr(e.body,?4)>0 ",
    );
    if indexed {
        sql.push_str(
            "AND (e.doc,e.part) IN (SELECT doc,part FROM passages WHERE passages MATCH ?5) ",
        );
    }
    sql.push_str("ORDER BY 1,2 LIMIT 50");
    let mut stmt = db.prepare(&sql)?;
    let book_key = book.to_string();
    let needle = format!("\"{}\"", text.replace('"', "\"\""));
    let mut rows = if indexed {
        stmt.query(params![book_key, id, part, text, needle])?
    } else {
        stmt.query(params![book_key, id, part, text])?
    };
    let mut hits = vec![];
    // Keeping rows open also keeps the WAL read snapshot pinned.
    while let Some(row) = rows.next()? {
        let id: Uuid = row.get_ref(0)?.as_str()?.parse()?;
        let part: usize = row.get(1)?;
        let hit = read_part(db, book, id, part, |rev, title, label, body| {
            let start = body.find(text)?;
            let end = start + text.len();
            let before = body.floor_char_boundary(start.saturating_sub(96));
            let after = body.ceil_char_boundary((end + 96).min(body.len()));
            Some(json!({
                "source":{"id":id,"rev":rev,"part":part,"quote":text},
                "title":title,"label":label,"start":start,"end":end,
                "preview":&body[before..after],"preview_start":before,
                "part_sha256":format!("{:x}",Sha256::digest(body.as_bytes())),
            }))
        })?;
        hits.push(hit.flatten().ok_or("inconsistent passage index")?);
    }
    Ok(Value::Array(hits))
}

/// Re-extraction can replace text even when the original revision and the
/// matching characters at this offset haven't changed.
pub fn check_passage(
    db: &Connection,
    book: Uuid,
    key: (Uuid, i64, usize),
    start: usize,
    quote: &str,
    part_sha256: &str,
) -> Result<Value> {
    validate(quote)?;
    let (id, rev, part) = key;
    let valid = read_part(db, book, id, part, |current, _, _, body| {
        rev == current
            && body.get(start..).is_some_and(|s| s.starts_with(quote))
            && format!("{:x}", Sha256::digest(body.as_bytes())) == part_sha256
    })?;
    Ok(json!({"stale":!valid.unwrap_or(false)}))
}
