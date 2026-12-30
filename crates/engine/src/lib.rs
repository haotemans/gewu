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
#[cfg(feature = "ai")]
mod orchestrator;
#[cfg(feature = "backup")]
pub use gewu_backup as backup;
pub use gewu_context::{Context, Selection};
pub use gewu_studio::adaptive;
mod guide;
pub mod layout;
mod learning_adjustment;
mod library;
mod memory;
mod recovery;
pub use library::Settings;
pub use recovery::Checkpoint;
mod read;
pub mod read_tools;
mod reader;
mod reading_note;
pub use reading_note::ReadingNote;
mod research_note;
mod study;
pub use gewu_research::{local_tool, office::OfficeToolsUnavailable};
pub use reader::{
    OfficeCache, OfficeRange, OfficeSource, PageRange, PdfToolsUnavailable, PrintRequest,
};
pub use research_note::ResearchReviewCursor;
pub use study::StudyDocument;
mod write;

pub use gewu_document::{Change, Content, Document};
pub use gewu_permission::Policy;
#[derive(Serialize, Deserialize, Debug)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
pub enum Command {
    SaveReadingNote {
        plan: ReadingNote,
        approval_digest: String,
    },
    CreateStudyPack {
        book: Uuid,
        sources: Vec<Selection>,
    },
    SetStudyChecks {
        book: Uuid,
        id: Uuid,
        revision: i64,
        checked: Vec<usize>,
    },
    CreateGuide {
        book: Uuid,
        source: Selection,
    },
    PublishResearchNote {
        book: Uuid,
        chat: Uuid,
        title: String,
        approval_digest: String,
    },
    ReviewActivity {
        draft: Uuid,
        approve: bool,
    },
    ApproveRevisedActivity {
        draft: Uuid,
        explanation: String,
    },
    CreateActivity {
        activity: adaptive::Activity,
    },
    ApplyLearningAdjustment {
        book: Uuid,
        expected: Uuid,
        digest: String,
    },
    SetLearningGoal {
        book: Uuid,
        goal: String,
        expected: Option<Uuid>,
    },
    ClearLearningGoal {
        book: Uuid,
        expected: Uuid,
    },
    RestoreLearningPlan {
        book: Uuid,
        expected: Uuid,
        revision: Uuid,
    },
    Submit {
        activity: Uuid,
        reply: Value,
    },
    ForgetMemory {
        book: Uuid,
        name: String,
        version: String,
    },
    Remember {
        book: Uuid,
        name: String,
        body: Option<String>,
    },
    Embed {
        item: Selection,
        model: String,
        vector: Vec<f64>,
    },
    Configure {
        book: Option<Uuid>,
        config: Settings,
    },
    Annotate {
        id: Uuid,
        rev: i64,
        part: usize,
        quote: String,
        comment: String,
    },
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
    pub fn merge_snapshot(&mut self, manifest: &Path, password: &str) -> Result<Value> {
        backup::incremental::merge(&mut self.db, manifest, password)
    }
    #[cfg(feature = "backup")]
    pub fn incremental(&self, dir: &Path, password: &str) -> Result<Value> {
        backup::incremental::save(&self.db, dir, password)
    }
    #[cfg(feature = "backup")]
    pub fn backup(&self, target: impl AsRef<Path>, password: &str) -> Result<()> {
        backup::backup(&self.db, target, password)
    }
    pub fn run(&mut self, req: Request) -> Result<Value> {
        self.execute(req, |_| Ok(()))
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
            |db| gewu_storage::files::insert(db, bytes, &digest(bytes), bytes.len() as u64),
        )
    }
    pub fn import_path(
        &mut self,
        request: Uuid,
        id: Uuid,
        book: Uuid,
        title: String,
        path: &Path,
    ) -> Result<Value> {
        use std::io::Seek;
        if title.to_ascii_lowercase().ends_with(".md") {
            return self.import(request, id, book, title, &std::fs::read(path)?);
        }
        let mut file = std::fs::File::open(path)?;
        if !file.metadata()?.is_file() {
            return Err("regular file required".into());
        }
        let (digest, len) = gewu_storage::files::transfer(&mut file, std::io::sink())?;
        file.rewind()?;
        let change = Change::Create {
            id,
            book,
            title,
            content: Content::File {
                digest: digest.clone(),
            },
        };
        self.execute(
            Request {
                request,
                command: Command::Apply { change },
            },
            |db| gewu_storage::files::insert(db, file, &digest, len),
        )
    }
    pub fn export_to(&self, id: Uuid, dest: impl std::io::Write) -> Result<()> {
        gewu_storage::files::export_document(&self.db, id, None, dest)
    }
    fn execute(
        &mut self,
        req: Request,
        prepare: impl FnOnce(&Connection) -> Result<()>,
    ) -> Result<Value> {
        let key = req.request.to_string();
        let hash = digest(&serde_json::to_vec(&req.command)?);
        gewu_storage::record(&mut self.db, &key, &hash, |tx| {
            prepare(tx)?;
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
