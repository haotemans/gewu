//! One owner per self-hosted registry. Never place the registry in the workspace.
pub type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;
use rusqlite::{Connection, params};
use sha2::{Digest, Sha256};
use std::path::Path;
use uuid::Uuid;

pub fn issue(path: &Path, device: &str, scope: &str) -> Result<String> {
    if device.trim().is_empty() || device.len() > 128 || !matches!(scope, "progress" | "workspace")
    {
        return Err("invalid device or scope".into());
    }
    let db = registry(path)?;
    mint(&db, device, scope)
}
fn registry(path: &Path) -> Result<Connection> {
    let db = Connection::open(path)?;
    if db.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name IN ('events','attempts'))",
        [],
        |r| r.get::<_, bool>(0),
    )? {
        return Err("use a separate device registry".into());
    }
    db.execute_batch("CREATE TABLE IF NOT EXISTS devices(name TEXT,scope TEXT,digest BLOB NOT NULL UNIQUE,PRIMARY KEY(name,scope))")?;
    db.execute_batch("CREATE TABLE IF NOT EXISTS owner(singleton INTEGER PRIMARY KEY CHECK(singleton=1),account TEXT NOT NULL,hash TEXT NOT NULL,failures INTEGER DEFAULT 0,locked_until INTEGER DEFAULT 0)")?;
    Ok(db)
}
fn mint(db: &Connection, device: &str, scope: &str) -> Result<String> {
    let token = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
    db.execute("INSERT INTO devices VALUES(?,?,?) ON CONFLICT(name,scope) DO UPDATE SET digest=excluded.digest",params![device,scope,Sha256::digest(token.as_bytes()).as_slice()])?;
    Ok(token)
}
pub fn revoke(path: &Path, device: &str) -> Result<()> {
    let db = Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    if db.execute("DELETE FROM devices WHERE name=?", [device])? == 0 {
        return Err("unknown device".into());
    }
    Ok(())
}
pub fn allowed(path: &Path, header: &[u8], scope: &str) -> bool {
    let Some(token) = header.strip_prefix(b"Bearer ") else {
        return false;
    };
    if token.len() != 64 {
        return false;
    }
    Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
        .and_then(|db| {
            db.query_row(
                "SELECT EXISTS(SELECT 1 FROM devices WHERE digest=? AND scope=?)",
                params![Sha256::digest(token).as_slice(), scope],
                |r| r.get(0),
            )
        })
        .unwrap_or(false)
}
use argon2::{Argon2, PasswordHash, PasswordHasher, PasswordVerifier, password_hash::SaltString};
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Login {
    account: String,
    password: String,
    device: String,
}
/// Local owner initialization only. Rotating the password invalidates all devices.
pub fn setup(path: &Path, account: &str, password: &str) -> Result<()> {
    if account.trim().is_empty()
        || account.len() > 128
        || password.chars().count() < 12
        || password.len() > 1024
    {
        return Err("invalid owner name or password length".into());
    }
    let salt =
        SaltString::encode_b64(Uuid::new_v4().as_bytes()).map_err(|_| "salt generation failed")?;
    let hash = Argon2::default()
        .hash_password(password.as_bytes(), &salt)
        .map_err(|_| "password hashing failed")?
        .to_string();
    let mut db = registry(path)?;
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let rotating = tx.query_row("SELECT EXISTS(SELECT 1 FROM owner)", [], |r| {
        r.get::<_, bool>(0)
    })?;
    tx.execute("INSERT INTO owner(singleton,account,hash) VALUES(1,?,?) ON CONFLICT(singleton) DO UPDATE SET hash=excluded.hash,failures=0,locked_until=0 WHERE owner.account=excluded.account",params![account,hash])?;
    if tx.changes() != 1 {
        return Err("owner already registered under a different name".into());
    }
    if rotating {
        tx.execute("DELETE FROM devices", [])?;
    }
    tx.commit()?;
    Ok(())
}

fn login(path: &Path, input: Login, scope: &str) -> Result<String> {
    if input.device.trim().is_empty()
        || input.device.len() > 128
        || input.password.len() > 1024
        || input.account.len() > 128
    {
        return Err("invalid session request".into());
    }
    let mut db = Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let (account, hash) = tx.query_row(
        "SELECT account,hash FROM owner WHERE locked_until<=unixepoch()",
        [],
        |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
    )?;
    let parsed = PasswordHash::new(&hash).map_err(|_| "corrupt account")?;
    if Argon2::default()
        .verify_password(input.password.as_bytes(), &parsed)
        .is_err()
        || input.account != account
    {
        tx.execute_batch("UPDATE owner SET failures=(failures+1)%5,locked_until=CASE WHEN failures>=4 THEN unixepoch()+60 ELSE 0 END")?;
        tx.commit()?;
        return Err("login failed".into());
    }
    tx.execute_batch("UPDATE owner SET failures=0,locked_until=0")?;
    let token = mint(&tx, &input.device, scope)?;
    tx.commit()?;
    Ok(token)
}

pub async fn session(
    registry: Option<std::path::PathBuf>,
    input: Login,
    scope: &'static str,
) -> std::result::Result<
    ([(axum::http::header::HeaderName, &'static str); 1], String),
    axum::http::StatusCode,
> {
    use axum::http::StatusCode;
    static SLOT: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);
    let path = registry.ok_or(StatusCode::NOT_FOUND)?;
    let permit = SLOT
        .try_acquire()
        .map_err(|_| StatusCode::TOO_MANY_REQUESTS)?;
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        login(&path, input, scope)
            .map(|s| ([(axum::http::header::CACHE_CONTROL, "no-store")], s))
            .map_err(|_| StatusCode::UNAUTHORIZED)
    })
    .await
    .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn scope_rotation_and_revoke() -> Result<()> {
        let path = std::env::temp_dir().join(Uuid::new_v4().to_string());
        let header = format!("Bearer {}", issue(&path, "laptop", "progress")?);
        let other = format!("Bearer {}", issue(&path, "tablet", "workspace")?);
        assert!(allowed(&path, header.as_bytes(), "progress"));
        assert!(!allowed(&path, header.as_bytes(), "workspace"));
        let rotated = format!("Bearer {}", issue(&path, "laptop", "progress")?);
        assert!(!allowed(&path, header.as_bytes(), "progress"));
        assert!(allowed(&path, rotated.as_bytes(), "progress"));
        revoke(&path, "laptop")?;
        assert!(!allowed(&path, rotated.as_bytes(), "progress"));
        assert!(allowed(&path, other.as_bytes(), "workspace"));
        std::fs::remove_file(path)?;
        Ok(())
    }
}
