use super::*;
use gewu_document::{Content, Document};
use rusqlite::{OptionalExtension, TransactionBehavior, params};
use serde_json::Value;
use uuid::Uuid;

mod integrity;
mod restore_notebook;
mod restore_preview;
pub use integrity::check_workspace;
pub use restore_notebook::transplant_plain_notebook;
pub use restore_preview::notebook_restore_preview;

pub fn open(path: impl AsRef<Path>) -> Result<Connection> {
    let path = path.as_ref();
    if path == Path::new(":memory:") || path.as_os_str().is_empty() {
        return Err("persistent workspace path required".into());
    }
    let mut db = connect(path)?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    validate_version(&tx)?;
    tx.execute_batch(ATTEMPTS)?;
    questions::init_tips(&tx, false)?;
    tx.execute_batch(include_str!("schema.sql"))?;
    let version = tx.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))?;
    if version == 0 {
        knowledge::rebuild(&tx)?;
    }
    if version < 2 {
        tx.pragma_update(None, "user_version", 2)?;
    }
    tx.commit()?;
    Ok(db)
}

pub fn reindex(db: &mut Connection) -> Result<()> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    tx.execute_batch(
        "DELETE FROM search_index;
            INSERT INTO search_index(rowid,id,title,body) SELECT rowid,id,title,body FROM heads; DELETE FROM passages; INSERT INTO passages(rowid,doc,part,body) SELECT rowid,doc,part,body FROM extracted;",
    )?;
    knowledge::rebuild(&tx)?;
    questions::init_tips(&tx, true)?;
    tx.commit()?;
    Ok(())
}
pub fn document(db: &Connection, id: Uuid, version: Option<i64>) -> Result<Document> {
    let s:String=db.query_row("SELECT data FROM versions WHERE id=?1 AND (?2 IS NULL OR rev=?2) ORDER BY rev DESC LIMIT 1",params![id.to_string(),version],|r|r.get(0))?;
    Ok(serde_json::from_str(&s)?)
}
pub fn record(
    db: &mut Connection,
    key: &str,
    hash: &str,
    apply: impl FnOnce(&Connection) -> Result<(&'static str, Value)>,
) -> Result<Value> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let prev = tx
        .query_row(
            "SELECT hash,result FROM events WHERE request=?",
            [&key],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
        )
        .optional()?;
    if let Some((h, res)) = prev {
        if hash != h {
            return Err("request ID already used for different operation".into());
        }
        return Ok(serde_json::from_str(&res)?);
    }
    if tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM jobs WHERE id=?)",
        [&key],
        |r| r.get::<_, bool>(0),
    )? {
        return Err("request reserved for AI job".into());
    }
    let (actor, result) = apply(&tx)?;
    tx.execute(
        "INSERT INTO events(request,hash,actor,result) VALUES(?,?,?,?)",
        params![key, hash, actor, result.to_string()],
    )?;
    tx.commit()?;
    Ok(result)
}
fn index(d: &Document) -> String {
    match &d.content {
        Content::Note { text } => text.clone(),
        Content::Chat { prompt, response } => format!("{prompt}\n{response}"),
        Content::Quiz {
            question,
            explanation,
            ..
        } => format!("{question}\n{explanation}"),
        _ => String::new(),
    }
}

pub fn save(db: &Connection, request: Uuid, d: &Document) -> Result<()> {
    let id = d.id;
    db.execute(
        "INSERT INTO versions VALUES(?,?,?,?)",
        params![
            id.to_string(),
            d.rev,
            serde_json::to_string(d)?,
            request.to_string()
        ],
    )?;
    db.execute("INSERT INTO heads(id,book,rev,archived,title,body) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET book=excluded.book,rev=excluded.rev,archived=excluded.archived,title=excluded.title,body=excluded.body",params![id.to_string(),d.book.to_string(),d.rev,d.archived,d.title,index(d)])?;
    knowledge::update(db, d)
}

/// A version may originate outside the user command journal, e.g. a replica.
pub fn history(db: &Connection, id: Uuid, before: Option<i64>) -> Result<Value> {
    let mut stmt = db.prepare(
        "SELECT v.rev,v.request,json_extract(v.data,'$.title'),
        json_extract(v.data,'$.archived'),e.actor,e.created
        FROM versions v LEFT JOIN events e ON e.request=v.request
        WHERE v.id=?1 AND (?2 IS NULL OR v.rev<?2) ORDER BY v.rev DESC LIMIT 100",
    )?;
    let rows=stmt.query_map(params![id.to_string(),before],|r|Ok(serde_json::json!({
        "rev":r.get::<_,i64>(0)?, "request":r.get::<_,String>(1)?, "title":r.get::<_,String>(2)?,
        "archived":r.get::<_,bool>(3)?, "actor":r.get::<_,Option<String>>(4)?, "created":r.get::<_,Option<i64>>(5)?
    })))?;
    Ok(Value::Array(rows.collect::<rusqlite::Result<Vec<_>>>()?))
}
