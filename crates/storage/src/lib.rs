//! SQLite setup shared by the progress-only client and the full workspace.
mod questions;
pub use questions::{MAX_PARENTS, review_status, track_question};
#[cfg(feature = "workspace")]
pub use questions::{QuestionGrade, strip_question_tips_from_snapshot, track_graded_question};
use rusqlite::Connection;
use std::{path::Path, time::Duration};
#[cfg(feature = "workspace")]
mod workspace;
#[cfg(feature = "workspace")]
pub use workspace::*;
pub type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;

fn connect(path: impl AsRef<Path>) -> Result<Connection> {
    let db = Connection::open(path)?;
    db.busy_timeout(Duration::from_secs(5))?;
    if db.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name IN ('devices','owner'))",
        [],
        |r| r.get::<_, bool>(0),
    )? {
        return Err("device registry cannot be a workspace".into());
    }
    validate_version(&db)?;
    db.execute_batch("PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;")?;
    Ok(db)
}

pub fn validate_version(db: &Connection) -> Result<()> {
    let version: i64 = db.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    if !(0..=2).contains(&version) {
        return Err(format!("unsupported database version {version}").into());
    }
    Ok(())
}

const ATTEMPTS: &str = "CREATE TABLE IF NOT EXISTS attempts(
            book TEXT NOT NULL, id TEXT NOT NULL, earned INTEGER NOT NULL,
            possible INTEGER NOT NULL, PRIMARY KEY(book,id)
          ) WITHOUT ROWID;
          CREATE TABLE IF NOT EXISTS progress_questions(
            book TEXT NOT NULL, id TEXT NOT NULL, question TEXT NOT NULL,
            clock INTEGER NOT NULL CHECK(clock > 0), PRIMARY KEY(book,id),
            FOREIGN KEY(book,id) REFERENCES attempts(book,id)
          ) WITHOUT ROWID;
          CREATE INDEX IF NOT EXISTS progress_timeline ON progress_questions(book,question,clock DESC,id);
          CREATE INDEX IF NOT EXISTS progress_pages ON progress_questions(book,clock,id);
          CREATE TABLE IF NOT EXISTS progress_edges(
            book TEXT NOT NULL, id TEXT NOT NULL, parent TEXT NOT NULL, PRIMARY KEY(book,id,parent),
            FOREIGN KEY(book,id) REFERENCES progress_questions(book,id),
            FOREIGN KEY(book,parent) REFERENCES progress_questions(book,id)
          ) WITHOUT ROWID;
          CREATE INDEX IF NOT EXISTS progress_children ON progress_edges(book,parent);";

pub fn progress(path: impl AsRef<Path>) -> Result<Connection> {
    let mut db = connect(path)?;
    db.execute_batch(ATTEMPTS)?;
    if !questions::tips_ready(&db)? {
        let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        questions::init_tips(&tx, false)?;
        tx.commit()?;
    }
    Ok(db)
}

#[cfg(feature = "workspace")]
mod knowledge;
#[cfg(feature = "workspace")]
pub use knowledge::references_for;

#[cfg(feature = "workspace")]
pub mod views;

#[cfg(feature = "workspace")]
pub mod replica;

#[cfg(feature = "workspace")]
pub mod files;
