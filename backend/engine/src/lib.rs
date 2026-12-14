//! Typed workspace commands shared by embedded, CLI, and optional HTTP hosts.
use gewu_core::{PdfCitation, PdfSelection};
pub use gewu_progress::Result;
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{path::Path, time::Duration};
pub use uuid::Uuid;
#[cfg(feature = "ai")]
pub mod ai;
#[cfg(feature = "backup")]
pub mod backup;
mod read;
mod write;

#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Content {
    Book,
    Note {
        text: String,
    },
    File {
        digest: String,
    },
    Quiz {
        question: String,
        choices: Vec<String>,
        answer: usize,
        explanation: String,
        source: Uuid,
        source_rev: i64,
    },
    Chat {
        prompt: String,
        response: String,
    },
}
#[derive(Clone, Serialize, Deserialize, Debug)]
pub struct Document {
    pub id: Uuid,
    pub book: Uuid,
    pub rev: i64,
    pub title: String,
    pub archived: bool,
    pub content: Content,
}
#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
pub enum Change {
    Create {
        id: Uuid,
        book: Uuid,
        title: String,
        content: Content,
    },
    Edit {
        id: Uuid,
        rev: i64,
        text: String,
    },
    Rename {
        id: Uuid,
        rev: i64,
        title: String,
    },
    Archive {
        id: Uuid,
        rev: i64,
        archived: bool,
    },
    Move {
        id: Uuid,
        rev: i64,
        book: Uuid,
    },
    Restore {
        id: Uuid,
        rev: i64,
        version: i64,
    },
    Cite {
        id: Uuid,
        rev: i64,
        source: Uuid,
        selection: PdfSelection,
    },
}
impl Change {
    fn id(&self) -> Uuid {
        use Change::*;
        match self {
            Create { id, .. }
            | Edit { id, .. }
            | Rename { id, .. }
            | Archive { id, .. }
            | Move { id, .. }
            | Restore { id, .. }
            | Cite { id, .. } => *id,
        }
    }
}
#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Debug)]
#[serde(rename_all = "snake_case")]
pub enum Policy {
    Manual,
    Assisted,
    Autonomous,
}
#[derive(Serialize, Deserialize, Debug)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
pub enum Command {
    Apply {
        change: Change,
    },
    Merge {
        id: Uuid,
        base: i64,
        text: String,
    },
    Policy {
        book: Uuid,
        mode: Policy,
    },
    Propose {
        book: Uuid,
        change: Change,
        reason: String,
    },
    Resolve {
        proposal: Uuid,
        text: String,
    },
    Review {
        proposal: Uuid,
        approve: bool,
    },
    Answer {
        quiz: Uuid,
        choice: usize,
    },
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    pub request: Uuid,
    pub command: Command,
}
pub struct Engine {
    db: Connection,
}

pub(crate) fn document(db: &Connection, id: Uuid, version: Option<i64>) -> Result<Document> {
    let s:String=db.query_row("SELECT data FROM versions WHERE id=?1 AND (?2 IS NULL OR rev=?2) ORDER BY rev DESC LIMIT 1",params![id.to_string(),version],|r|r.get(0))?;
    Ok(serde_json::from_str(&s)?)
}
fn active_book(db: &Connection, id: Uuid) -> Result<()> {
    let b = document(db, id, None)?;
    if b.archived || !matches!(b.content, Content::Book) {
        return Err("expected active notebook".into());
    }
    Ok(())
}
pub(crate) fn digest(data: &[u8]) -> String {
    format!("{:x}", Sha256::digest(data))
}
impl Engine {
    pub fn open(path: impl AsRef<Path>) -> Result<Self> {
        let path = path.as_ref();
        if path == Path::new(":memory:") || path.as_os_str().is_empty() {
            return Err("persistent workspace path required".into());
        }
        drop(gewu_progress::History::open(path)?);
        let db = Connection::open(path)?;
        db.busy_timeout(Duration::from_secs(5))?;
        db.execute_batch(include_str!("schema.sql"))?;
        Ok(Self { db })
    }
    pub fn run(&mut self, req: Request) -> Result<Value> {
        self.execute(req, None)
    }
    pub fn import(
        &mut self,
        request: Uuid,
        id: Uuid,
        book: Uuid,
        title: String,
        bytes: &[u8],
    ) -> Result<Value> {
        if title.to_ascii_lowercase().ends_with(".md") {
            let text = std::str::from_utf8(bytes)?.to_owned();
            return self.run(Request {
                request,
                command: Command::Apply {
                    change: Change::Create {
                        id,
                        book,
                        title,
                        content: Content::Note { text },
                    },
                },
            });
        }
        let change = Change::Create {
            id,
            book,
            title,
            content: Content::File {
                digest: digest(bytes),
            },
        };
        self.execute(
            Request {
                request,
                command: Command::Apply { change },
            },
            Some(bytes),
        )
    }
    fn execute(&mut self, req: Request, file: Option<&[u8]>) -> Result<Value> {
        let key = req.request.to_string();
        let hash = digest(&serde_json::to_vec(&req.command)?);
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let prev = tx
            .query_row(
                "SELECT hash,result FROM events WHERE request=?",
                [&key],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
            )
            .optional()?;
        if let Some((h, res)) = prev {
            if hash != h {
                return Err("request ID already used for different operation".into());
            }
            return Ok(serde_json::from_str(&res)?);
        }
        if tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM jobs WHERE id=?)",
            [&key],
            |r| r.get::<_, bool>(0),
        )? {
            return Err("request reserved for AI job".into());
        }
        if let Some(bytes) = file {
            tx.execute(
                "INSERT OR IGNORE INTO blobs VALUES(?,?)",
                params![digest(bytes), bytes],
            )?;
        }
        let payload = serde_json::to_value(&req.command)?;
        let op = payload["change"]["op"]
            .as_str()
            .or_else(|| payload["op"].as_str())
            .unwrap_or("unknown");
        let (actor, mut result) = write::dispatch(&tx, req.request, req.command)?;
        result["op"] = json!(op);
        tx.execute(
            "INSERT INTO events(request,hash,actor,result) VALUES(?,?,?,?)",
            params![key, hash, actor, result.to_string()],
        )?;
        tx.commit()?;
        Ok(result)
    }
}
pub use read::Query;
#[cfg(any(feature = "server", feature = "sync"))]
pub mod collection;
#[cfg(any(feature = "sync", feature = "server"))]
pub mod links;
#[cfg(feature = "sync")]
mod sync;
