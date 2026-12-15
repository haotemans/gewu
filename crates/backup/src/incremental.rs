//! Immutable encrypted blocks and authenticated ordered manifests. Only publish a
//! manifest after every referenced block has been synced and checked.
use super::*;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::fs;
const BLOCK: usize = 1024 * 1024;

fn seal(key: &XChaCha20Poly1305, bytes: &[u8]) -> Result<Vec<u8>> {
    let mut nonce = [0; 24];
    OsRng.fill_bytes(&mut nonce);
    let mut out = nonce.to_vec();
    out.extend(
        key.encrypt(XNonce::from_slice(&nonce), bytes)
            .map_err(|_| "encryption failed")?,
    );
    Ok(out)
}
fn open(key: &XChaCha20Poly1305, path: &Path, max: usize) -> Result<Vec<u8>> {
    let mut bytes = vec![];
    fs::File::open(path)?
        .take(max as u64 + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() < 40 || bytes.len() > max {
        return Err("invalid encrypted block length".into());
    }
    Ok(key
        .decrypt(XNonce::from_slice(&bytes[..24]), &bytes[24..])
        .map_err(|_| "wrong password or damaged block")?)
}
fn publish(path: &Path, bytes: &[u8]) -> Result<()> {
    let mut stage = staging(path)?;
    stage.write_all(bytes)?;
    stage.as_file().sync_all()?;
    stage.persist_noclobber(path)?;
    Ok(())
}
fn repo(dir: &Path, password: &str, create: bool) -> Result<(XChaCha20Poly1305, Vec<u8>)> {
    let header = dir.join("repository.v1");
    if create && !header.exists() {
        fs::create_dir_all(dir)?;
        let mut random = [0; 48];
        OsRng.fill_bytes(&mut random);
        let (salt, secret) = random.split_at(16);
        let key = cipher(password, salt)?;
        let mut bytes = salt.to_vec();
        bytes.extend(seal(&key, secret)?);
        publish(&header, &bytes)?;
    }
    let mut bytes = [0; 88];
    fs::File::open(header)?.read_exact(&mut bytes)?;
    let key = cipher(password, &bytes[..16])?;
    let secret = key
        .decrypt(XNonce::from_slice(&bytes[16..40]), &bytes[40..])
        .map_err(|_| "wrong password or damaged repository")?;
    Ok((key, secret))
}
fn name(secret: &[u8], data: &[u8]) -> String {
    format!(
        "{:x}",
        Sha256::new()
            .chain_update(secret)
            .chain_update(Sha256::digest(data))
            .finalize()
    )
}
fn decode(key: &XChaCha20Poly1305, secret: &[u8], dir: &Path, id: &str) -> Result<Vec<u8>> {
    if id.len() != 64 || !id.bytes().all(|x| x.is_ascii_hexdigit()) {
        return Err("invalid block id".into());
    }
    let data = open(key, &dir.join(id), BLOCK + 65536)?;
    let mut raw = vec![];
    let mut decoder = zstd::stream::Decoder::new(data.as_slice())?;
    decoder.window_log_max(23)?;
    decoder.take(BLOCK as u64 + 1).read_to_end(&mut raw)?;
    if raw.len() > BLOCK || name(secret, &raw) != id {
        return Err("block mismatch".into());
    }
    Ok(raw)
}
pub fn save(db: &Connection, dir: &Path, password: &str) -> Result<Value> {
    let (key, secret) = repo(dir, password, true)?;
    let snapshot = NamedTempFile::new()?;
    db.backup("main", snapshot.path(), None)?;
    {
        let copy = Connection::open(snapshot.path())?;
        copy.execute_batch(
            "PRAGMA journal_mode=DELETE;
        PRAGMA secure_delete=ON; DROP TABLE IF EXISTS editor_drafts;
        UPDATE jobs SET state='failed',lease=NULL WHERE state IN ('queued','running');
        DELETE FROM vault_base;",
        )?;
    }
    let mut file = fs::File::open(snapshot.path())?;
    let mut ids = vec![];
    let mut written = 0;
    let mut raw = Vec::with_capacity(BLOCK);
    loop {
        raw.clear();
        if (&mut file).take(BLOCK as u64).read_to_end(&mut raw)? == 0 {
            break;
        }
        let id = name(&secret, &raw);
        let path = dir.join(&id);
        if !path.exists() {
            publish(
                &path,
                &seal(&key, &zstd::stream::encode_all(raw.as_slice(), 3)?)?,
            )?;
            written += 1;
        }
        decode(&key, &secret, dir, &id)?;
        ids.push(id);
    }
    let bytes = serde_json::to_vec(&ids)?;
    if bytes.len() > 16 * 1024 * 1024 - 40 {
        return Err("manifest too large".into());
    }
    let id = name(&secret, &bytes);
    let file = dir.join(format!("{id}.manifest"));
    if file.exists() {
        if open(&key, &file, 16 * 1024 * 1024)? != bytes {
            return Err("damaged manifest".into());
        }
    } else {
        publish(&file, &seal(&key, &bytes)?)?;
    }
    Ok(json!({"manifest":file,"blocks":ids.len(),"written":written}))
}
pub fn restore(manifest: &Path, target: &Path, password: &str) -> Result<()> {
    let dir = manifest.parent().ok_or("manifest path required")?;
    let (key, secret) = repo(dir, password, false)?;
    let bytes = open(&key, manifest, 16 * 1024 * 1024)?;
    let expected = format!("{}.manifest", name(&secret, &bytes));
    if manifest.file_name() != Some(expected.as_ref()) {
        return Err("wrong manifest name".into());
    }
    let ids: Vec<String> = serde_json::from_slice(&bytes)?;
    let mut stage = staging(target)?;
    for id in ids {
        stage.write_all(&decode(&key, &secret, dir, &id)?)?;
    }
    stage.as_file().sync_all()?;
    {
        let db = Connection::open(stage.path())?;
        gewu_storage::validate_version(&db)?;
        let check: String = db.query_row("PRAGMA integrity_check", [], |r| r.get(0))?;
        if check != "ok" {
            return Err("restore integrity failure".into());
        }
        db.prepare("SELECT seq FROM events LIMIT 1")?;
    }
    stage.persist_noclobber(target)?;
    Ok(())
}

pub fn merge(db: &mut Connection, manifest: &Path, password: &str) -> Result<Value> {
    let temp = tempfile::tempdir()?;
    let path = temp.path().join("peer.sqlite");
    restore(manifest, &path, password)?;
    drop(gewu_storage::open(&path)?);
    gewu_storage::replica::merge(db, &path)
}
