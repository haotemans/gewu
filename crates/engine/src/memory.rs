//! Named notebook memories. Discovering a name does not select it as model context.
use super::*;

pub(super) fn list(db: &Connection, book: Uuid, after: Option<String>) -> Result<Value> {
    const PAGE: usize = 32;
    let tx = db.unchecked_transaction()?;
    active_book(&tx, book)?;
    let mut names = tx
        .prepare("SELECT name FROM memories WHERE book=? AND name>? ORDER BY name LIMIT ?")?
        .query_map(
            params![book.to_string(), after.unwrap_or_default(), PAGE + 1],
            |r| r.get::<_, String>(0),
        )?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    tx.commit()?;
    let next = (names.len() > PAGE).then(|| names[PAGE - 1].clone());
    names.truncate(PAGE);
    Ok(json!({"book":book,"names":names,"next":next}))
}

// Read the payload and its causal history in the same snapshot. Include history
// so deleting and recreating an identical value invalidates a stale confirmation.
fn current(db: &Connection, book: Uuid, name: &str) -> Result<(String, String)> {
    let scope = book.to_string();
    let body: String = db.query_row(
        "SELECT body FROM memories WHERE book=? AND name=?",
        params![scope, name],
        |r| r.get(0),
    )?;
    let mut version = Sha256::new();
    version.update(serde_json::to_vec(&(book, name, &body))?);
    let mut stmt = db.prepare(
        "SELECT request FROM preference_changes WHERE scope=? AND name=? ORDER BY request",
    )?;
    let mut changes = stmt.query(params![scope, name])?;
    while let Some(row) = changes.next()? {
        let request = row.get::<_, String>(0)?;
        version.update((request.len() as u64).to_be_bytes());
        version.update(request.as_bytes());
    }
    Ok((body, format!("{:x}", version.finalize())))
}

pub(super) fn inspect(db: &Connection, book: Uuid, name: &str) -> Result<Value> {
    let tx = db.unchecked_transaction()?;
    active_book(&tx, book)?;
    let (body, version) = current(&tx, book, name)?;
    tx.commit()?;
    Ok(json!({"book":book,"name":name,"body":body,"version":version}))
}

// Caller holds the command journal's immediate transaction, including replay checks.
pub(super) fn change(
    db: &Connection,
    key: Uuid,
    book: Uuid,
    name: String,
    body: Option<String>,
    expected: Option<&str>,
) -> Result<Value> {
    active_book(db, book)?;
    if let Some(version) = expected
        && current(db, book, &name)?.1 != version
    {
        return Err("stale memory version; inspect again".into());
    }
    db.execute(
        "INSERT INTO preference_changes VALUES(?,?,?)",
        params![book.to_string(), name, key.to_string()],
    )?;
    gewu_context::remember(db, book, name, body)
}
