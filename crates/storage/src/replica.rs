//! Merge an authenticated, private snapshot into one device in a single transaction.
//! Only user data travels. Local authorizations, credentials, queued work and paths stay local.
use super::*;
use rusqlite::TransactionBehavior;
use serde_json::{Value, json};
use uuid::Uuid;

pub fn merge(db: &mut Connection, source: &Path) -> Result<Value> {
    db.execute(
        "ATTACH DATABASE ? AS peer",
        [source.to_str().ok_or("invalid replica path")?],
    )?;
    let result = merge_attached(db);
    db.execute_batch("DETACH DATABASE peer")?;
    result
}
fn merge_attached(db: &mut Connection) -> Result<Value> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    // Never reinterpret an existing revision as a different question or source.
    let mut conflicts = tx.prepare(
        "SELECT DISTINCT p.id FROM peer.versions p JOIN main.versions l
        ON p.id=l.id AND p.rev=l.rev WHERE p.data!=l.data ORDER BY p.id",
    )?;
    let ids = conflicts
        .query_map([], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    drop(conflicts);
    if !ids.is_empty() {
        return Ok(json!({"state":"conflict","documents":ids,"applied":false}));
    }
    let progress_tables: i64 = tx.query_row(
        "SELECT count(*) FROM peer.sqlite_schema WHERE type='table'
            AND name IN ('progress_questions','progress_edges')",
        [],
        |r| r.get(0),
    )?;
    if progress_tables == 1 {
        return Err("incomplete question snapshot".into());
    }
    // An event carries its entire parent set, not a bag of independent edges.
    // Unioning unequal sets would erase an unseen branch of the review queue.
    if progress_tables == 2
        && tx.query_row(
            "WITH shared AS (SELECT book,id FROM main.progress_questions
            INTERSECT SELECT book,id FROM peer.progress_questions),
         local AS (SELECT book,id,parent FROM main.progress_edges JOIN shared USING(book,id)),
         remote AS (SELECT book,id,parent FROM peer.progress_edges JOIN shared USING(book,id))
         SELECT EXISTS(SELECT * FROM local EXCEPT SELECT * FROM remote)
             OR EXISTS(SELECT * FROM remote EXCEPT SELECT * FROM local)",
            [],
            |r| r.get::<_, bool>(0),
        )?
    {
        return Ok(
            json!({"state":"conflict","table":"progress_edges","key":"book,id","applied":false}),
        );
    }
    let start = tx.total_changes();
    if let Some(conflict) = preferences(&tx)? {
        return Ok(conflict);
    }
    tx.execute_batch("INSERT OR IGNORE INTO main.blobs SELECT * FROM peer.blobs;
        INSERT OR IGNORE INTO main.versions SELECT * FROM peer.versions;
        INSERT INTO main.heads(id,book,rev,archived,title,body)
        SELECT id,book,rev,archived,title,body FROM peer.heads WHERE true
        ON CONFLICT(id) DO UPDATE SET book=excluded.book, rev=excluded.rev,
          archived=excluded.archived,title=excluded.title,body=excluded.body
          WHERE excluded.rev>heads.rev;
        INSERT OR IGNORE INTO main.events(request,hash,actor,result,created)
          SELECT request,hash,actor,result,created FROM peer.events WHERE hash!='replica' ORDER BY seq;")?;
    // Check for primary-key collisions before publishing any changes, including scores.
    for (table, keys) in [
        ("annotations", "id"),
        ("links", "id"),
        ("activities", "id"),
        ("responses", "id"),
        ("conversations", "id"),
        ("attempts", "book,id"),
        ("progress_questions", "book,id"),
        ("progress_edges", "book,id,parent"),
        ("answers", "id"),
        ("replica_ids", "local"),
        ("skills_log", "id"),
        ("extracted", "doc,part"),
        ("vectors", "doc,part,model"),
    ] {
        // Pre-v3 snapshots only store scores.
        if table.starts_with("progress_") && progress_tables == 0 {
            continue;
        }
        // Names are constants. EXCEPT compares every field, including nulls.
        tx.execute_batch(&format!(
            "INSERT OR IGNORE INTO main.{table} SELECT * FROM peer.{table}"
        ))?;
        let mismatch: bool = tx.query_row(
            &format!("SELECT EXISTS(SELECT * FROM peer.{table} EXCEPT SELECT * FROM main.{table})"),
            [],
            |r| r.get(0),
        )?;
        if mismatch {
            return Ok(json!({"state":"conflict","table":table,"key":keys,"applied":false}));
        }
    }
    let collision:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM peer.events p JOIN main.events l USING(request)
       WHERE p.hash!=l.hash OR p.actor!=l.actor OR p.result!=l.result)
       OR EXISTS(SELECT id,rev,data FROM peer.versions EXCEPT SELECT id,rev,data FROM main.versions)
       OR EXISTS(SELECT 1 FROM main.jobs j JOIN peer.events p ON j.id=p.request WHERE j.state!='done')",[],|r|r.get(0))?;
    if collision {
        return Err("conflicting event or revision".into());
    }
    let changes = tx.total_changes() - start;
    if changes > 0 {
        knowledge::rebuild(&tx)?;
        tx.execute_batch("DELETE FROM main.skills;
          INSERT INTO main.skills
          WITH ranked AS (
            SELECT *,row_number() OVER (PARTITION BY book,topic ORDER BY created DESC,id DESC) n FROM main.skills_log
          ), totals AS (
            SELECT book,topic,count(*) total,sum(correct) earned,
                coalesce(min(CASE WHEN NOT correct THEN n-1 END),count(*)) streak,max(created) t
            FROM ranked GROUP BY book,topic)
          SELECT book,topic,total,earned,streak,t/1000+CASE streak WHEN 0 THEN 600 WHEN 1 THEN 86400
             WHEN 2 THEN 259200 WHEN 3 THEN 604800 WHEN 4 THEN 1209600 ELSE 2592000 END FROM totals;")?;
        tx.execute(
            "INSERT INTO main.events(request,hash,actor,result) VALUES(?,'replica','sync',?)",
            [
                Uuid::new_v4().to_string(),
                json!({"op":"refresh_workspace"}).to_string(),
            ],
        )?;
    }
    tx.commit()?;
    Ok(json!({"state":"merged","changes":changes}))
}

/// Compare per-key sets of observed changes rather than trusting device clocks.
/// A missing memory in the more recent snapshot is an intentional deletion.
fn preferences(db: &Connection) -> Result<Option<Value>> {
    let mut stmt=db.prepare("
       WITH incoming AS (SELECT * FROM peer.preference_changes EXCEPT SELECT * FROM main.preference_changes),
            outgoing AS (SELECT * FROM main.preference_changes EXCEPT SELECT * FROM peer.preference_changes)
       SELECT DISTINCT i.scope,i.name,EXISTS(SELECT 1 FROM outgoing o WHERE o.scope=i.scope AND o.name=i.name)
       FROM incoming i")?;
    let updates = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, bool>(2)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for (scope, name, diverged) in updates {
        let field = if name.is_empty() {
            "settings"
        } else {
            "memories"
        };
        if diverged {
            let same = if name.is_empty() {
                db.query_row("SELECT (SELECT config FROM main.settings WHERE scope=?1) IS (SELECT config FROM peer.settings WHERE scope=?1)",[&scope],|r|r.get::<_,bool>(0))?
            } else {
                db.query_row("SELECT (SELECT body FROM main.memories WHERE book=?1 AND name=?2) IS (SELECT body FROM peer.memories WHERE book=?1 AND name=?2)",[&scope,&name],|r|r.get::<_,bool>(0))?
            };
            if !same {
                return Ok(Some(
                    json!({"state":"conflict","table":field,"scope":scope,"name":name,"applied":false}),
                ));
            }
        } else if name.is_empty() {
            db.execute(
                "INSERT OR REPLACE INTO main.settings SELECT * FROM peer.settings WHERE scope=?",
                [scope],
            )?;
        } else {
            db.execute(
                "DELETE FROM main.memories WHERE book=? AND name=?",
                [&scope, &name],
            )?;
            db.execute(
                "INSERT INTO main.memories SELECT * FROM peer.memories WHERE book=? AND name=?",
                [&scope, &name],
            )?;
        }
    }
    db.execute_batch(
        "INSERT OR IGNORE INTO main.preference_changes SELECT * FROM peer.preference_changes",
    )?;
    Ok(None)
}
#[cfg(test)]
mod progress_tests {
    use super::*;

    #[test]
    fn full_merge_refuses_different_parents_for_one_event_and_accepts_legacy() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let book = Uuid::new_v4().to_string();
        let question = Uuid::new_v4().to_string();
        let shared = Uuid::new_v4().to_string();
        let peer = dir.path().join("peer.db");
        let mut local = open(dir.path().join("local.db"))?;
        let mut other = open(&peer)?;
        for db in [&mut local, &mut other] {
            let tx = db.transaction()?;
            for id in [Uuid::new_v4().to_string(), shared.clone()] {
                tx.execute("INSERT INTO attempts VALUES(?,?,0,1)", [&book, &id])?;
                track_question(&tx, &book, &id, &question)?;
            }
            tx.commit()?;
        }
        drop(other);
        let result = merge(&mut local, &peer)?;
        assert_eq!(result["table"], "progress_edges");
        assert_eq!(result["applied"], false);
        assert_eq!(
            local.query_row("SELECT count(*) FROM attempts", [], |r| r.get::<_, i64>(0))?,
            2
        );
        let mut clean = open(dir.path().join("clean.db"))?;
        assert_eq!(merge(&mut clean, &peer)?["state"], "merged");
        assert_eq!(review_status(&clean, Some(&book))?, vec![(question, true)]);
        assert_eq!(merge(&mut clean, &peer)?["changes"], 0);
        open(&peer)?.execute_batch("DROP TABLE progress_edges; DROP TABLE progress_questions")?;
        assert_eq!(merge(&mut local, &peer)?["state"], "merged");
        assert_eq!(
            local.query_row("SELECT count(*) FROM attempts", [], |r| r.get::<_, i64>(0))?,
            3
        );
        Ok(())
    }
}
