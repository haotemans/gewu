//! Deliberately narrow, fail-closed copy into a freshly staged workspace.
use super::*;
use std::collections::HashSet;

const MAX_REVISIONS: usize = 100_000;

/// Source has passed full snapshot verification and is opened read-only.
/// The caller owns a private, newly initialized destination and publishes it
/// only after this commit and the resulting full workspace verification.
pub fn transplant_plain_notebook(
    source: &Connection,
    destination: &mut Connection,
    book: Uuid,
) -> Result<()> {
    let book = book.to_string();
    reject_unsupported_state(source)?;
    if source
        .prepare(
            "SELECT 1 FROM versions v JOIN heads h ON h.id=v.id
         WHERE (h.book=?1 OR json_extract(v.data,'$.book')=?1)
           AND (h.book<>?1 OR json_extract(v.data,'$.book')<>?1) LIMIT 1",
        )?
        .exists([&book])?
    {
        return Err("notebook restore does not support cross-notebook revision history".into());
    }

    let mut selected = source.prepare(
        "SELECT v.data,v.rev=h.rev
         FROM heads h JOIN versions v ON v.id=h.id
         WHERE h.book=?1 ORDER BY v.id,v.rev",
    )?;
    let tx = destination.transaction_with_behavior(TransactionBehavior::Immediate)?;
    if tx.prepare("SELECT 1 FROM heads LIMIT 1")?.exists([])? {
        return Err("notebook restore requires a new empty workspace".into());
    }
    let mut rows = selected.query([&book])?;
    let mut copied = 0;
    let mut found_book = false;
    let mut originals = HashSet::new();
    while let Some(row) = rows.next()? {
        if copied == MAX_REVISIONS {
            return Err("notebook restore exceeds 100000 revision records".into());
        }
        let data = row.get_ref(0)?.as_str()?;
        let doc: Document = serde_json::from_str(data).map_err(|_| "invalid source revision")?;
        let id = doc.id.to_string();
        match &doc.content {
            Content::Book if id == book => found_book = true,
            Content::Note { text } if id != book => {
                if gewu_knowledge::has_link_or_embedded_markup(text) {
                    return Err(
                        "notebook restore does not support Markdown links, images or HTML".into(),
                    );
                }
            }
            Content::File { digest } if id != book => {
                if originals.insert(digest.clone()) {
                    let rowid: i64 = source.query_row(
                        "SELECT rowid FROM blobs WHERE digest=?",
                        [digest],
                        |r| r.get(0),
                    )?;
                    let file = source.blob_open("main", "blobs", "bytes", rowid, true)?;
                    let size = file.len() as u64;
                    files::insert(&tx, file, digest, size)?;
                }
            }
            _ => return Err("notebook restore supports notebooks, Markdown and files only".into()),
        }
        // Do not carry receipts or trigger any previous request again. Preserve
        // the revision IDs and body, but assign a new provenance request ID.
        tx.execute(
            "INSERT INTO versions VALUES(?,?,?,?)",
            params![id, doc.rev, data, Uuid::new_v4().to_string()],
        )?;
        if row.get::<_, bool>(1)? {
            tx.execute(
                "INSERT INTO heads(id,book,rev,archived,title,body) VALUES(?,?,?,?,?,?)",
                params![id, book, doc.rev, doc.archived, doc.title, index(&doc)],
            )?;
            knowledge::update(&tx, &doc)?;
        }
        copied += 1;
    }
    if !found_book {
        return Err("notebook not found in snapshot".into());
    }
    tx.commit()?;
    Ok(())
}

fn reject_unsupported_state(source: &Connection) -> Result<()> {
    // This first version only handles a content library. Relationship tables
    // can contain references not directly keyed by book, so fail even if the
    // nonempty table appears related to another book. New nonempty tables are
    // rejected until classified; copying must never silently drop state.
    let mut stmt = source.prepare("SELECT name,type FROM pragma_table_list WHERE schema='main'")?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let name = row.get_ref(0)?.as_str()?;
        let kind = row.get_ref(1)?.as_str()?;
        match (kind, name) {
            (
                "table",
                "sqlite_schema" | "heads" | "versions" | "blobs" | "events" | "note_names"
                | "wiki_refs",
            ) => continue,
            ("virtual", "search_index" | "passages") => continue,
            ("shadow", n) if n.starts_with("search_index_") || n.starts_with("passages_") => {
                continue;
            }
            ("table", _) => {
                let quoted = name.replace('"', "\"\"");
                if !source
                    .prepare(&format!("SELECT 1 FROM \"{quoted}\" LIMIT 1"))?
                    .exists([])?
                {
                    continue;
                }
            }
            _ => (),
        }
        return Err(
            "snapshot contains relationships or state unsupported by notebook restore".into(),
        );
    }
    Ok(())
}
