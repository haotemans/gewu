//! Shared by the read-only workspace check and both restore paths. Never call
//! workspace::open here: it can create tables and migrate a damaged snapshot.
use super::*;
use rusqlite::OpenFlags;
use std::io;

pub fn check_workspace(path: &Path, full: bool) -> Result<()> {
    let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    db.busy_timeout(Duration::from_secs(5))?;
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
    validate_version(&tx)?;
    let missing: bool = tx.query_row(
        "SELECT count(*) != 5 FROM sqlite_schema WHERE type='table'
         AND name IN ('heads','versions','jobs','events','blobs')",
        [],
        |r| r.get(0),
    )?;
    if missing {
        return Err("not a workspace database".into());
    }
    tx.prepare("SELECT seq FROM events LIMIT 1")?;
    if tx.prepare("PRAGMA foreign_key_check")?.exists([])? {
        return Err("broken foreign key".into());
    }
    if full {
        questions::check_tips(&tx)?;
        check_documents(&tx)?;
        // Stream each unique original once even when many revisions refer to
        // it. Incremental restores may contain attachments larger than 512 MiB.
        let mut stmt = tx.prepare("SELECT rowid,digest FROM blobs")?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let blob = tx.blob_open("main", "blobs", "bytes", row.get(0)?, true)?;
            if files::transfer(blob, io::sink())?.0 != row.get_ref(1)?.as_str()? {
                return Err("corrupted original file".into());
            }
        }
    }
    Ok(())
}

fn check_documents(db: &Connection) -> Result<()> {
    // Legacy schemas may lack the composite FK. A stale head is unsafe too:
    // document(id, None) would read a different revision than the search index.
    if db
        .prepare(
            "SELECT 1 FROM heads h WHERE h.rev IS NOT
           (SELECT max(v.rev) FROM versions v WHERE v.id=h.id) LIMIT 1",
        )?
        .exists([])?
    {
        return Err("missing or stale head revision".into());
    }
    let mut stmt = db.prepare(
        "SELECT v.id,v.rev,v.data,h.rev,h.book,h.archived,h.title,h.body
         FROM versions v LEFT JOIN heads h ON h.id=v.id",
    )?;
    let mut original = db.prepare("SELECT 1 FROM blobs WHERE digest=?")?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let doc: Document = serde_json::from_str(row.get_ref(2)?.as_str()?)
            .map_err(|_| "invalid document revision")?;
        if doc.id.to_string() != row.get_ref(0)?.as_str()? || doc.rev != row.get::<_, i64>(1)? {
            return Err("document revision identity mismatch".into());
        }
        let head = row
            .get::<_, Option<i64>>(3)?
            .ok_or("missing document head")?;
        if doc.rev == head
            && (doc.book.to_string() != row.get_ref(4)?.as_str()?
                || i64::from(doc.archived) != row.get::<_, i64>(5)?
                || doc.title != row.get_ref(6)?.as_str()?
                || index(&doc) != row.get_ref(7)?.as_str()?)
        {
            return Err("head and document revision disagree".into());
        }
        // Archived documents and non-head revisions must remain exportable.
        if let Content::File { digest } = doc.content
            && !original.exists([digest])?
        {
            return Err("missing original file".into());
        }
    }
    Ok(())
}
