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
    let mut sql=String::from("SELECT id,book,rev,title,
                (SELECT json_extract(data, '$.content.kind') FROM versions
                    WHERE versions.id=heads.id AND versions.rev=heads.rev)
                FROM heads WHERE (?1 IS NULL OR book=?1)
                AND (archived OR EXISTS(SELECT 1 FROM heads parent WHERE parent.id=heads.book AND parent.archived))=?2
                AND id>?4 ");
    let needle = if text.chars().count() >= 3 && !text.contains('\0') {
        // The FTS triggers and reindex() mirror heads.rowid (stable_id).
        // Keep candidates as local integers, avoiding a UUID lookup per
        // matching FTS row. Multiple matching parts still yield one head:
        // IN provides membership semantics without an extra DISTINCT sort.
        sql.push_str(
            "AND heads.rowid IN (
                SELECT rowid FROM search_index WHERE search_index MATCH ?3
                UNION ALL
                SELECT owner.rowid FROM passages JOIN heads owner ON owner.id=passages.doc
                WHERE passages MATCH ?3
             ) ",
        );
        format!("\"{}\"", text.replace('"', "\"\""))
    } else {
        sql.push_str("AND (instr(lower(title),lower(?3)) OR instr(lower(body),lower(?3)) OR id IN (SELECT doc FROM extracted WHERE instr(lower(body),lower(?3)))) ");
        text
    };
    sql.push_str("ORDER BY id LIMIT 100");
    let mut stmt = db.prepare(&sql)?;
    let rows=stmt.query_map(params![book.map(|x|x.to_string()),archived,needle,after.map(|x|x.to_string()).unwrap_or_default()],|r|Ok(json!({"id":r.get::<_,String>(0)?,"book":r.get::<_,String>(1)?,"rev":r.get::<_,i64>(2)?,"title":r.get::<_,String>(3)?,"kind":r.get::<_,String>(4)?})))?;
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
    let mut stmt=db.prepare("SELECT l.id,l.note,l.source,h.title,s.title,
        json_extract(l.citation,'$.selection.page_index'),
        substr(json_extract(l.citation,'$.selection.quote'),1,100),
        NOT(h.archived OR s.archived OR b.archived OR h.book!=s.book)
        FROM links l JOIN heads h ON l.note=h.id JOIN heads s ON s.id=l.source JOIN heads b ON b.id=h.book
        WHERE (l.note=?1 OR l.source=?1) AND instr(h.body,'<!-- gewu:'||l.id||' -->')
        ORDER BY instr(h.body,'<!-- gewu:'||l.id||' -->'),l.id")?;
    let rows=stmt.query_map([id.to_string()],|r|Ok(json!({"link":r.get::<_,String>(0)?,"note":r.get::<_,String>(1)?,
        "source":r.get::<_,String>(2)?,"noteTitle":r.get::<_,String>(3)?,"sourceTitle":r.get::<_,String>(4)?,
        "page":r.get::<_,u32>(5)?,"quote":r.get::<_,String>(6)?,"active":r.get::<_,bool>(7)?})))?;
    Ok(json!(rows.collect::<rusqlite::Result<Vec<_>>>()?))
}

/// A directed graph of active same-book references. Ambiguous titles never create edges.
pub fn graph(db: &Connection, book: Uuid) -> Result<Value> {
    let id = book.to_string();
    let mut stmt = db.prepare(
        "SELECT id,title FROM heads WHERE book=? AND archived=0 AND id!=book ORDER BY id",
    )?;
    let nodes = stmt
        .query_map([&id], |r| {
            Ok(json!({"id":r.get::<_,String>(0)?,"title":r.get::<_,String>(1)?}))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut stmt=db.prepare("WITH unique_names AS (
       SELECT name,min(id) AS target FROM note_names WHERE book=?1 GROUP BY name HAVING count(*)=1)
       SELECT DISTINCT w.source,t.target,'wiki' FROM wiki_refs w JOIN note_names s ON s.id=w.source
         JOIN unique_names t ON w.target=t.name WHERE s.book=?1
       UNION SELECT l.note,l.source,'pdf' FROM links l JOIN heads n ON n.id=l.note JOIN heads f ON f.id=l.source
         WHERE n.book=?1 AND f.book=?1 AND NOT n.archived AND NOT f.archived AND instr(n.body,'<!-- gewu:'||l.id||' -->')")?;
    let edges=stmt.query_map([&id],|r|Ok(json!({"from":r.get::<_,String>(0)?,"to":r.get::<_,String>(1)?,"kind":r.get::<_,String>(2)?})))?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(json!({"nodes":nodes,"edges":edges}))
}

mod duplicates;
pub use duplicates::literature_duplicates;

pub fn literature(
    db: &Connection,
    book: Option<Uuid>,
    text: String,
    offset: usize,
) -> Result<Value> {
    let mut stmt = db.prepare(
        "SELECT e.doc,e.part,e.metadata,e.body FROM extracted e JOIN heads h ON h.id=e.doc
        JOIN heads b ON h.book=b.id WHERE json_extract(e.metadata,'$.key') IS NOT NULL
        AND NOT b.archived AND NOT h.archived AND (?1 IS NULL OR h.book=?1)
        AND instr(lower(e.metadata),lower(?2)) ORDER BY e.doc,e.part LIMIT 50 OFFSET ?3",
    )?;
    let mut rows = stmt.query(params![book.map(|b| b.to_string()), text, offset])?;
    let mut out = vec![];
    while let Some(r) = rows.next()? {
        out.push(json!({"id":r.get::<_,String>(0)?,"part":r.get::<_,usize>(1)?,
            "fields":serde_json::from_str::<Value>(&r.get::<_,String>(2)?)?,"bibtex":r.get::<_,String>(3)?}));
    }
    Ok(Value::Array(out))
}

/// Only project headers in the visible scope. Listing books must not hydrate
/// every document in the library or walk the full-text index.
pub fn headers(db: &Connection, book: Option<Uuid>, archived: bool) -> Result<Value> {
    let mut stmt = db.prepare(
        "SELECT h.id,h.book,h.rev,h.title,
          CASE WHEN h.id=h.book THEN 'book' ELSE json_extract(v.data,'$.content.kind') END,
          EXISTS(SELECT 1 FROM study_packs s WHERE s.id=h.id AND s.book=h.book)
         FROM heads h JOIN versions v ON v.id=h.id AND v.rev=h.rev
         WHERE h.book=coalesce(?1,h.id) AND (?1 IS NULL OR h.id!=h.book)
           AND h.archived=?2 ORDER BY h.id",
    )?;
    let rows = stmt.query_map(params![book.map(|b| b.to_string()), archived], |r| {
        let mut doc = json!({"id":r.get::<_,String>(0)?,"book":r.get::<_,String>(1)?,
            "rev":r.get::<_,i64>(2)?,"title":r.get::<_,String>(3)?,"kind":r.get::<_,String>(4)?});
        if r.get::<_, bool>(5)? {
            doc["study_pack"] = json!(true);
        }
        Ok(doc)
    })?;
    Ok(Value::Array(rows.collect::<rusqlite::Result<_>>()?))
}

mod passages;
pub use passages::{check_passage, passage_hits};
