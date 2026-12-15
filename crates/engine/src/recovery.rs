//! Local, version-pinned editor recovery. Checkpoints are not published notes.
use super::*;
use rusqlite::OpenFlags;

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
pub enum Checkpoint {
    List,
    Put {
        slot: Uuid,
        doc: Uuid,
        rev: i64,
        generation: i64,
        text: String,
    },
    Discard {
        slot: Uuid,
        generation: i64,
    },
    Publish {
        slot: Uuid,
        generation: i64,
        copy: bool,
        book: Option<Uuid>,
    },
}

fn remove(db: &Connection, slot: Uuid, generation: i64) -> Result<()> {
    if db.execute(
        "DELETE FROM editor_drafts WHERE slot=? AND generation=?",
        params![slot.to_string(), generation],
    )? != 1
    {
        return Err("draft changed or already consumed".into());
    }
    Ok(())
}

impl Engine {
    pub fn checkpoint(&mut self, action: Checkpoint) -> Result<Value> {
        match action {
            Checkpoint::List => {
                let mut stmt = self.db.prepare(
                    "SELECT d.slot,d.generation,d.doc,d.rev,d.updated,
                    json_extract(v.data,'$.title'),json_extract(v.data,'$.book')
                    FROM editor_drafts d JOIN versions v ON v.id=d.doc AND v.rev=d.rev
                    ORDER BY d.updated DESC,d.slot",
                )?;
                let rows = stmt.query_map([], |r| {
                    Ok(json!({"slot":r.get::<_,String>(0)?,
                    "generation":r.get::<_,i64>(1)?,"doc":r.get::<_,String>(2)?,
                    "rev":r.get::<_,i64>(3)?,"updated":r.get::<_,i64>(4)?,
                    "title":r.get::<_,String>(5)?,"book":r.get::<_,String>(6)?}))
                })?;
                Ok(Value::Array(rows.collect::<rusqlite::Result<_>>()?))
            }
            Checkpoint::Put {
                slot,
                doc,
                rev,
                generation,
                text,
            } => {
                if generation <= 0
                    || !matches!(
                        document(&self.db, doc, Some(rev))?.content,
                        Content::Note { .. }
                    )
                {
                    return Err("expected note revision".into());
                }
                // After a lost reply, acknowledge the exact same live checkpoint
                // without changing its order. Equal generations cannot replace text.
                let changed = self.db.execute(
                    "INSERT INTO editor_drafts(slot,doc,rev,generation,body,updated)
                  VALUES(?,?,?,?,?,unixepoch()) ON CONFLICT(slot) DO UPDATE SET
                  generation=excluded.generation,body=excluded.body,
                  updated=CASE WHEN generation<excluded.generation THEN excluded.updated ELSE updated END
                  WHERE doc=excluded.doc AND rev=excluded.rev
                    AND (generation<excluded.generation
                      OR (generation=excluded.generation AND body=excluded.body))",
                    params![slot.to_string(), doc.to_string(), rev, generation, text],
                )?;
                if changed != 1 {
                    return Err("obsolete draft".into());
                }
                Ok(json!({"generation":generation}))
            }
            Checkpoint::Discard { slot, generation } => {
                remove(&self.db, slot, generation)?;
                Ok(json!({"discarded":true}))
            }
            Checkpoint::Publish {
                slot,
                generation,
                copy,
                book,
            } => {
                let (doc, rev, text): (String, i64, String) = self.db.query_row(
                    "SELECT doc,rev,body FROM editor_drafts WHERE slot=? AND generation=?",
                    params![slot.to_string(), generation],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )?;
                let id = doc.parse()?;
                let change = if copy {
                    let base = document(&self.db, id, Some(rev))?;
                    let title = format!(
                        "{}（恢复副本）",
                        base.title.chars().take(120).collect::<String>()
                    );
                    Change::Create {
                        id: Uuid::new_v4(),
                        book: book.unwrap_or(base.book),
                        title,
                        content: Content::Note { text },
                    }
                } else {
                    Change::Edit { id, rev, text }
                };
                // A conflicting edit or any validation failure rolls back the deletion.
                self.execute(
                    Request {
                        request: Uuid::new_v4(),
                        command: Command::Apply { change },
                    },
                    |tx| remove(tx, slot, generation),
                )
            }
        }
    }

    /// Read only, even for a malformed database. Never initialize or repair it here.
    pub fn check_workspace(path: &Path, full: bool) -> Result<Value> {
        let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        db.busy_timeout(std::time::Duration::from_secs(5))?;
        let tx = db.unchecked_transaction()?;
        let check = if full {
            "PRAGMA integrity_check"
        } else {
            "PRAGMA quick_check"
        };
        let result: String = tx.query_row(check, [], |r| r.get(0))?;
        if result != "ok" {
            return Err(format!("SQLite integrity check failed: {result}").into());
        }
        gewu_storage::validate_version(&tx)?;
        let missing: bool = tx.query_row(
            "SELECT count(*) != 5 FROM sqlite_schema WHERE type='table' AND name IN ('heads','versions','jobs','events','blobs')",
            [],
            |r| r.get(0),
        )?;
        if missing {
            return Err("not a workspace database".into());
        }
        if tx.prepare("PRAGMA foreign_key_check")?.exists([])? {
            return Err("broken foreign key".into());
        }
        if full {
            if tx.prepare("SELECT 1 FROM heads h JOIN versions v ON v.id=h.id AND v.rev=h.rev
                WHERE h.id IS NOT json_extract(v.data,'$.id') OR h.rev IS NOT json_extract(v.data,'$.rev')
                OR h.book IS NOT json_extract(v.data,'$.book') OR h.title IS NOT json_extract(v.data,'$.title')
                OR h.archived IS NOT json_extract(v.data,'$.archived')
                OR (json_extract(v.data,'$.content.kind')='note' AND h.body IS NOT json_extract(v.data,'$.content.text'))
                LIMIT 1")?.exists([])? {return Err("head and document revision disagree".into())}
            let mut stmt = tx.prepare("SELECT digest,bytes FROM blobs")?;
            let mut rows = stmt.query([])?;
            while let Some(row) = rows.next()? {
                if digest(row.get_ref(1)?.as_blob()?) != row.get::<_, String>(0)? {
                    return Err("corrupted original file".into());
                }
            }
            if tx.prepare("SELECT 1 FROM versions v LEFT JOIN blobs b ON b.digest=json_extract(v.data,'$.content.digest')
                WHERE json_extract(v.data,'$.content.kind')='file' AND b.digest IS NULL LIMIT 1")?.exists([])? {
                return Err("missing original file".into())
            }
        }
        Ok(json!({"ok":true,"full":full}))
    }

    /// Quarantine abandoned jobs. Repeating a provider call always requires an explicit reset.
    pub fn recover_jobs(&self) -> Result<usize> {
        if !self
            .db
            .prepare("SELECT 1 FROM job_deadlines WHERE expires<=unixepoch() LIMIT 1")?
            .exists([])?
        {
            return Ok(0);
        }
        Ok(self.db.execute("UPDATE jobs SET state='failed',lease=NULL WHERE state='running' AND EXISTS(
           SELECT 1 FROM job_deadlines d WHERE d.job=jobs.id AND d.lease=jobs.lease AND d.expires<=unixepoch())",[])?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;
    #[test]
    fn checkpoint_survives_reopen_without_publishing_or_losing_conflicts() -> Result<()> {
        let dir = tempdir()?;
        let path = dir.path().join("test.sqlite");
        let mut engine = Engine::open(&path)?;
        let book = Uuid::new_v4();
        let doc = Uuid::new_v4();
        for (id, content) in [
            (book, Content::Book),
            (doc, Content::Note { text: "old".into() }),
        ] {
            engine.run(Request {
                request: Uuid::new_v4(),
                command: Command::Apply {
                    change: Change::Create {
                        id,
                        book,
                        title: id.to_string(),
                        content,
                    },
                },
            })?;
        }
        let slot = Uuid::new_v4();
        let put = |generation| Checkpoint::Put {
            slot,
            doc,
            rev: 1,
            generation,
            text: "private".into(),
        };
        engine.checkpoint(put(2))?;
        assert!(engine.checkpoint(put(1)).is_err());
        assert_eq!(engine.event_cursor()?, 2);
        drop(engine);
        Engine::check_workspace(&path, true)?;
        let mut engine = Engine::open(&path)?;
        assert_eq!(engine.checkpoint(Checkpoint::List)?[0]["generation"], 2);
        assert_eq!(engine.export(doc)?, b"old");
        engine.run(Request {
            request: Uuid::new_v4(),
            command: Command::Apply {
                change: Change::Edit {
                    id: doc,
                    rev: 1,
                    text: "external".into(),
                },
            },
        })?;
        let publish = |copy| Checkpoint::Publish {
            slot,
            generation: 2,
            copy,
            book: None,
        };
        assert!(engine.checkpoint(publish(false)).is_err());
        assert!(
            engine
                .checkpoint(Checkpoint::Discard {
                    slot,
                    generation: 1
                })
                .is_err()
        );
        let result = engine.checkpoint(publish(true))?;
        assert_eq!(
            engine.export(serde_json::from_value(result["id"].clone())?)?,
            b"private"
        );
        assert_eq!(engine.export(doc)?, b"external");
        assert_eq!(engine.checkpoint(Checkpoint::List)?, json!([]));
        assert!(engine.checkpoint(publish(true)).is_err());
        Ok(())
    }

    #[test]
    fn integrity_check_does_not_create_or_repair_files() -> Result<()> {
        let dir = tempdir()?;
        let path = dir.path().join("test.sqlite");
        assert!(Engine::check_workspace(&path, true).is_err());
        assert!(!path.exists());
        let engine = Engine::open(&path)?;
        engine
            .db
            .execute("INSERT INTO blobs VALUES('bad',X'FF')", [])?;
        assert!(Engine::check_workspace(&path, true).is_err());
        assert_eq!(
            engine
                .db
                .query_row("SELECT count(*) FROM blobs", [], |r| r.get::<_, i64>(0))?,
            1
        );
        Ok(())
    }

    #[cfg(feature = "ai")]
    #[test]
    fn expired_worker_cannot_commit_or_charge_again_automatically() -> Result<()> {
        let dir = tempdir()?;
        let mut e = Engine::open(dir.path().join("jobs.sqlite"))?;
        let id = Uuid::new_v4();
        gewu_agent::enqueue(&e.db, id, "{}")?;
        let claim = gewu_agent::claim(&e.db, Some(id))?;
        assert!(e.reset_job(id).is_err());
        assert_eq!(e.recover_jobs()?, 0);
        gewu_agent::renew(&e.db, id, &claim.lease)?;
        e.db.execute("UPDATE job_deadlines SET expires=unixepoch()-1", [])?;
        assert!(gewu_agent::renew(&e.db, id, &claim.lease).is_err());
        assert!(gewu_agent::finish(&e.db.transaction()?, id, &claim.lease).is_err());
        assert_eq!(e.recover_jobs()?, 1);
        assert_eq!(e.recover_jobs()?, 0);
        assert!(gewu_agent::claim(&e.db, None).is_err());
        e.reset_job(id)?;
        let next = gewu_agent::claim(&e.db, None)?;
        assert_ne!(claim.lease, next.lease);
        assert!(gewu_agent::finish(&e.db.transaction()?, id, &claim.lease).is_err());
        Ok(())
    }
}
