//! Pure authorization decisions. The caller looks up both books in the same transaction.
use gewu_document::{Change, Content};
use serde::{Deserialize, Serialize};
use uuid::Uuid;
#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Debug)]
#[serde(rename_all = "snake_case")]
pub enum Policy {
    Manual,
    Assisted,
    Autonomous,
}

impl Policy {
    pub fn allows_auto(self, book: Uuid, change: &Change, destination: Option<Policy>) -> bool {
        match change {
            Change::Create {
                book: target,
                content: Content::Note { .. } | Content::Quiz { .. },
                ..
            } => book == *target && self != Self::Manual,
            Change::Create {
                book: target,
                content: Content::Chat { .. },
                ..
            } => book == *target && self == Self::Autonomous,
            Change::Move { book: target, .. } => {
                self == Self::Autonomous
                    && (book == *target || destination == Some(Self::Autonomous))
            }
            Change::Rename { .. } | Change::Archive { .. } | Change::Edit { .. } => {
                self == Self::Autonomous
            }
            _ => false,
        }
    }
}
