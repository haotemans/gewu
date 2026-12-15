use gewu_core::PdfSelection;
use serde::{Deserialize, Serialize};
use uuid::Uuid;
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
    /// Restore only the Markdown body; keep the current title and location.
    RestoreNote {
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
    pub fn id(&self) -> Uuid {
        use Change::*;
        match self {
            Create { id, .. }
            | Edit { id, .. }
            | Rename { id, .. }
            | Archive { id, .. }
            | Move { id, .. }
            | Restore { id, .. }
            | RestoreNote { id, .. }
            | Cite { id, .. } => *id,
        }
    }
}
