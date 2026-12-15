//! Read-only workspace projections.
use super::*;
use rusqlite::params;
use serde_json::{Value, json};
use uuid::Uuid;
pub fn search(
    db: &Connection,
    book: Option<Uuid>,
    text: String,
    archived: bool,
    after: Option<Uuid>,
) -> Result<Value> {
    let mut sql=String::from("SELECT id,book,rev,title FROM heads WHERE (?1 IS NULL OR book=?1)
                AND (archived OR EXISTS(SELECT 1 FROM heads parent WHERE parent.id=heads.book AND parent.archived))=?2
                AND id>?4 ");
    let needle = if text.chars().count() >= 3 && !text.contains('\0') {
        sql.push_str("AND id IN (SELECT id FROM search_index WHERE search_index MATCH ?3) ");
        format!("\"{}\"", text.replace('"', "\"\""))
    } else {
        sql.push_str("AND (instr(lower(title),lower(?3)) OR instr(lower(body),lower(?3))) ");
        text
    };
    sql.push_str("ORDER BY id LIMIT 100");
    let mut stmt = db.prepare(&sql)?;
    let rows=stmt.query_map(params![book.map(|x|x.to_string()),archived,needle,after.map(|x|x.to_string()).unwrap_or_default()],|r|Ok(json!({"id":r.get::<_,String>(0)?,"book":r.get::<_,String>(1)?,"rev":r.get::<_,i64>(2)?,"title":r.get::<_,String>(3)?})))?;
    Ok(json!(rows.collect::<rusqlite::Result<Vec<_>>>()?))
}
pub fn timeline(db: &Connection, after: i64) -> Result<Value> {
    let mut stmt=db.prepare("SELECT seq,request,created,actor,json(result) FROM events WHERE seq>? ORDER BY seq LIMIT 100")?;
    let mut rows = stmt.query([after])?;
    let mut out = vec![];
    while let Some(r) = rows.next()? {
        out.push(json!({"seq":r.get::<_,i64>(0)?,"request":r.get::<_,String>(1)?,"created":r.get::<_,i64>(2)?,"actor":r.get::<_,String>(3)?,"result":serde_json::from_str::<Value>(&r.get::<_,String>(4)?)?}))
    }
    Ok(json!(out))
}
pub fn proposals(db: &Connection, book: Uuid) -> Result<Value> {
    let mut stmt = db.prepare(
        "SELECT id,action,reason,state,base FROM proposals WHERE book=? ORDER BY rowid DESC",
    )?;
    let mut rows = stmt.query([book.to_string()])?;
    let mut out = vec![];
    while let Some(r) = rows.next()? {
        out.push(json!({"proposal":r.get::<_,String>(0)?,"change":serde_json::from_str::<Value>(&r.get::<_,String>(1)?)?,"reason":r.get::<_,String>(2)?,"state":r.get::<_,String>(3)?,"base":r.get::<_,Option<i64>>(4)?}))
    }
    Ok(json!(out))
}
pub fn links(db: &Connection, id: Uuid) -> Result<Value> {
    let mut stmt=db.prepare("SELECT l.id,l.note,l.source FROM links l JOIN heads h ON l.note=h.id WHERE (l.note=?1 OR l.source=?1) AND instr(h.body,'<!-- gewu:'||l.id||' -->')")?;
    let rows=stmt.query_map([id.to_string()],|r|Ok(json!({"link":r.get::<_,String>(0)?,"note":r.get::<_,String>(1)?,"source":r.get::<_,String>(2)?})))?;
    Ok(json!(rows.collect::<rusqlite::Result<Vec<_>>>()?))
}
