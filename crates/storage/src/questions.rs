//! Question identity and causal ancestry only. The answer body stays in Studio.
//! Both the full workspace and the standalone progress client use these helpers.
use crate::Result;
use rusqlite::{Connection, params};

/// Bounds fan-in for the wire protocol. Extra concurrent branches remain open;
/// they are not silently treated as successfully reviewed.
pub const MAX_PARENTS: usize = 32;

/// Attach a newly scored question to all known tips in the same transaction.
/// Neither UUID sort order nor an observation timestamp establishes causality.
pub fn track_question(db: &Connection, book: &str, id: &str, question: &str) -> Result<()> {
    let mut stmt = db.prepare(
        "SELECT q.id, q.clock FROM progress_questions q
         WHERE q.book=? AND q.question=?
           AND NOT EXISTS (SELECT 1 FROM progress_edges e WHERE e.book=q.book AND e.parent=q.id)
         ORDER BY q.clock DESC, q.id LIMIT ?",
    )?;
    let parents = stmt
        .query_map(params![book, question, MAX_PARENTS], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let clock = parents
        .first()
        .map_or(0, |(_, c)| *c)
        .checked_add(1)
        .ok_or("question clock overflow")?;
    db.execute(
        "INSERT INTO progress_questions(book,id,question,clock) VALUES(?,?,?,?)",
        params![book, id, question, clock],
    )?;
    for (parent, _) in parents {
        db.execute(
            "INSERT INTO progress_edges(book,id,parent) VALUES(?,?,?)",
            params![book, id, parent],
        )?;
    }
    Ok(())
}

/// One entry per question. Unseen concurrent failures require another review,
/// even when a different branch has more successful attempts.
pub fn review_status(db: &Connection, scope: Option<&str>) -> Result<Vec<(String, bool)>> {
    let mut stmt = db.prepare(
        "SELECT q.question, MAX(a.earned < a.possible)
         FROM progress_questions q JOIN attempts a USING(book,id)
         WHERE (?1 IS NULL OR q.book=?1)
            AND NOT EXISTS (SELECT 1 FROM progress_edges e WHERE e.book=q.book AND e.parent=q.id)
         GROUP BY q.question ORDER BY q.question",
    )?;
    Ok(stmt
        .query_map([scope], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?)
}
