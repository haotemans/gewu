//! Context is opt-in. Never resolve a tool-selected path or expand a note link automatically.
use gewu_document::{Content, Document};
use gewu_storage::{Result, document};
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub struct Selection {
    pub id: Uuid,
    pub rev: i64,
    #[serde(default)]
    pub part: usize,
    pub quote: Option<String>,
}
#[derive(Serialize, Deserialize, Debug, Clone, Default)]
#[serde(deny_unknown_fields, default)]
pub struct Context {
    pub sources: Vec<Selection>,
    pub memories: Vec<String>,
    pub parent: Option<Uuid>,
    pub global: bool,
}
pub fn passage(db: &Connection, d: &Document, part: usize) -> Result<String> {
    match &d.content {
        Content::Note { text } if part == 0 => Ok(text.clone()),
        Content::File { .. } => Ok(db.query_row(
            "SELECT body FROM extracted WHERE doc=? AND part=?",
            params![d.id.to_string(), part],
            |r| r.get(0),
        )?),
        _ => Err("select an indexed document".into()),
    }
}
fn active(db: &Connection, id: Uuid, book: Option<Uuid>) -> Result<Document> {
    let d = document(db, id, None)?;
    if d.archived || book.is_some_and(|b| b != d.book) || document(db, d.book, None)?.archived {
        return Err("inactive or out of scope".into());
    }
    Ok(d)
}
pub fn assemble(
    db: &Connection,
    book: Uuid,
    context: &Context,
    mut remaining: usize,
) -> Result<Value> {
    let scope = (!context.global).then_some(book);
    let mut sources = vec![];
    let mut memory = vec![];
    let mut history = vec![];
    if context.sources.len() + context.memories.len() > 64 {
        return Err("too many sources".into());
    }
    for s in &context.sources {
        let d = active(db, s.id, scope)?;
        if d.rev != s.rev {
            return Err("stale context".into());
        }
        let body = passage(db, &d, s.part)?;
        let quote = s.quote.as_deref().unwrap_or(&body);
        if quote.is_empty() || !body.contains(quote) {
            return Err("invalid excerpt".into());
        }
        remaining = remaining
            .checked_sub(quote.chars().count())
            .ok_or("select shorter excerpts")?;
        sources.push(json!({"id":s.id,"rev":s.rev,"part":s.part,"title":d.title,"text":quote}));
    }
    for name in &context.memories {
        let body: String = db.query_row(
            "SELECT body FROM memories WHERE book=? AND name=?",
            params![book.to_string(), name],
            |r| r.get(0),
        )?;
        remaining = remaining
            .checked_sub(body.chars().count())
            .ok_or("memory budget exceeded")?;
        memory.push(json!({"name":name,"body":body}));
    }
    let mut next = context.parent;
    while let Some(id) = next {
        let d = active(db, id, Some(book))?;
        let Content::Chat { prompt, response } = d.content else {
            return Err("chat parent required".into());
        };
        let len = prompt.chars().count() + response.chars().count();
        if remaining < len || history.len() >= 32 {
            break;
        }
        remaining -= len;
        history.push(json!({"id":id,"user":prompt,"assistant":response}));
        next = db
            .query_row(
                "SELECT parent FROM conversations WHERE id=?",
                [id.to_string()],
                |r| r.get::<_, Option<String>>(0),
            )?
            .map(|v| v.parse())
            .transpose()?;
    }
    history.reverse();
    Ok(json!({"sources":sources,"memory":memory,"turns":history,"truncated":next.is_some()}))
}
pub fn remember(db: &Connection, book: Uuid, name: String, body: Option<String>) -> Result<Value> {
    if name.trim().is_empty() || name.len() > 128 {
        return Err("invalid memory name".into());
    }
    if let Some(body) = body {
        if body.trim().is_empty() || body.len() > 16000 {
            return Err("invalid memory".into());
        }
        db.execute(
            "INSERT OR REPLACE INTO memories VALUES(?,?,?)",
            params![book.to_string(), name, body],
        )?;
    } else {
        db.execute(
            "DELETE FROM memories WHERE book=? AND name=?",
            params![book.to_string(), name],
        )?;
    }
    Ok(json!({"book":book,"name":name}))
}
pub fn thread(db: &Connection, id: Uuid) -> Result<Value> {
    let mut stmt=db.prepare("SELECT id,parent,source,context,used FROM conversations WHERE id=?1 OR parent=?1 ORDER BY rowid")?;
    let mut rows = stmt.query([id.to_string()])?;
    let mut out = vec![];
    while let Some(r) = rows.next()? {
        out.push(json!({"id":r.get::<_,String>(0)?,"parent":r.get::<_,Option<String>>(1)?,"source":r.get::<_,String>(2)?,"context":serde_json::from_str::<Value>(&r.get::<_,String>(3)?)?,"chars":r.get::<_,usize>(4)?}));
    }
    Ok(Value::Array(out))
}
fn normalize(v: &mut [f64]) -> Result<()> {
    let norm = v.iter().map(|x| x * x).sum::<f64>().sqrt();
    if v.len() > 8192 || !norm.is_finite() || norm == 0.0 {
        return Err("invalid vector".into());
    }
    for x in v {
        *x /= norm
    }
    Ok(())
}
pub fn embed(
    db: &Connection,
    item: Selection,
    model: String,
    mut vector: Vec<f64>,
) -> Result<Value> {
    let d = active(db, item.id, None)?;
    if item.rev != d.rev || model.trim().is_empty() || item.quote.is_some() {
        return Err("select an entire current passage and a model".into());
    }
    passage(db, &d, item.part)?;
    normalize(&mut vector)?;
    db.execute(
        "INSERT OR REPLACE INTO vectors VALUES(?,?,?,?,?)",
        params![
            item.id.to_string(),
            item.rev,
            item.part,
            model,
            serde_json::to_string(&vector)?
        ],
    )?;
    Ok(json!({"id":item.id,"part":item.part}))
}
pub fn rank(
    db: &Connection,
    book: Option<Uuid>,
    text: String,
    model: String,
    mut vector: Vec<f64>,
) -> Result<Value> {
    normalize(&mut vector)?;
    let mut stmt=db.prepare("SELECT v.doc,v.rev,v.part,v.embedding FROM vectors v JOIN heads h ON h.id=v.doc AND h.rev=v.rev JOIN heads b ON b.id=h.book WHERE h.archived=0 AND b.archived=0 AND v.model=? AND (?2 IS NULL OR h.book=?2)")?;
    let mut rows = stmt.query(params![model, book.map(|b| b.to_string())])?;
    let mut hits = vec![];
    while let Some(r) = rows.next()? {
        let v: Vec<f64> = serde_json::from_str(&r.get::<_, String>(3)?)?;
        if vector.len() != v.len() {
            continue;
        }
        let id = r.get::<_, String>(0)?.parse()?;
        let part = r.get::<_, usize>(2)?;
        let content = passage(db, &document(db, id, None)?, part)?;
        let exact = !text.is_empty() && content.to_lowercase().contains(&text.to_lowercase());
        let score =
            vector.iter().zip(v).map(|(a, b)| a * b).sum::<f64>() + if exact { 0.5 } else { 0.0 };
        hits.push((
            score,
            json!({"id":id,"rev":r.get::<_,i64>(1)?,"part":part,"score":score,"exact":exact}),
        ));
    }
    hits.sort_by(|a, b| b.0.total_cmp(&a.0));
    Ok(Value::Array(
        hits.into_iter().take(50).map(|v| v.1).collect(),
    ))
}
