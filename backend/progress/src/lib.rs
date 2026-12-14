//! Local learning history. Each completed attempt has one stable, immutable ID.
use rusqlite::{Connection, OptionalExtension, params};
use std::{path::Path, time::Duration};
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
        let db = Connection::open(path)?;
        db.busy_timeout(Duration::from_secs(5))?;
        db.execute_batch(
            "PRAGMA journal_mode=WAL;
          CREATE TABLE IF NOT EXISTS attempts(
            book TEXT NOT NULL, id TEXT NOT NULL, earned INTEGER NOT NULL,
            possible INTEGER NOT NULL, PRIMARY KEY(book,id)
          ) WITHOUT ROWID;",
        )?;
        Ok(Self(db))
    }

    pub fn merge(&mut self, book: Uuid, items: &[Attempt]) -> Result<()> {
        let book = book.to_string();
        let tx = self
            .0
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        for item in items {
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
                Some(_) => {}
                None => {
                    tx.execute(
                        "INSERT INTO attempts VALUES(?,?,?,?)",
                        params![book, item.id, item.earned, item.possible],
                    )?;
                }
            }
        }
        tx.commit()?;
        Ok(())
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
pub mod transfer {
    use super::*;
    pub const LIMIT: usize = 128;
    #[derive(serde::Serialize, serde::Deserialize)]
    #[serde(deny_unknown_fields)]
    pub struct Batch {
        pub book: String,
        pub after: Option<String>,
        pub items: Vec<Attempt>,
    }
    impl History {
        fn page(&self, book: Uuid, after: Option<&str>) -> Result<Vec<Attempt>> {
            let mut stmt = self.0.prepare(
                "SELECT id,earned,possible FROM attempts WHERE book=? AND id>? ORDER BY id LIMIT ?",
            )?;
            let rows =
                stmt.query_map(params![book.to_string(), after.unwrap_or(""), LIMIT], |r| {
                    Ok(Attempt {
                        id: r.get(0)?,
                        earned: r.get(1)?,
                        possible: r.get(2)?,
                    })
                })?;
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
            self.page(book, batch.after.as_deref())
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
                .timeout(Duration::from_secs(30))
                .redirect(reqwest::redirect::Policy::none())
                .build()?;
            let send = |items, after| {
                client
                    .post(endpoint.clone())
                    .bearer_auth(token)
                    .json(&Batch {
                        book: book.to_string(),
                        after,
                        items,
                    })
            };
            // Replay immutable attempts. Interrupted transfers can restart at the beginning.
            let mut after = None;
            loop {
                let items = self.page(book, after.as_deref())?;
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
}
