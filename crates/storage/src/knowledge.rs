use super::*;
use gewu_document::{Content, Document};
use gewu_knowledge::{key, occurrences, references};
use rusqlite::params;
use serde_json::{Value, json};
use std::collections::VecDeque;
use uuid::Uuid;

pub(super) fn update(db: &Connection, d: &Document) -> Result<()> {
    let id = d.id.to_string();
    db.execute("DELETE FROM note_names WHERE id=?", [&id])?;
    if let Content::Note { text } = &d.content
        && !d.archived
    {
        db.execute(
            "INSERT INTO note_names VALUES(?,?,?)",
            params![id, d.book.to_string(), key(&d.title)],
        )?;
        let mut insert = db.prepare_cached("INSERT INTO wiki_refs VALUES(?,?,?,?)")?;
        for link in references(text) {
            insert.execute(params![id, link.offset, link.target, link.heading])?;
        }
    }
    Ok(())
}

pub(super) fn rebuild(db: &Connection) -> Result<()> {
    db.execute_batch("DELETE FROM wiki_refs; DELETE FROM note_names;")?;
    let mut stmt = db.prepare(
        "SELECT v.data FROM heads h JOIN versions v ON v.id=h.id AND v.rev=h.rev
        WHERE h.archived=0 AND json_extract(v.data,'$.content.kind')='note'",
    )?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        update(db, &serde_json::from_str(&row.get::<_, String>(0)?)?)?;
    }
    Ok(())
}

/// Only return backlinks when the target is unique within its notebook.
pub fn references_for(db: &Connection, id: Uuid) -> Result<Value> {
    let mut stmt = db.prepare(
        "
        SELECT r.source,r.pos,r.target,r.heading,count(t.id),min(t.id)
        FROM note_names me JOIN note_names s ON s.book=me.book
        JOIN heads b ON b.id=s.book AND b.archived=0
        JOIN wiki_refs r ON s.id=r.source
        LEFT JOIN note_names t ON t.book=s.book AND t.name=r.target
        WHERE me.id=?1 AND (s.id=?1 OR r.target=me.name)
        GROUP BY r.source,r.pos
        HAVING r.source=?1 OR (count(t.id)=1 AND min(t.id)=?1)
        ORDER BY r.source,r.pos",
    )?;
    let mut out = Vec::new();
    // Rows are ordered by source and offset. Reuse the same SQLite read
    // snapshot and parse once per contributing note, not once per link.
    let mut head = db.prepare_cached("SELECT rev,body FROM heads WHERE id=?")?;
    let mut current = String::new();
    let mut rev = 0;
    let mut spans = VecDeque::new();
    let mut rows = stmt.query([id.to_string()])?;
    while let Some(row) = rows.next()? {
        let source = row.get_ref(0)?.as_str()?;
        let offset = row.get::<_, usize>(1)?;
        if source != current {
            current = source.to_owned();
            let mut note = head.query([source])?;
            let note = note.next()?.ok_or("missing wiki source")?;
            rev = note.get::<_, i64>(0)?;
            spans.clear();
            for o in occurrences(note.get_ref(1)?.as_str()?) {
                spans.push_back((o.reference, o.end, o.alias.map(str::to_owned), o.embed));
            }
        }
        // Backlink queries may omit earlier links to unrelated notes. Both
        // streams are in byte order; never attach text to a stale index row.
        let name = row.get_ref(2)?.as_str()?;
        let heading = row.get::<_, Option<String>>(3)?;
        while spans.front().is_some_and(|(r, ..)| r.offset < offset) {
            spans.pop_front();
        }
        let (_, end, alias, embed) = spans
            .pop_front()
            .filter(|(r, ..)| r.offset == offset && r.target == name && r.heading == heading)
            .ok_or("wiki source changed; reindex workspace")?;
        let count = row.get::<_, i64>(4)?;
        let target = if count == 1 {
            Some(row.get::<_, String>(5)?)
        } else {
            None
        };
        let state = match count {
            0 => "missing",
            1 => "resolved",
            _ => "ambiguous",
        };
        out.push(
            json!({"source":source,"source_rev":rev,"offset":offset,"end":end,"alias":alias,"embed":embed,
            "name":name,"heading":heading,
            "target":target,"state":state}),
        );
    }
    Ok(Value::Array(out))
}
