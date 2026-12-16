//! Local learning history. Each completed attempt has one stable, immutable ID.
#[cfg(feature = "server")]
pub use gewu_identity as devices;
use rusqlite::{Connection, OptionalExtension, params};
use std::path::Path;
pub use uuid::Uuid;
pub type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;

#[derive(Debug, PartialEq, Eq, Clone)]
#[cfg_attr(
    any(feature = "server", feature = "sync"),
    derive(serde::Serialize, serde::Deserialize),
    serde(deny_unknown_fields)
)]
pub struct Attempt {
    pub id: String,
    pub earned: u32,
    pub possible: u32,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Summary {
    pub attempts: u64,
    pub earned: u64,
    pub possible: u64,
}

pub struct History(Connection);

impl History {
    pub fn open(path: impl AsRef<Path>) -> Result<Self> {
        Ok(Self(gewu_storage::progress(path)?))
    }

    pub fn merge(&mut self, book: Uuid, items: &[Attempt]) -> Result<()> {
        let book = book.to_string();
        let tx = self
            .0
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        for item in items {
            Self::insert_score(&tx, &book, item)?;
        }
        tx.commit()?;
        Ok(())
    }
    fn insert_score(tx: &Connection, book: &str, item: &Attempt) -> Result<bool> {
        if Uuid::parse_str(&item.id)?.to_string() != item.id
            || item.possible == 0
            || item.earned > item.possible
        {
            return Err("invalid attempt".into());
        }
        let prior = tx
            .query_row(
                "SELECT earned,possible FROM attempts WHERE book=? AND id=?",
                params![book, item.id],
                |row| Ok((row.get::<_, u32>(0)?, row.get::<_, u32>(1)?)),
            )
            .optional()?;
        match prior {
            Some(pair) if pair != (item.earned, item.possible) => {
                return Err("conflicting scores for the same attempt".into());
            }
            Some(_) => return Ok(false),
            None => {
                tx.execute(
                    "INSERT INTO attempts VALUES(?,?,?,?)",
                    params![book, item.id, item.earned, item.possible],
                )?;
            }
        }
        Ok(true)
    }

    /// Score a locally graded question. Retry the same logical action with
    /// the same request ID. Never infer an answer from the score.
    pub fn record_question(
        &mut self,
        book: Uuid,
        question: Uuid,
        request: Uuid,
        correct: bool,
    ) -> Result<()> {
        let tx = self
            .0
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let book = book.to_string();
        let question = question.to_string();
        let id = request.to_string();
        let inserted = Self::insert_score(
            &tx,
            &book,
            &Attempt {
                id: id.clone(),
                earned: correct.into(),
                possible: 1,
            },
        )?;
        if inserted {
            gewu_storage::track_question(&tx, &book, &id, &question)?;
        } else if !tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM progress_questions WHERE book=? AND id=? AND question=?)",
            params![book, id, question],
            |r| r.get::<_, bool>(0),
        )? {
            return Err("event already used for a different attempt".into());
        }
        tx.commit()?;
        Ok(())
    }

    /// Review IDs only. The device must already have the corresponding
    /// questions or ask the user for separate permission to acquire them.
    pub fn review(&self, book: Uuid) -> Result<Vec<Uuid>> {
        gewu_storage::review_status(&self.0, Some(&book.to_string()))?
            .into_iter()
            .filter(|(_, wrong)| *wrong)
            .map(|(id, _)| Ok(id.parse()?))
            .collect()
    }

    pub fn summary(&self, book: Option<Uuid>) -> Result<Summary> {
        Ok(self.0.query_row(
            "SELECT count(*),coalesce(sum(earned),0),coalesce(sum(possible),0)
            FROM attempts WHERE ?1 IS NULL OR book=?1",
            [book.map(|b| b.to_string())],
            |r| {
                Ok(Summary {
                    attempts: r.get(0)?,
                    earned: r.get(1)?,
                    possible: r.get(2)?,
                })
            },
        )?)
    }
}

#[cfg(any(feature = "sync", feature = "server"))]
pub mod v3;
#[cfg(any(feature = "sync", feature = "server"))]
pub mod transfer {
    use super::*;
    pub const LIMIT: usize = 128;
    #[derive(serde::Serialize, serde::Deserialize)]
    #[serde(deny_unknown_fields)]
    pub struct Batch {
        pub book: String,
        pub after: Option<String>,
        pub items: Vec<Attempt>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        pub buckets: Option<u16>,
    }
    impl History {
        // UUID prefixes partition the immutable set. Recompute on each pass so
        // restoring an older snapshot cannot leave a cursor ahead of the data.
        pub fn fingerprints(&self, book: Uuid) -> Result<Vec<String>> {
            use sha2::{Digest, Sha256};
            let mut digests = vec![Sha256::new(); 16];
            let mut stmt = self
                .0
                .prepare("SELECT id,earned,possible FROM attempts WHERE book=? ORDER BY id")?;
            let mut rows = stmt.query([book.to_string()])?;
            while let Some(row) = rows.next()? {
                let id: String = row.get(0)?;
                let digest = &mut digests[usize::from(Uuid::parse_str(&id)?.as_bytes()[0] >> 4)];
                digest.update(id);
                digest.update(row.get::<_, u32>(1)?.to_be_bytes());
                digest.update(row.get::<_, u32>(2)?.to_be_bytes());
            }
            Ok(digests
                .into_iter()
                .map(|d| format!("{:x}", d.finalize()))
                .collect())
        }
        fn page(&self, book: Uuid, after: Option<&str>, mask: u16) -> Result<Vec<Attempt>> {
            let mut stmt = self.0.prepare(
                "SELECT id,earned,possible FROM attempts WHERE book=? AND id>? AND ((1 << (instr('0123456789abcdef',substr(id,1,1))-1)) & ?) != 0 ORDER BY id LIMIT ?",
            )?;
            let rows = stmt.query_map(
                params![book.to_string(), after.unwrap_or(""), mask, LIMIT],
                |r| {
                    Ok(Attempt {
                        id: r.get(0)?,
                        earned: r.get(1)?,
                        possible: r.get(2)?,
                    })
                },
            )?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        }

        #[cfg(feature = "server")]
        pub fn exchange(&mut self, batch: Batch) -> Result<Vec<Attempt>> {
            let book = Uuid::parse_str(&batch.book)?;
            if batch.items.len() > LIMIT {
                return Err("oversize batch".into());
            }
            if let Some(cursor) = &batch.after {
                Uuid::parse_str(cursor)?;
            }
            if !batch.items.is_empty() {
                self.merge(book, &batch.items)?;
                return Ok(vec![]);
            }
            self.page(
                book,
                batch.after.as_deref(),
                batch.buckets.unwrap_or(u16::MAX),
            )
        }

        #[cfg(feature = "sync")]
        pub async fn sync(&mut self, book: Uuid, url: &str, token: &str) -> Result<()> {
            let endpoint = reqwest::Url::parse(url)?;
            if !(endpoint.scheme() == "https"
                || (endpoint.scheme() == "http"
                    && matches!(endpoint.host_str(), Some("127.0.0.1" | "[::1]"))))
            {
                return Err("HTTPS required outside loopback".into());
            }
            if token.len() < 32 {
                return Err("invalid token".into());
            }
            let client = reqwest::Client::builder()
                .timeout(std::time::Duration::from_secs(30))
                .redirect(reqwest::redirect::Policy::none())
                .build()?;
            if endpoint.path().ends_with("/v3/progress") {
                return self.sync_questions(book, client, endpoint, token).await;
            }
            let buckets = if endpoint.path().ends_with("/v2/progress") {
                let mut manifest = endpoint.clone();
                manifest.set_path(&format!("{}/manifest", endpoint.path()));
                let response = client
                    .post(manifest)
                    .bearer_auth(token)
                    .json(&book.to_string())
                    .send()
                    .await?;
                if response.status() != 200 {
                    return Err(format!("manifest failed: {}", response.status()).into());
                }
                let remote: Vec<String> = response.json().await?;
                if remote.len() != 16 {
                    return Err("invalid manifest".into());
                }
                let local = self.fingerprints(book)?;
                let mut mask = 0u16;
                for (i, (a, b)) in remote.iter().zip(local).enumerate() {
                    if *a != b {
                        mask |= 1 << i
                    }
                }
                if mask == 0 {
                    return Ok(());
                }
                Some(mask)
            } else {
                None
            };
            let send = |items, after| {
                client
                    .post(endpoint.clone())
                    .bearer_auth(token)
                    .json(&Batch {
                        book: book.to_string(),
                        after,
                        items,
                        buckets,
                    })
            };
            // Replay immutable attempts. Interrupted transfers can restart at the beginning.
            let mut after = None;
            loop {
                let items = self.page(book, after.as_deref(), buckets.unwrap_or(u16::MAX))?;
                let Some(last) = items.last() else { break };
                after = Some(last.id.clone());
                let response = send(items, None).send().await?;
                if response.status() != 200 {
                    return Err(format!("upload failed: {}", response.status()).into());
                }
            }
            after = None;
            loop {
                let response = send(vec![], after.clone()).send().await?;
                if response.status() != 200 {
                    return Err(format!("download failed: {}", response.status()).into());
                }
                let items: Vec<Attempt> = response.json().await?;
                if items.len() > LIMIT
                    || items.windows(2).any(|w| w[0].id >= w[1].id)
                    || items.first().is_some_and(|i| Some(&i.id) <= after.as_ref())
                {
                    return Err("invalid page".into());
                }
                self.merge(book, &items)?;
                if items.len() < LIMIT {
                    break;
                }
                after = items.last().map(|i| i.id.clone());
            }
            Ok(())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn attempt(earned: u32) -> Attempt {
        Attempt {
            id: Uuid::new_v4().to_string(),
            earned,
            possible: 10,
        }
    }
    #[test]
    fn retry_and_totals() -> Result<()> {
        let mut h = History::open(":memory:")?;
        let b = Uuid::new_v4();
        let a = attempt(3);
        h.merge(b, &[a.clone(), a])?;
        h.merge(Uuid::new_v4(), &[attempt(9)])?;
        assert_eq!(
            h.summary(Some(b))?,
            Summary {
                attempts: 1,
                earned: 3,
                possible: 10
            }
        );
        assert_eq!(
            h.summary(None)?,
            Summary {
                attempts: 2,
                earned: 12,
                possible: 20
            }
        );
        Ok(())
    }
    #[test]
    fn rollback_conflict_and_invalid_score() -> Result<()> {
        let mut h = History::open(":memory:")?;
        let b = Uuid::new_v4();
        let mut a = attempt(4);
        h.merge(b, &[a.clone()])?;
        a.earned = 6;
        assert!(h.merge(b, &[attempt(2), a]).is_err());
        assert!(h.merge(b, &[attempt(11)]).is_err());
        assert_eq!(h.summary(None)?.earned, 4);
        Ok(())
    }
    #[test]
    fn legacy_scores_survive_reopen_and_replay() -> Result<()> {
        let book = Uuid::new_v4();
        let path = std::env::temp_dir().join(format!("gewu-legacy-{book}.sqlite"));
        let original = attempt(2);
        {
            let db = Connection::open(&path)?;
            db.execute_batch("CREATE TABLE attempts(
                book TEXT NOT NULL,id TEXT NOT NULL,earned INTEGER NOT NULL,possible INTEGER NOT NULL,
                PRIMARY KEY(book,id)) WITHOUT ROWID; PRAGMA user_version=2;")?;
            db.execute(
                "INSERT INTO attempts VALUES(?,?,2,10)",
                params![book.to_string(), original.id],
            )?;
        }
        let question = Uuid::new_v4();
        let request = Uuid::new_v4();
        {
            let mut h = History::open(&path)?;
            h.merge(book, &[original])?;
            assert_eq!(h.summary(None)?.earned, 2);
            assert!(h.review(book)?.is_empty());
            h.record_question(book, question, request, false)?;
        }
        {
            let mut h = History::open(&path)?;
            h.record_question(book, question, request, false)?;
            assert!(h.record_question(book, question, request, true).is_err());
            assert!(
                h.record_question(book, Uuid::new_v4(), request, false)
                    .is_err()
            );
            assert_eq!(h.summary(None)?.attempts, 2);
            assert_eq!(h.review(book)?, [question]);
            assert_eq!(
                h.0.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))?,
                2
            );
        }
        std::fs::remove_file(path)?;
        Ok(())
    }
}
