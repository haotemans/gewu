//! Typed workspace commands shared by embedded, CLI, and optional HTTP hosts.
use gewu_core::PdfCitation;
pub use gewu_storage::Result;
#[cfg(any(feature = "sync", feature = "server", feature = "ai"))]
use rusqlite::TransactionBehavior;
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::path::Path;
pub use uuid::Uuid;
#[cfg(feature = "ai")]
pub mod ai;
#[cfg(feature = "backup")]
pub use gewu_backup as backup;
mod read;
mod write;

pub use gewu_document::{Change, Content, Document};
pub use gewu_permission::Policy;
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

use gewu_storage::document;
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
        Ok(Self {
            db: gewu_storage::open(path)?,
        })
    }
    #[cfg(feature = "backup")]
    pub fn backup(&self, target: impl AsRef<Path>, password: &str) -> Result<()> {
        backup::backup(&self.db, target, password)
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
        gewu_storage::record(&mut self.db, &key, &hash, |tx| {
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
            let (actor, mut result) = write::dispatch(tx, req.request, req.command)?;
            result["op"] = json!(op);
            Ok((actor, result))
        })
    }
}
pub use read::Query;
#[cfg(any(feature = "server", feature = "sync"))]
pub mod collection;
#[cfg(any(feature = "sync", feature = "server"))]
pub mod links;
#[cfg(feature = "sync")]
mod sync;
