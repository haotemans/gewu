//! Learning plan and scoring. Use the caller's atomic command transaction.
use gewu_document::Content;
use gewu_storage::{Result, document};
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use uuid::Uuid;
pub fn plan(db: &Connection, book: Option<Uuid>) -> Result<Value> {
    // Preserve the evidence for each recommendation. Historical answers
    // remain immutable when a user revises their underlying note.
    let mut stmt=db.prepare("
                    WITH quiz AS (
                        SELECT h.id,h.book,
                          json_extract(v.data,'$.content.source') source,
                          json_extract(v.data,'$.content.source_rev') source_rev
                        FROM heads h JOIN versions v ON v.id=h.id AND v.rev=h.rev
                        JOIN heads b ON b.id=h.book
                        WHERE h.archived=0 AND b.archived=0 AND (?1 IS NULL OR h.book=?1)
                        AND json_extract(v.data,'$.content.kind')='quiz'
                    )
                    SELECT q.id,q.book,q.source,q.source_rev,a.correct,
                       CASE WHEN n.archived OR n.book!=q.book OR n.rev!=q.source_rev THEN 'check_source'
                         WHEN a.correct=0 THEN 'review' WHEN a.correct IS NULL THEN 'practice'
                         ELSE 'advance' END AS step
                    FROM quiz q JOIN heads n ON n.id=q.source
                    LEFT JOIN answers a ON a.rowid=(SELECT max(rowid) FROM answers WHERE quiz=q.id)
                    ORDER BY CASE step WHEN 'check_source' THEN 0 WHEN 'review' THEN 1
                       WHEN 'practice' THEN 2 ELSE 3 END,q.id LIMIT 100")?;
    let rows = stmt.query_map([book.map(|b| b.to_string())], |r| {
        Ok(json!({
            "quiz":r.get::<_,String>(0)?,"book":r.get::<_,String>(1)?,
            "source":r.get::<_,String>(2)?,"source_rev":r.get::<_,i64>(3)?,
            "last_correct":r.get::<_,Option<bool>>(4)?,"step":r.get::<_,String>(5)?
        }))
    })?;
    Ok(json!(rows.collect::<rusqlite::Result<Vec<_>>>()?))
}
pub fn progress(db: &Connection, book: Option<Uuid>) -> Result<Value> {
    let scope = book.map(|id| id.to_string());
    let (count, earned, possible) = db.query_row(
        "SELECT count(*),coalesce(sum(earned),0),coalesce(sum(possible),0)
         FROM attempts WHERE ?1 IS NULL OR book=?1",
        [&scope],
        |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, i64>(2)?,
            ))
        },
    )?;
    // Keep the old quiz IDs and ordering. Current Studio grades belong to an
    // activity, not its topic. skills_log supplies a monotonic local order even
    // for submissions made in the same second; rowid is a local fallback.
    let mut stmt = db.prepare(
        "WITH recent_responses AS (
            SELECT r.activity,r.correct,r.rowid AS response_row,
                coalesce(log.created,r.created*1000) AS submitted_at,
                row_number() OVER (
                    PARTITION BY r.activity
                    ORDER BY coalesce(log.created,r.created*1000) DESC,r.rowid DESC
                ) AS position
            FROM responses r JOIN activities a ON a.id=r.activity
            LEFT JOIN skills_log log ON log.id=r.id
            WHERE ?1 IS NULL OR a.book=?1
        )
        SELECT quiz AS item,0 AS format_order,max(rowid) AS recent_at,max(rowid) AS tie
        FROM answers WHERE ?1 IS NULL OR book=?1
        GROUP BY quiz HAVING max(CASE WHEN correct=1 THEN rowid ELSE 0 END)<max(rowid)
        UNION ALL
        SELECT activity,1,submitted_at,response_row FROM recent_responses
        WHERE position=1 AND correct=0
        ORDER BY format_order,recent_at DESC,tie DESC",
    )?;
    let mut review = stmt
        .query_map([&scope], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    // Preserve legacy local order. Only v3 metadata can resolve a synced
    // question; a v1/v2 score alone never implies which exercise was answered.
    let mut statuses = gewu_storage::review_status(db, scope.as_deref())?
        .into_iter()
        .collect::<std::collections::BTreeMap<_, _>>();
    review.retain(|question| statuses.remove(question).unwrap_or(true));
    review.extend(
        statuses
            .into_iter()
            .filter_map(|(id, wrong)| wrong.then_some(id)),
    );
    Ok(json!({"attempts":count,"earned":earned,"possible":possible,"review":review}))
}
pub fn answer(
    db: &Connection,
    key: Uuid,
    d: gewu_document::Document,
    choice: usize,
) -> Result<Value> {
    let quiz = d.id;
    let Content::Quiz {
        choices,
        answer,
        explanation,
        source,
        source_rev,
        ..
    } = d.content
    else {
        return Err("quiz required".into());
    };
    if d.archived || choice >= choices.len() {
        return Err("invalid submission".into());
    }
    let correct = answer == choice;
    db.execute(
        "INSERT INTO answers VALUES(?,?,?,?,?)",
        params![
            key.to_string(),
            quiz.to_string(),
            choice,
            correct,
            d.book.to_string()
        ],
    )?;
    db.execute(
        "INSERT INTO attempts(book,id,earned,possible) VALUES(?,?,?,1)",
        params![d.book.to_string(), key.to_string(), correct],
    )?;
    gewu_storage::track_graded_question(
        db,
        &d.book.to_string(),
        &key.to_string(),
        &quiz.to_string(),
        gewu_storage::QuestionGrade::Quiz,
    )?;
    let latest = document(db, source, None)?;
    let stale = latest.archived || latest.book != d.book || latest.rev != source_rev;
    if !stale {
        adaptive::track(db, key, &d.book.to_string(), &source.to_string(), correct)?;
    }
    Ok(
        json!({"quiz":quiz,"correct":correct,"answer":answer,"explanation":explanation,"source":source,"source_rev":source_rev,"next":if stale{"check_source"}else if correct{"advance"}else{"review"}}),
    )
}
pub mod adaptive;
mod continuation;
pub use continuation::review_continuation;
