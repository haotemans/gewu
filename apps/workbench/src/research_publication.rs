//! Native-only, one-shot approval queue. This is not an OS process boundary.
use super::*;
use gewu_engine::ResearchReviewCursor;
use serde_json::Value;
use std::{
    collections::VecDeque,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

const TTL: Duration = Duration::from_secs(300);

struct Entry {
    expires: Instant,
    request: Request,
}

#[derive(Clone, Default)]
pub(super) struct Pending(Arc<Mutex<VecDeque<Entry>>>);

enum Action {
    List {
        book: Uuid,
        after: Option<ResearchReviewCursor>,
    },
    Preview {
        book: Uuid,
        chat: Uuid,
        title: String,
    },
    Confirm {
        token: Uuid,
        approve: bool,
    },
    Discard {
        token: Uuid,
    },
    Sources {
        book: Uuid,
        note: Uuid,
        rev: i64,
        reveal: bool,
    },
}

fn parse(body: Value) -> Result<Action> {
    let book = || serde_json::from_value::<Uuid>(body["book"].clone());
    let token = || serde_json::from_value::<Uuid>(body["token"].clone());
    let exact = |expected: Value, action| {
        if body == expected {
            Ok(action)
        } else {
            Err("unexpected approval fields".into())
        }
    };
    match body["op"].as_str() {
        Some("list") => {
            let book = book()?;
            let after = serde_json::from_value(body["after"].clone())?;
            let expected = if body.get("after").is_some() {
                json!({"op":"list","book":book,"after":after})
            } else {
                json!({"op":"list","book":book})
            };
            exact(expected, Action::List { book, after })
        }
        Some("preview") => {
            let book = book()?;
            let chat = serde_json::from_value(body["chat"].clone())?;
            let title: String = serde_json::from_value(body["title"].clone())?;
            exact(
                json!({"op":"preview","book":book,"chat":chat,"title":title}),
                Action::Preview { book, chat, title },
            )
        }
        Some("confirm") => {
            let token = token()?;
            let approve = body["approve"].as_bool().ok_or("approval required")?;
            exact(
                json!({"op":"confirm","token":token,"approve":approve}),
                Action::Confirm { token, approve },
            )
        }
        Some("discard") => {
            let token = token()?;
            exact(
                json!({"op":"discard","token":token}),
                Action::Discard { token },
            )
        }
        Some("sources") => {
            let book = book()?;
            let note = serde_json::from_value::<Uuid>(body["note"].clone())?;
            let rev = body["rev"]
                .as_i64()
                .filter(|r| *r > 0)
                .ok_or("revision required")?;
            let reveal = body["reveal"].as_bool().ok_or("read mode required")?;
            exact(
                json!({"op":"sources","book":book,"note":note,"rev":rev,"reveal":reveal}),
                Action::Sources {
                    book,
                    note,
                    rev,
                    reveal,
                },
            )
        }
        _ => Err("unknown publication action".into()),
    }
}

impl Pending {
    fn mint(&self, command: Command) -> Result<Uuid> {
        let mut queue = self.0.lock().map_err(|_| "preview queue unavailable")?;
        let now = Instant::now();
        queue.retain(|entry| entry.expires > now);
        if queue.len() >= 16 {
            queue.pop_front();
        }
        let request = Uuid::new_v4();
        queue.push_back(Entry {
            expires: now + TTL,
            request: Request { request, command },
        });
        Ok(request)
    }

    fn take(&self, token: Uuid) -> Result<Request> {
        let mut queue = self.0.lock().map_err(|_| "preview queue unavailable")?;
        let now = Instant::now();
        queue.retain(|entry| entry.expires > now);
        queue
            .iter()
            .position(|entry| entry.request.request == token)
            .and_then(|index| queue.remove(index))
            .map(|entry| entry.request)
            .ok_or_else(|| "unknown, expired or used publication preview".into())
    }

    fn apply(&self, path: &std::path::Path, action: Action) -> Result<Value> {
        Ok(match action {
            Action::List { book, after } => {
                Engine::open(path)?.research_review_candidates(book, after)?
            }
            Action::Preview { book, chat, title } => {
                let preview = Engine::open(path)?.query(Query::ResearchNotePreview {
                    book,
                    chat,
                    title: title.clone(),
                })?;
                let approval_digest = preview["digest"]
                    .as_str()
                    .ok_or("missing preview digest")?
                    .into();
                let token = self.mint(Command::PublishResearchNote {
                    book,
                    chat,
                    title,
                    approval_digest,
                })?;
                json!({"token":token,"note":preview["note"]})
            }
            Action::Confirm {
                token,
                approve: true,
            } => {
                // Consume before authorizing the write, including failed stale previews.
                let request = self.take(token)?;
                Engine::open(path)?.run(request)?
            }
            Action::Confirm { approve: false, .. } => return Err("approval required".into()),
            Action::Discard { token } => {
                self.take(token)?;
                json!({"discarded":true})
            }
            Action::Sources {
                book,
                note,
                rev,
                reveal,
            } => Engine::open(path)?.published_research_sources(book, note, rev, reveal)?,
        })
    }
}

pub(super) async fn route(
    State(app): State<App>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> std::result::Result<impl axum::response::IntoResponse, StatusCode> {
    authorize(&app, &headers)?;
    if headers.contains_key("origin")
        || headers.keys().any(|k| k.as_str().starts_with("sec-fetch-"))
    {
        return Err(StatusCode::FORBIDDEN);
    }
    if !headers.contains_key("x-gewu-session") {
        return Err(StatusCode::PRECONDITION_FAILED);
    }
    let action = parse(body).map_err(|_| StatusCode::BAD_REQUEST)?;
    tokio::task::spawn_blocking(move || app.research_previews.apply(&app.path, action))
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
        .map(|value| {
            (
                [(axum::http::header::CACHE_CONTROL, "no-store")],
                Json(value),
            )
        })
        .map_err(|_| StatusCode::CONFLICT)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn expired_preview_is_removed_and_cannot_be_confirmed() -> Result<()> {
        let queue = Pending::default();
        let token = queue.mint(Command::PublishResearchNote {
            book: Uuid::new_v4(),
            chat: Uuid::new_v4(),
            title: "title".into(),
            approval_digest: "digest".into(),
        })?;
        queue.0.lock().unwrap()[0].expires = Instant::now();
        assert!(queue.take(token).is_err());
        assert!(queue.0.lock().unwrap().is_empty());
        Ok(())
    }
}
