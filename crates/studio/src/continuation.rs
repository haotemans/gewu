//! Resolve v3 wrong-question IDs on this device only. Never fetch an exercise,
//! expose its answer, or manufacture local mastery from a remote score.
use super::*;

const PAGE: usize = 100;

/// One SQLite statement keeps the causal frontier and local source checks in
/// the same snapshot. Only tips that still record a mistake require review;
/// a concurrent success on a different branch does not hide them.
pub fn review_continuation(db: &Connection, book: Uuid, after: Option<Uuid>) -> Result<Value> {
    let mut stmt = db.prepare(
        "WITH unresolved AS (
            SELECT q.question, count(*) AS failed_tips,
                sum(EXISTS(SELECT 1 FROM responses r
                    WHERE r.id=q.id AND r.activity=q.question AND NOT r.correct)) AS studio_grades,
                sum(EXISTS(SELECT 1 FROM answers r
                    WHERE r.id=q.id AND r.book=q.book AND r.quiz=q.question AND NOT r.correct)) AS quiz_grades
            FROM progress_questions q JOIN attempts s USING(book,id)
            WHERE q.book=?1 AND q.question>?2 AND s.earned<s.possible
              AND NOT EXISTS (
                SELECT 1 FROM progress_edges e WHERE e.book=q.book AND e.parent=q.id
              )
            GROUP BY q.question ORDER BY q.question LIMIT ?3
        )
        SELECT u.question,u.failed_tips,
            CASE
              WHEN b.id IS NULL OR (a.id IS NULL AND d.id IS NULL) THEN 'need_material'
              WHEN b.archived OR (a.id IS NOT NULL AND d.id IS NOT NULL) THEN 'check_source'
              WHEN a.id IS NOT NULL THEN
                CASE WHEN src.id IS NULL THEN 'check_source'
                     WHEN u.studio_grades<u.failed_tips THEN 'verify_material'
                     WHEN a.requires IS NOT NULL AND coalesce(p.streak,0)<2 THEN 'locked'
                     ELSE 'retry_activity' END
              WHEN json_extract(v.data,'$.content.kind') IS NOT 'quiz' THEN 'need_material'
              WHEN d.archived OR ref.id IS NULL THEN 'check_source'
              WHEN u.quiz_grades<u.failed_tips THEN 'verify_material'
              ELSE 'retry_quiz'
            END
        FROM unresolved u
        LEFT JOIN heads b ON b.id=?1 AND b.book=?1
        LEFT JOIN activities a ON a.book=?1 AND a.id=u.question
        LEFT JOIN heads src ON src.id=a.source AND src.book=?1 AND src.rev=a.rev AND NOT src.archived
        LEFT JOIN skills p ON p.book=?1 AND p.topic=a.requires
        LEFT JOIN heads d ON d.book=?1 AND d.id=u.question
        LEFT JOIN versions v ON v.id=d.id AND v.rev=d.rev
        LEFT JOIN heads ref ON ref.id=json_extract(v.data,'$.content.source') AND ref.book=?1
            AND ref.rev=json_extract(v.data,'$.content.source_rev') AND NOT ref.archived
        ORDER BY u.question",
    )?;
    let mut rows = stmt.query(params![
        book.to_string(),
        after.map(|id| id.to_string()).unwrap_or_default(),
        PAGE + 1
    ])?;
    let mut items = Vec::<Value>::new();
    let mut cursor = None;
    while let Some(row) = rows.next()? {
        if items.len() == PAGE {
            cursor = Some(items[PAGE - 1]["question"].clone());
            break;
        }
        let question: Uuid = row.get::<_, String>(0)?.parse()?;
        items.push(json!({
            "question": question,
            "failed_tips": row.get::<_, i64>(1)?,
            "step": row.get::<_, String>(2)?,
        }));
    }
    Ok(json!({"book":book,"items":items,"after":cursor}))
}
