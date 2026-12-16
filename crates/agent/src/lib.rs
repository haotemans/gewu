//! Persistent job lifecycle. Provider calls must run outside the write transaction.
use gewu_storage::Result;
use rusqlite::{Connection, Transaction, params};
use serde_json::{Value, json};
use uuid::Uuid;
pub mod graph;
pub mod steps;

pub fn enqueue(db: &Connection, id: Uuid, body: &str) -> Result<()> {
    let changed = db.execute(
        "INSERT INTO jobs(id,body,state)
        SELECT ?1,?2,'queued' WHERE NOT EXISTS(SELECT 1 FROM events WHERE request=?1)
        ON CONFLICT(id) DO NOTHING",
        params![id.to_string(), body],
    )?;
    if changed == 0 {
        return Err("job ID already reserved".into());
    }
    Ok(())
}

pub fn list(db: &Connection) -> Result<Value> {
    let mut stmt = db.prepare(
        "SELECT id,state,created,json_extract(body,'$.task.role')
        FROM jobs ORDER BY rowid DESC LIMIT 100",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok(
            json!({"id":r.get::<_,String>(0)?,"state":r.get::<_,String>(1)?,
        "created":r.get::<_,i64>(2)?,"role":r.get::<_,String>(3)?}),
        )
    })?;
    Ok(Value::Array(rows.collect::<rusqlite::Result<_>>()?))
}

pub fn reset(db: &Connection, id: Uuid) -> Result<()> {
    // Old snapshots only quarantined jobs as failed. Without the local journal
    // we cannot prove that a review is safe to replay or count prior attempts.
    if db.execute(
        "UPDATE jobs SET state='queued',lease=NULL WHERE id=? AND json_extract(body,'$.approval') IS NULL
          AND (json_extract(body,'$.task.role') IS NOT 'dialogue'
               OR json_extract(body,'$.task.review') IS NOT 1
               OR EXISTS(SELECT 1 FROM agent_steps WHERE job=jobs.id))
          AND NOT EXISTS(SELECT 1 FROM agent_steps WHERE job=jobs.id AND state='running')
          AND (state='failed' OR
          (state='running' AND NOT EXISTS(SELECT 1 FROM job_deadlines d
           WHERE d.job=jobs.id AND d.lease=jobs.lease AND d.expires>unixepoch())))",
        [id.to_string()],
    )? != 1
    {
        return Err("job not recoverable; a review without local checkpoints needs a new request".into());
    }
    Ok(())
}

/// Host-only acknowledgement: a previous provider attempt may already have
/// incurred cost. A normal reset/resume must not authorize this transition.
pub fn retry_interrupted(db: &Connection, id: Uuid) -> Result<()> {
    let tx = Transaction::new_unchecked(db, rusqlite::TransactionBehavior::Immediate)?;
    let key = id.to_string();
    if tx.execute(
        "UPDATE jobs SET state='queued',lease=NULL WHERE id=? AND state IN ('failed','paused')
         AND json_extract(body,'$.approval') IS NULL
         AND json_extract(body,'$.task.role')='dialogue' AND json_extract(body,'$.task.review')=1",
        [&key],
    )? != 1
        || tx.execute(
            "UPDATE agent_steps SET state='uncertain',ended=unixepoch()
        WHERE job=? AND state='running'",
            [&key],
        )? == 0
    {
        return Err("no interrupted review to authorize".into());
    }
    tx.commit()?;
    Ok(())
}

pub fn pause(db: &Connection, id: Uuid) -> Result<()> {
    if db.execute(
        "UPDATE jobs SET state='paused',lease=NULL WHERE id=? AND json_extract(body,'$.approval') IS NULL AND
        (state='queued' OR (state='running' AND json_extract(body,'$.task.role')='dialogue'
         AND json_extract(body,'$.task.review')=1))",
        [id.to_string()],
    )? != 1
    {
        return Err("only queued jobs and running reviews can pause".into());
    }
    Ok(())
}

pub fn resume(db: &Connection, id: Uuid) -> Result<()> {
    if db.execute(
        "UPDATE jobs SET state='queued' WHERE id=? AND state='paused' AND json_extract(body,'$.approval') IS NULL
        AND NOT EXISTS(SELECT 1 FROM agent_steps WHERE job=jobs.id AND state='running')",
        [id.to_string()],
    )? != 1
    {
        return Err("not paused or interrupted review needs explicit retry approval".into());
    }
    Ok(())
}

pub fn cancel(db: &Connection, id: Uuid) -> Result<()> {
    let tx = Transaction::new_unchecked(db, rusqlite::TransactionBehavior::Immediate)?;
    if tx.execute(
        "UPDATE jobs SET state='cancelled',lease=NULL WHERE id=?
         AND state IN ('queued','running','failed','paused')",
        [id.to_string()],
    )? != 1
    {
        return Err("job not cancellable".into());
    }
    // End local attempts without implying that the provider cancelled or
    // refunded a request. Terminal jobs cannot authorize a replacement.
    tx.execute(
        "UPDATE agent_steps SET output=NULL,
         ended=CASE WHEN state='running' THEN unixepoch() ELSE ended END,
         state=CASE WHEN state='running' THEN 'uncertain' ELSE state END WHERE job=?",
        [id.to_string()],
    )?;
    tx.commit()?;
    Ok(())
}

pub struct Claim {
    pub id: String,
    pub body: String,
    pub lease: String,
}

pub fn claim(db: &Connection, selected: Option<Uuid>) -> Result<Claim> {
    let lease = Uuid::new_v4().to_string();
    let (id, body) = db.query_row(
        "UPDATE jobs SET state='running',lease=?2 WHERE id=(
        SELECT id FROM jobs WHERE state='queued' AND (?1 IS NULL OR id=?1) ORDER BY rowid LIMIT 1)
        RETURNING id,body",
        params![selected.map(|id| id.to_string()), lease],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    Ok(Claim { id, body, lease })
}

pub fn fail(db: &Connection, claim: &Claim) -> Result<()> {
    db.execute(
        "UPDATE jobs SET state='failed',lease=NULL WHERE id=? AND state='running' AND lease=?",
        params![claim.id, claim.lease],
    )?;
    Ok(())
}

/// The transaction must also contain the generated output. A stale claim rolls both back.
pub fn finish(tx: &Transaction<'_>, id: Uuid, lease: &str) -> Result<()> {
    if tx.execute(
        "UPDATE jobs SET state='done',lease=NULL WHERE id=? AND state='running' AND lease=?
        AND EXISTS(SELECT 1 FROM job_deadlines d WHERE d.job=jobs.id AND d.lease=jobs.lease AND d.expires>unixepoch())",
        params![id.to_string(), lease],
    )? != 1
    {
        return Err("job claim expired".into());
    }
    tx.execute(
        "UPDATE agent_steps SET output=NULL WHERE job=?",
        [id.to_string()],
    )?;
    Ok(())
}

/// Refresh before each external call, including every step of a review.
/// An expired worker cannot reclaim its lease by renewing it late.
pub fn renew(db: &Connection, id: Uuid, lease: &str) -> Result<()> {
    if db.execute("UPDATE job_deadlines SET expires=unixepoch()+900 WHERE job=? AND lease=? AND expires>unixepoch()",params![id.to_string(),lease])?!=1{
        return Err("job claim expired or cancelled".into());
    }
    Ok(())
}
