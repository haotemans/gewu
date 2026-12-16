//! Question identity and causal ancestry only. The answer body stays in Studio.
//! Both the full workspace and the standalone progress client use these helpers.
use crate::Result;
use rusqlite::{Connection, params};

/// Bounds fan-in for the wire protocol. Extra concurrent branches remain open;
/// they are not silently treated as successfully reviewed.
pub const MAX_PARENTS: usize = 32;

fn tips_objects(db: &Connection) -> Result<u32> {
    Ok(db.query_row(
        "SELECT count(*) FROM sqlite_schema WHERE name IN (
            'progress_tips','progress_tips_by_question',
            'progress_tips_question_insert','progress_tips_question_delete','progress_tips_question_update',
            'progress_tips_edge_insert','progress_tips_edge_delete','progress_tips_edge_update')",
        [],
        |r| r.get(0),
    )?)
}

pub(crate) fn tips_ready(db: &Connection) -> Result<bool> {
    Ok(tips_objects(db)? == 8)
}

#[cfg(feature = "workspace")]
pub(crate) fn check_tips(db: &Connection) -> Result<()> {
    match tips_objects(db)? {
        0 => return Ok(()), // Older workspaces and portable snapshots.
        8 => {}
        _ => return Err(TIP_ERROR.into()),
    }
    let mismatch: bool = db.query_row(
        "WITH source AS (
            SELECT q.book,q.id,q.question,q.clock FROM progress_questions q
            WHERE NOT EXISTS(SELECT 1 FROM progress_edges e WHERE e.book=q.book AND e.parent=q.id)
        )
        SELECT EXISTS(SELECT * FROM source EXCEPT SELECT * FROM progress_tips)
            OR EXISTS(SELECT * FROM progress_tips EXCEPT SELECT * FROM source)",
        [],
        |row| row.get(0),
    )?;
    if mismatch {
        return Err(TIP_ERROR.into());
    }
    Ok(())
}

/// Called in a writer transaction. Recover a missing projection or trigger
/// before proceeding, without scanning historical events on routine open.
pub(crate) fn init_tips(db: &Connection, force_rebuild: bool) -> Result<()> {
    let ready = tips_ready(db)?;
    if !ready {
        db.execute_batch(include_str!("progress_tips.sql"))?;
    }
    if !ready || force_rebuild {
        rebuild_tips(db)?;
    }
    Ok(())
}

fn rebuild_tips(db: &Connection) -> Result<()> {
    db.execute_batch(
        "DELETE FROM progress_tips;
         INSERT INTO progress_tips
         SELECT q.book,q.id,q.question,q.clock FROM progress_questions q
         WHERE NOT EXISTS (SELECT 1 FROM progress_edges e WHERE e.book=q.book AND e.parent=q.id);",
    )?;
    Ok(())
}

/// Discard the local projection only on an isolated snapshot copy. Restore or
/// merge always derives from the canonical question and edge tables.
#[cfg(feature = "workspace")]
pub fn strip_question_tips_from_snapshot(copy: &Connection) -> Result<()> {
    let tx = copy.unchecked_transaction()?;
    tx.execute_batch(
        "DROP TRIGGER IF EXISTS progress_tips_question_insert;
         DROP TRIGGER IF EXISTS progress_tips_question_delete;
         DROP TRIGGER IF EXISTS progress_tips_question_update;
         DROP TRIGGER IF EXISTS progress_tips_edge_insert;
         DROP TRIGGER IF EXISTS progress_tips_edge_delete;
         DROP TRIGGER IF EXISTS progress_tips_edge_update;
         DROP TABLE IF EXISTS progress_tips;",
    )?;
    tx.commit()?;
    Ok(())
}

const TIP_ERROR: &str = "question frontier inconsistent; rebuild workspace index before writing";
const TIP_VALIDATE: &str = "SELECT 1 FROM progress_questions q WHERE q.book=? AND q.id=?
    AND q.question=? AND q.clock=?
    AND NOT EXISTS(SELECT 1 FROM progress_edges e WHERE e.book=q.book AND e.parent=q.id)";
const TIP_QUERY: &str = "SELECT id,clock FROM progress_tips
                        WHERE book=? AND question=? ORDER BY clock DESC,id LIMIT ?";

/// Attach a newly scored question to all known tips in the same transaction.
/// Neither UUID sort order nor an observation timestamp establishes causality.
pub fn track_question(db: &Connection, book: &str, id: &str, question: &str) -> Result<()> {
    record_question(db, book, id, question, TIP_QUERY)
}

/// Only an actual graded response in this workspace authorizes covering a tip.
/// The v3 wire gives a score and question UUID, not the material it was graded
/// against. Matching local prompts/revision numbers do not prove equivalence.
#[cfg(feature = "workspace")]
pub fn track_graded_question(
    db: &Connection,
    book: &str,
    id: &str,
    question: &str,
    grade: QuestionGrade,
) -> Result<()> {
    let sql = match grade {
        QuestionGrade::Studio => {
            "SELECT q.id,q.clock FROM progress_tips q JOIN attempts s USING(book,id)
             WHERE q.book=? AND q.question=? AND EXISTS (
                 SELECT 1 FROM responses r WHERE r.id=q.id AND r.activity=q.question
                    AND r.correct=(s.earned=s.possible))
             ORDER BY q.clock DESC,q.id LIMIT ?"
        }
        QuestionGrade::Quiz => {
            "SELECT q.id,q.clock FROM progress_tips q JOIN attempts s USING(book,id)
             WHERE q.book=? AND q.question=? AND EXISTS (
                 SELECT 1 FROM answers r WHERE r.id=q.id AND r.book=q.book AND r.quiz=q.question
                    AND r.correct=(s.earned=s.possible))
             ORDER BY q.clock DESC,q.id LIMIT ?"
        }
    };
    record_question(db, book, id, question, sql)
}

#[cfg(feature = "workspace")]
pub enum QuestionGrade {
    Studio,
    Quiz,
}

fn record_question(
    db: &Connection,
    book: &str,
    id: &str,
    question: &str,
    query: &str,
) -> Result<()> {
    // In a long, linear history almost every row has a child. Index the actual
    // tips rather than scanning the history until 32 misses (often only one).
    let mut stmt = db.prepare_cached(query)?;
    let parents = stmt
        .query_map(params![book, question, MAX_PARENTS], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    // Never let a corrupt derived clock, scope or covered event become a
    // canonical parent. These lookups use the primary key and children index,
    // and are bounded by MAX_PARENTS. An empty frontier is only valid on a new
    // question. Full integrity checking separately detects partially missing tips.
    if parents.is_empty() {
        // An empty *eligible* set may be valid: observed score-only tips can
        // exist without portable grading evidence in this workspace.
        if !db
            .prepare_cached("SELECT 1 FROM progress_tips WHERE book=? AND question=? LIMIT 1")?
            .exists(params![book, question])?
            && db
                .prepare_cached(
                    "SELECT 1 FROM progress_questions WHERE book=? AND question=? LIMIT 1",
                )?
                .exists(params![book, question])?
        {
            return Err(TIP_ERROR.into());
        }
    } else {
        let mut validate = db.prepare_cached(TIP_VALIDATE)?;
        for (parent, clock) in &parents {
            if !validate.exists(params![book, parent, question, clock])? {
                return Err(TIP_ERROR.into());
            }
        }
    }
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

#[cfg(test)]
mod tests {
    use super::*;

    fn legacy_insert(db: &Connection, id: &str, clock: i64, parents: &[&str]) -> Result<()> {
        // Existing releases use the same canonical INSERTs, with no mention of tips.
        db.execute("INSERT INTO attempts VALUES('book',?,0,1)", [id])?;
        db.execute(
            "INSERT INTO progress_questions(book,id,question,clock) VALUES('book',?,'question',?)",
            params![id, clock],
        )?;
        for parent in parents {
            db.execute(
                "INSERT INTO progress_edges(book,id,parent) VALUES('book',?,?)",
                params![id, parent],
            )?;
        }
        Ok(())
    }

    fn tips(db: &Connection) -> Result<Vec<(String, i64)>> {
        let mut stmt = db.prepare(TIP_QUERY)?;
        Ok(stmt
            .query_map(params!["book", "question", MAX_PARENTS], |row| {
                Ok((row.get(0)?, row.get(1)?))
            })?
            .collect::<rusqlite::Result<_>>()?)
    }

    fn exact(db: &Connection) -> Result<()> {
        let mismatch: bool = db.query_row(
            "WITH source AS (
                SELECT q.book,q.id,q.question,q.clock FROM progress_questions q
                WHERE NOT EXISTS(SELECT 1 FROM progress_edges e WHERE e.book=q.book AND e.parent=q.id)
            )
            SELECT EXISTS(SELECT * FROM source EXCEPT SELECT * FROM progress_tips)
                OR EXISTS(SELECT * FROM progress_tips EXCEPT SELECT * FROM source)",
            [],
            |row| row.get(0),
        )?;
        assert!(!mismatch, "projection differs from the canonical graph");
        Ok(())
    }

    #[test]
    fn legacy_v2_backfill_old_writers_and_missing_projection() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("legacy");
        let mut old = crate::connect(&path)?;
        old.execute_batch(crate::ATTEMPTS)?;
        old.pragma_update(None, "user_version", 2)?;
        legacy_insert(&old, "root", 1, &[])?;
        legacy_insert(&old, "parent", 2, &["root"])?;
        legacy_insert(&old, "long-tip", 3, &["parent"])?;
        legacy_insert(&old, "short-tip", 2, &["root"])?;
        let mut db = crate::progress(&path)?;
        exact(&db)?;
        assert_eq!(
            tips(&db)?,
            [("long-tip".into(), 3), ("short-tip".into(), 2)]
        );

        // An existing writer with the older SQL bridges the longer branch.
        let tx = old.transaction()?;
        legacy_insert(&tx, "legacy-continued", 4, &["long-tip"])?;
        tx.commit()?;
        exact(&db)?;
        let tx = db.transaction()?;
        tx.execute("INSERT INTO attempts VALUES('book','merge',1,1)", [])?;
        track_question(&tx, "book", "merge", "question")?;
        tx.commit()?;
        let mut stmt =
            db.prepare("SELECT parent FROM progress_edges WHERE id='merge' ORDER BY parent")?;
        let parents = stmt
            .query_map([], |row| row.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        assert_eq!(parents, ["legacy-continued", "short-tip"]);
        assert_eq!(tips(&db)?, [("merge".into(), 5)]);
        drop(stmt);
        // Simulates a restored legacy snapshot with the projection absent,
        // then a reopen after one index-table loss.
        db.execute_batch("DROP TABLE progress_tips;")?;
        drop(db);
        let db = crate::progress(&path)?;
        exact(&db)?;
        assert_eq!(tips(&db)?, [("merge".into(), 5)]);
        assert_eq!(
            db.query_row("PRAGMA user_version", [], |r| r.get::<_, u32>(0))?,
            2
        );
        Ok(())
    }

    #[test]
    fn top_32_keeps_other_forks_and_rollback_does_not_move_tip() -> Result<()> {
        let mut db = crate::progress(":memory:")?;
        let tx = db.transaction()?;
        for i in (0..33).rev() {
            legacy_insert(&tx, &format!("fork-{i:02}"), 1, &[])?;
        }
        tx.commit()?;
        assert_eq!(tips(&db)?.len(), MAX_PARENTS);
        assert_eq!(tips(&db)?[31], ("fork-31".into(), 1));
        let tx = db.transaction()?;
        tx.execute("INSERT INTO attempts VALUES('book','final',1,1)", [])?;
        track_question(&tx, "book", "final", "question")?;
        assert_eq!(tips(&tx)?, [("final".into(), 2), ("fork-32".into(), 1)]);
        exact(&tx)?;
        tx.rollback()?;
        exact(&db)?;
        assert_eq!(tips(&db)?[0], ("fork-00".into(), 1));
        assert_eq!(tips(&db)?[31], ("fork-31".into(), 1));

        // Removing one of two child edges must not revive their parent.
        legacy_insert(&db, "a", 2, &["fork-00"])?;
        legacy_insert(&db, "b", 2, &["fork-00"])?;
        db.execute("DELETE FROM progress_edges WHERE id='a'", [])?;
        exact(&db)?;
        db.execute("DELETE FROM progress_edges WHERE id='b'", [])?;
        exact(&db)?;
        db.execute("DELETE FROM progress_questions WHERE id='b'", [])?;
        exact(&db)?;
        Ok(())
    }

    #[test]
    fn frontier_lookup_vm_work_does_not_grow_with_linear_history() -> Result<()> {
        use rusqlite::{StatementStatus, types::Value};
        let mut db = crate::progress(":memory:")?;
        db.execute_batch("CREATE TABLE skills_log(created INTEGER); CREATE INDEX skills_time ON skills_log(created);")?;
        const OLD: &str = "SELECT q.id,q.clock FROM progress_questions q
            WHERE q.book=? AND q.question=?
              AND NOT EXISTS(SELECT 1 FROM progress_edges e WHERE e.book=q.book AND e.parent=q.id)
            ORDER BY q.clock DESC,q.id LIMIT ?";
        let mut counts = Vec::new();
        for (from, to) in [(0, 1_000), (1_000, 10_000)] {
            let tx = db.transaction()?;
            for i in from..to {
                let id = format!("event-{i:05}");
                let prior = format!("event-{:05}", i - 1);
                let parent = prior.as_str();
                legacy_insert(
                    &tx,
                    &id,
                    i + 1,
                    if i == 0 {
                        &[]
                    } else {
                        std::slice::from_ref(&parent)
                    },
                )?;
                tx.execute("INSERT INTO skills_log VALUES(?)", [i])?;
            }
            tx.commit()?;
            let mut old = db.prepare(OLD)?;
            let mut new = db.prepare(TIP_QUERY)?;
            let mut clock = db.prepare("SELECT max(created)+1 FROM skills_log")?;
            let read = |stmt: &mut rusqlite::Statement<'_>| {
                stmt.query_map(params!["book", "question", MAX_PARENTS], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()
            };
            let found = read(&mut new)?;
            assert_eq!(read(&mut old)?, found);
            let mut verify = db.prepare(TIP_VALIDATE)?;
            for (id, count) in &found {
                assert!(verify.exists(params!["book", id, "question", count])?);
            }
            assert_eq!(clock.query_row([], |r| r.get::<_, i64>(0))?, to);
            let steps = [
                old.get_status(StatementStatus::VmStep),
                new.get_status(StatementStatus::VmStep)
                    + verify.get_status(StatementStatus::VmStep),
                clock.get_status(StatementStatus::VmStep),
            ];
            for (sql, name, args) in [
                (
                    OLD,
                    "old",
                    vec![
                        Value::from("book".to_owned()),
                        Value::from("question".to_owned()),
                        Value::from(MAX_PARENTS as i64),
                    ],
                ),
                (
                    TIP_QUERY,
                    "new",
                    vec![
                        Value::from("book".to_owned()),
                        Value::from("question".to_owned()),
                        Value::from(MAX_PARENTS as i64),
                    ],
                ),
                (
                    TIP_VALIDATE,
                    "validate",
                    vec![
                        Value::from("book".to_owned()),
                        Value::from(found[0].0.clone()),
                        Value::from("question".to_owned()),
                        Value::from(found[0].1),
                    ],
                ),
            ] {
                let mut plan = db.prepare(&format!("EXPLAIN QUERY PLAN {sql}"))?;
                let details = plan
                    .query_map(rusqlite::params_from_iter(args), |r| r.get::<_, String>(3))?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                eprintln!("{to} {name}: {}", details.join("; "));
            }
            eprintln!(
                "SQLite {} {to} old_tip/new_tip_plus_guard/clock_max: {steps:?}",
                rusqlite::version()
            );
            counts.push(steps);
        }
        assert!(counts[1][0] > counts[0][0] * 5);
        assert_eq!(counts[1][1], counts[0][1]);
        assert_eq!(counts[1][2], counts[0][2]);
        Ok(())
    }

    #[cfg(feature = "workspace")]
    #[test]
    fn invalid_cached_parents_cannot_poison_a_canonical_attempt() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("workspace");
        let mut db = crate::open(&path)?;
        legacy_insert(&db, "a", 1, &[])?;
        legacy_insert(&db, "b", 2, &["a"])?;
        for damage in [
            "UPDATE progress_tips SET clock=99",
            "UPDATE progress_tips SET question='outside-scope'",
            "UPDATE progress_tips SET id='ghost'",
            "INSERT INTO progress_tips VALUES('book','a','question',1)",
            "DELETE FROM progress_tips",
        ] {
            db.execute_batch(damage)?;
            assert!(crate::check_workspace(&path, true).is_err(), "{damage}");
            let tx = db.transaction()?;
            tx.execute("INSERT INTO attempts VALUES('book','failed',0,1)", [])?;
            let rejected = track_question(&tx, "book", "failed", "question");
            assert_eq!(rejected.unwrap_err().to_string(), TIP_ERROR, "{damage}");
            drop(tx);
            assert!(
                !db.prepare("SELECT 1 FROM attempts WHERE id='failed'")?
                    .exists([])?
            );
            assert!(
                !db.prepare("SELECT 1 FROM progress_questions WHERE id='failed'")?
                    .exists([])?
            );
            assert!(
                !db.prepare("SELECT 1 FROM progress_edges WHERE id='failed'")?
                    .exists([])?
            );
            crate::reindex(&mut db)?;
            crate::check_workspace(&path, true)?;
        }
        // A partial omission isn't inferable from a bounded indexed lookup.
        // Full check notices it, and explicit reindex recovers both branches.
        legacy_insert(&db, "fork", 1, &[])?;
        db.execute("DELETE FROM progress_tips WHERE id='fork'", [])?;
        assert!(crate::check_workspace(&path, true).is_err());
        crate::reindex(&mut db)?;
        crate::check_workspace(&path, true)?;
        assert_eq!(tips(&db)?, [("b".into(), 2), ("fork".into(), 1)]);
        Ok(())
    }

    #[cfg(feature = "workspace")]
    #[test]
    fn explicit_reindex_repairs_corruption_and_replica_ignores_peer_tips() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let source = dir.path().join("source");
        let mut peer = crate::open(&source)?;
        legacy_insert(&peer, "a", 1, &[])?;
        legacy_insert(&peer, "b", 2, &["a"])?;
        peer.execute("UPDATE progress_tips SET clock=77", [])?;
        crate::reindex(&mut peer)?;
        exact(&peer)?;
        assert_eq!(tips(&peer)?, [("b".into(), 2)]);
        // Portable sanitization drops the derived table and dependent triggers,
        // not history. Old inserts still work on this isolated snapshot copy.
        strip_question_tips_from_snapshot(&peer)?;
        assert!(!tips_ready(&peer)?);
        legacy_insert(&peer, "c", 3, &["b"])?;
        drop(peer);
        let mut local = crate::open(dir.path().join("local"))?;
        assert_eq!(
            crate::replica::merge(&mut local, &source)?["state"],
            "merged"
        );
        assert_eq!(tips(&local)?, [("c".into(), 3)]);
        assert_eq!(crate::replica::merge(&mut local, &source)?["changes"], 0);
        exact(&local)?;
        Ok(())
    }
}
