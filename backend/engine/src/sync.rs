//! One explicitly selected Markdown body per request. Never propagate deletions.
use super::*;
use reqwest::{Client, Url};

pub(super) async fn post(
    client: &Client,
    url: &Url,
    path: &str,
    token: &str,
    body: Value,
) -> Result<Value> {
    let res = client
        .post(url.join(path)?)
        .bearer_auth(token)
        .json(&body)
        .send()
        .await?;
    if !res.status().is_success() {
        return Err(format!("workspace HTTP {}", res.status()).into());
    }
    Ok(res.json().await?)
}
pub(super) fn connect(server: &str, token: &str) -> Result<(Client, Url)> {
    let url = Url::parse(server)?;
    if !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || url.path() != "/"
        || token.len() != 64
        || !(url.scheme() == "https"
            || (url.scheme() == "http" && matches!(url.host_str(), Some("127.0.0.1" | "[::1]"))))
    {
        return Err("invalid server origin or credential".into());
    }

    let client = Client::builder()
        .timeout(Duration::from_secs(30))
        .redirect(reqwest::redirect::Policy::none())
        .build()?;
    Ok((client, url))
}
impl Engine {
    pub async fn sync_note(&mut self, id: Uuid, server: &str, token: &str) -> Result<Value> {
        let (client, url) = connect(server, token)?;
        let endpoint = url.as_str();
        let remote = post(&client, &url, "v1/note", token, json!(id)).await?;
        let local = self
            .db
            .query_row("SELECT rev FROM heads WHERE id=?", [id.to_string()], |r| {
                r.get::<_, i64>(0)
            })
            .optional()?;
        let remote: Option<Document> = serde_json::from_value(remote)?;
        if local.is_none() && remote.is_none() {
            return Err("note missing on both devices".into());
        }
        let previous = self
            .db
            .query_row(
                "SELECT rev FROM sync_base WHERE endpoint=? AND id=?",
                params![endpoint, id.to_string()],
                |r| r.get::<_, i64>(0),
            )
            .optional()?;
        let mut doc = if let Some(v) = local {
            document(&self.db, id, Some(v))?
        } else {
            if previous.is_some() {
                return Err("local baseline missing".into());
            }
            let d = remote.clone().ok_or("missing remote")?;
            if d.id != id || d.archived || !matches!(d.content, Content::Note { .. }) {
                return Err("invalid remote note".into());
            }
            self.run(Request {
                request: Uuid::new_v4(),
                command: Command::Apply {
                    change: Change::Create {
                        id,
                        book: d.book,
                        title: d.title,
                        content: d.content,
                    },
                },
            })?;
            document(&self.db, id, Some(1))?
        };
        active_book(&self.db, doc.book)?;
        if doc.archived {
            return Err("archived note".into());
        }
        let Content::Note { text: ours } = &doc.content else {
            return Err("Markdown required".into());
        };
        let change = if let Some(other) = remote {
            if other.id != id || other.archived || other.book != doc.book {
                return Err("different scope or archived".into());
            }
            let Content::Note { text: theirs } = other.content else {
                return Err("not a remote note".into());
            };
            if *ours == theirs {
                None
            } else {
                let base = previous.ok_or("different notes with no known common revision")?;
                let ancestor = document(&self.db, id, Some(base))?;
                if ancestor.book != doc.book {
                    return Err("baseline notebook changed".into());
                }
                let Content::Note { text: old } = ancestor.content else {
                    return Err("invalid baseline".into());
                };
                let incoming = digest(theirs.as_bytes());
                let approved:bool=self.db.query_row("SELECT EXISTS(SELECT 1 FROM conflicts WHERE endpoint=? AND id=? AND base=? AND incoming=? AND resolved=?)",params![endpoint,id.to_string(),base,incoming,doc.rev],|r|r.get(0))?;
                let merged = if approved {
                    ours.clone()
                } else {
                    match diffy::merge(&old, ours, &theirs) {
                        Ok(t) => t,
                        Err(_) => {
                            let tx = self
                                .db
                                .transaction_with_behavior(TransactionBehavior::Immediate)?;
                            if document(&tx, id, None)?.rev != doc.rev {
                                return Err("local revision changed".into());
                            }
                            let pending=tx.query_row("SELECT c.proposal FROM conflicts c JOIN proposals p ON p.id=c.proposal WHERE c.endpoint=? AND c.id=? AND c.base=? AND c.incoming=? AND c.local_rev=? AND p.state='pending'",params![endpoint,id.to_string(),base,incoming,doc.rev],|r|r.get::<_,String>(0)).optional()?;
                            if let Some(proposal) = pending {
                                return Ok(json!({"state":"pending","proposal":proposal}));
                            }
                            let key = Uuid::new_v4();
                            let (_, out) = write::dispatch(
                                &tx,
                                key,
                                Command::Merge {
                                    id,
                                    base,
                                    text: theirs,
                                },
                            )?;
                            tx.execute(
                                "INSERT INTO conflicts VALUES(?,?,?,?,?,?,NULL)",
                                params![
                                    key.to_string(),
                                    endpoint,
                                    id.to_string(),
                                    base,
                                    incoming,
                                    doc.rev
                                ],
                            )?;
                            tx.execute("INSERT INTO events(request,hash,actor,result) VALUES(?,'conflict','sync',?)",params![key.to_string(),out.to_string()])?;
                            tx.commit()?;
                            return Ok(out);
                        }
                    }
                };
                if &merged != ours {
                    self.run(Request {
                        request: Uuid::new_v4(),
                        command: Command::Apply {
                            change: Change::Edit {
                                id,
                                rev: doc.rev,
                                text: merged.clone(),
                            },
                        },
                    })?;
                    doc.rev += 1;
                }
                (merged != theirs).then_some(Change::Edit {
                    id,
                    rev: other.rev,
                    text: merged,
                })
            }
        } else {
            if previous.is_some() {
                return Err("remote note disappeared".into());
            }
            Some(Change::Create {
                id,
                book: doc.book,
                title: doc.title,
                content: doc.content,
            })
        };
        if let Some(change) = change {
            post(
                &client,
                &url,
                "v1/run",
                token,
                json!(Request {
                    request: Uuid::new_v4(),
                    command: Command::Apply { change }
                }),
            )
            .await?;
        }
        self.db.execute("INSERT INTO sync_base VALUES(?,?,?) ON CONFLICT(endpoint,id) DO UPDATE SET rev=max(rev,excluded.rev)",params![endpoint,id.to_string(),doc.rev])?;
        Ok(json!({"id":id,"rev":doc.rev,"state":"synced"}))
    }
}
