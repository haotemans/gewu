//! Bounded-memory attachment transfer. Verify content before the transaction or output is published.
use super::*;
use rusqlite::params;
use sha2::{Digest, Sha256};
use std::io::{Read, Write};

pub fn transfer(mut source: impl Read, mut dest: impl Write) -> Result<(String, u64)> {
    let mut block = vec![0; 128 * 1024];
    let mut hash = Sha256::new();
    let mut total = 0;
    loop {
        let len = source.read(&mut block)?;
        if len == 0 {
            break;
        }
        hash.update(&block[..len]);
        dest.write_all(&block[..len])?;
        total += len as u64;
    }
    Ok((format!("{:x}", hash.finalize()), total))
}
pub fn insert(db: &Connection, src: impl Read, expected: &str, size: u64) -> Result<()> {
    if db.execute(
        "INSERT OR IGNORE INTO blobs VALUES(?,zeroblob(?))",
        params![expected, size],
    )? == 1
    {
        let mut blob = db.blob_open("main", "blobs", "bytes", db.last_insert_rowid(), false)?;
        let (actual, n) = transfer(src, &mut blob)?;
        if n != size || actual != expected {
            return Err("attachment changed during import".into());
        }
        blob.close()?;
    }
    Ok(())
}
pub fn export(db: &Connection, digest: &str, dest: impl Write) -> Result<()> {
    let id = db.query_row("SELECT rowid FROM blobs WHERE digest=?", [digest], |r| {
        r.get::<_, i64>(0)
    })?;
    let blob = db.blob_open("main", "blobs", "bytes", id, true)?;
    if transfer(blob, dest)?.0 != digest {
        return Err("damaged original".into());
    }
    Ok(())
}

/// Export only the requested body, including historical or archived revisions.
/// Callers must stage the output: verification of a streamed blob finishes last.
pub fn export_document(
    db: &Connection,
    id: uuid::Uuid,
    revision: Option<i64>,
    mut dest: impl Write,
) -> Result<()> {
    use gewu_document::Content;
    if revision.is_some_and(|v| v <= 0) {
        return Err("expected positive document revision".into());
    }
    match document(db, id, revision)?.content {
        Content::Note { text } => Ok(dest.write_all(text.as_bytes())?),
        Content::File { digest } => export(db, &digest, dest),
        _ => Err("file or Markdown required".into()),
    }
}
