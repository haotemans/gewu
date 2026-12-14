//! One owner per self-hosted registry. Never place the registry in the workspace.
use super::*;
use sha2::{Digest, Sha256};

pub fn issue(path: &Path, device: &str, scope: &str) -> Result<String> {
    if device.trim().is_empty() || device.len() > 128 || !matches!(scope, "progress" | "workspace")
    {
        return Err("invalid device or scope".into());
    }
    let db = Connection::open(path)?;
    if db.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name IN ('events','attempts'))",
        [],
        |r| r.get::<_, bool>(0),
    )? {
        return Err("use a separate device registry".into());
    }
    db.execute_batch("CREATE TABLE IF NOT EXISTS devices(name TEXT,scope TEXT,digest BLOB NOT NULL UNIQUE,PRIMARY KEY(name,scope))")?;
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
