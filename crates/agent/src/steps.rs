//! Local, lease-fenced review journal. No network work inside a transaction.
use super::*;
use rusqlite::{OptionalExtension, TransactionBehavior};

pub struct Journal<'a> {
    pub db: &'a Connection,
    pub id: Uuid,
    pub lease: &'a str,
    pub max_calls: u32,
}

pub enum Step {
    Reused(String),
    Reserved(u32),
}

impl Journal<'_> {
    /// A read-only check for in-flight requests. Never prolong a stale claim;
    /// reserve and complete still fence writes in their own transactions.
    pub fn ensure_active(&self) -> Result<()> {
        if !self
            .db
            .prepare_cached(
                "SELECT 1 FROM jobs j JOIN job_deadlines d ON d.job=j.id AND d.lease=j.lease
             WHERE j.id=? AND j.lease=? AND j.state='running' AND d.expires>unixepoch()",
            )?
            .exists(params![self.id.to_string(), self.lease])?
        {
            return Err("review paused, cancelled or claim expired".into());
        }
        Ok(())
    }

    /// Commit a slot before the host invokes a provider. This counts even
    /// dispatches of unknown outcome; a lost response is not a free retry.
    pub fn reserve(&self, name: &str, hash: &str) -> Result<Step> {
        let tx = Transaction::new_unchecked(self.db, TransactionBehavior::Immediate)?;
        renew(&tx, self.id, self.lease)?;
        let job = self.id.to_string();
        let previous = tx
            .query_row(
                "SELECT input_hash,state,output FROM agent_steps WHERE job=? AND step=?
             ORDER BY attempt DESC LIMIT 1",
                params![job, name],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, Option<String>>(2)?,
                    ))
                },
            )
            .optional()?;
        if let Some((old, state, output)) = previous {
            if old != hash {
                return Err("review inputs changed; approve a new job".into());
            }
            match state.as_str() {
                "done" => {
                    tx.commit()?;
                    return Ok(Step::Reused(output.ok_or("missing checkpoint")?));
                }
                "uncertain" => (), // A new claim requires explicit retry; cancelled jobs cannot claim.
                _ => return Err("step already dispatched".into()),
            }
        }
        let attempt: u32 = tx.query_row(
            "SELECT COALESCE(MAX(attempt),0)+1 FROM agent_steps WHERE job=?",
            [&job],
            |r| r.get(0),
        )?;
        if attempt > self.max_calls {
            return Err("review dispatch budget exhausted".into());
        }
        tx.execute(
            "INSERT INTO agent_steps(job,attempt,step,input_hash,state) VALUES(?,?,?,?,'running')",
            params![job, attempt, name, hash],
        )?;
        tx.commit()?;
        Ok(Step::Reserved(attempt))
    }

    pub fn complete(&self, attempt: u32, output: &str) -> Result<()> {
        if output.trim().is_empty() || output.len() > 1024 * 1024 {
            return Err("invalid review step output".into());
        }
        let tx = Transaction::new_unchecked(self.db, TransactionBehavior::Immediate)?;
        renew(&tx, self.id, self.lease)?;
        if tx.execute(
            "UPDATE agent_steps SET state='done', output=?,ended=unixepoch()
             WHERE job=? AND attempt=? AND state='running'",
            params![output, self.id.to_string(), attempt],
        )? != 1
        {
            return Err("stale review step".into());
        }
        tx.commit()?;
        Ok(())
    }
}

/// A public trace intentionally excludes prompts, response bodies and credentials.
pub fn trace(db: &Connection, id: Uuid) -> Result<Value> {
    let mut stmt = db.prepare(
        "SELECT s.attempt,s.step,s.started,s.ended,
         CASE WHEN s.state='running' AND j.state!='running' THEN 'interrupted' ELSE s.state END
         FROM agent_steps s JOIN jobs j ON j.id=s.job WHERE s.job=? ORDER BY s.attempt",
    )?;
    let rows = stmt.query_map([id.to_string()], |r| {
        Ok(
            json!({"attempt":r.get::<_,u32>(0)?, "step":r.get::<_,String>(1)?,
            "started":r.get::<_,i64>(2)?, "ended":r.get::<_,Option<i64>>(3)?,
            "state":r.get::<_,String>(4)?}),
        )
    })?;
    Ok(Value::Array(rows.collect::<rusqlite::Result<_>>()?))
}
