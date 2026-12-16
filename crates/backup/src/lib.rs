//! Versioned, authenticated, standalone snapshots. Restore only into a new path.
use argon2::Argon2;
use chacha20poly1305::{
    KeyInit, XChaCha20Poly1305, XNonce,
    aead::{Aead, OsRng, rand_core::RngCore},
};
use gewu_storage::Result;
use rusqlite::Connection;
use std::io::{Read, Write};
use std::path::Path;
use tempfile::NamedTempFile;
const MAGIC: &[u8] = b"GEWU-01\0";
const MAX: u64 = 512 * 1024 * 1024;
fn cipher(password: &str, salt: &[u8]) -> Result<XChaCha20Poly1305> {
    if password.chars().count() < 12 {
        return Err("use at least 12 characters".into());
    }
    let mut key = [0; 32];
    Argon2::default()
        .hash_password_into(password.as_bytes(), salt, &mut key)
        .map_err(|_| "key derivation failed")?;
    Ok(XChaCha20Poly1305::new((&key).into()))
}
fn staging(target: &Path) -> Result<NamedTempFile> {
    Ok(NamedTempFile::new_in(
        target
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or(Path::new(".")),
    )?)
}
// Redact the private snapshot only. Local drafts and AI checkpoints are not
// portable; restoring work must never resume a provider call automatically.
fn sanitize(copy: &Connection) -> Result<()> {
    copy.execute_batch(
        "PRAGMA journal_mode=DELETE;
         PRAGMA secure_delete=ON;
         DROP TABLE IF EXISTS editor_drafts;
         DROP TABLE IF EXISTS agent_steps;
         UPDATE jobs SET state='failed',lease=NULL WHERE state IN ('queued','running','paused');
         UPDATE jobs SET state='cancelled',lease=NULL
           WHERE state='failed' AND CASE WHEN json_valid(body) THEN
             json_extract(body,'$.task.role')='dialogue' AND json_extract(body,'$.task.review')=1
             ELSE 0 END;
         DELETE FROM vault_base;",
    )?;
    Ok(())
}

pub fn backup(db: &Connection, target: impl AsRef<Path>, password: &str) -> Result<()> {
    let target = target.as_ref();
    let snapshot = NamedTempFile::new()?;
    db.backup("main", snapshot.path(), None)?;
    // Compact the private copy without touching live state. Restored tasks must
    // be reauthorized before any provider call. Search can be rebuilt from heads.
    {
        let copy = Connection::open(snapshot.path())?;
        sanitize(&copy)?;
        copy.execute_batch("DELETE FROM search_index; DELETE FROM passages; VACUUM;")?;
    }
    if snapshot.as_file().metadata()?.len() > MAX {
        return Err("snapshot exceeds 512 MiB".into());
    }
    let compressed = zstd::stream::encode_all(std::fs::File::open(snapshot.path())?, 3)?;
    let mut salt = [0; 16];
    let mut nonce = [0; 24];
    OsRng.fill_bytes(&mut salt);
    OsRng.fill_bytes(&mut nonce);
    let sealed = cipher(password, &salt)?
        .encrypt(XNonce::from_slice(&nonce), compressed.as_slice())
        .map_err(|_| "encryption failed")?;
    let mut out = staging(target)?;
    for chunk in [MAGIC, &salt, &nonce, &sealed] {
        out.write_all(chunk)?;
    }
    out.as_file().sync_all()?;
    out.persist_noclobber(target)?;
    Ok(())
}
pub fn restore(source: impl AsRef<Path>, target: impl AsRef<Path>, password: &str) -> Result<()> {
    let target = target.as_ref();
    let mut bytes = vec![];
    std::fs::File::open(source)?
        .take(MAX + 1024 * 1024 + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() < 64 || bytes.len() as u64 > MAX + 1024 * 1024 || !bytes.starts_with(MAGIC) {
        return Err("invalid snapshot".into());
    }
    let compressed = cipher(password, &bytes[8..24])?
        .decrypt(XNonce::from_slice(&bytes[24..48]), &bytes[48..])
        .map_err(|_| "incorrect password or damaged backup")?;
    let mut stage = staging(target)?;
    let mut decoder = zstd::stream::Decoder::new(compressed.as_slice())?;
    decoder.window_log_max(27)?;
    if std::io::copy(&mut decoder.take(MAX + 1), &mut stage)? > MAX {
        return Err("oversize snapshot".into());
    }
    stage.as_file().sync_all()?;
    gewu_storage::check_workspace(stage.path(), true)?;
    {
        let mut copy = gewu_storage::open(stage.path())?;

        copy.execute_batch("PRAGMA journal_mode=DELETE;")?;
        gewu_storage::reindex(&mut copy)?;
    }
    stage.as_file().sync_all()?;
    stage.persist_noclobber(target)?;
    Ok(())
}

pub mod incremental;
