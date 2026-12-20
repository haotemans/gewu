//! One lightweight journal reader for all windows. Only a high-water mark
//! crosses the wire; a slow window can skip intermediate states safely.
use super::*;
use std::{
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::sync::{Semaphore, watch};

#[derive(Clone)]
pub(super) struct Feed {
    pub session: String,
    reader: Arc<Mutex<Engine>>,
    cursor: Arc<watch::Receiver<Option<i64>>>,
}

impl Feed {
    pub fn start(engine: Engine) -> Result<Self> {
        let (tx, cursor) = watch::channel(Some(engine.event_cursor()?));
        let reader = Arc::new(Mutex::new(engine));
        let weak = Arc::downgrade(&reader);
        std::thread::Builder::new()
            .name("gewu-journal".into())
            .spawn(move || {
                let mut swept = std::time::Instant::now();
                while !tx.is_closed() {
                    std::thread::sleep(Duration::from_millis(400));
                    if swept.elapsed() >= Duration::from_secs(60) {
                        if let Some(db) = weak.upgrade()
                            && let Ok(engine) = db.lock()
                            && let Err(err) = engine.recover_jobs()
                        {
                            eprintln!("job recovery: {err}")
                        }
                        swept = std::time::Instant::now();
                    }
                    // Only the router holds a receiver while there are no requests.
                    if tx.receiver_count() <= 1 {
                        continue;
                    }
                    let Some(db) = weak.upgrade() else { break };
                    let latest = db.lock().ok().and_then(|engine| engine.event_cursor().ok());
                    tx.send_if_modified(|last| {
                        if *last == latest {
                            return false;
                        }
                        *last = latest;
                        true
                    });
                }
            })?;
        Ok(Self {
            reader,
            session: Uuid::new_v4().to_string(),
            cursor: Arc::new(cursor),
        })
    }

    // Called on a blocking worker. Reuse the initialized WAL connection
    // without taking a schema write lock for every window refresh.
    pub fn snapshot(&self, args: Value) -> Result<Value> {
        let engine = self
            .reader
            .lock()
            .map_err(|_| "snapshot reader unavailable")?;
        engine.workspace_snapshot(
            serde_json::from_value(args["book"].clone())?,
            args["archived"] == true,
            serde_json::from_value(args["opened"].clone())?,
        )
    }

    pub async fn wait(self, body: Bytes) -> Reply {
        static LIMIT: Semaphore = Semaphore::const_new(32);
        let _permit = LIMIT
            .try_acquire()
            .map_err(|_| StatusCode::TOO_MANY_REQUESTS)?;
        let request: Value = serde_json::from_slice(&body).map_err(|_| StatusCode::BAD_REQUEST)?;
        let after = request["after"]
            .as_str()
            .and_then(|s| s.parse::<i64>().ok())
            .filter(|&n| n >= 0)
            .ok_or(StatusCode::BAD_REQUEST)?;
        let mut cursor = self.cursor.as_ref().clone();
        let changed = cursor.wait_for(|v| v.is_none_or(|seq| seq > after));
        let next = match tokio::time::timeout(Duration::from_secs(12), changed).await {
            Ok(Ok(value)) => value.ok_or(StatusCode::SERVICE_UNAVAILABLE)?,
            Ok(Err(_)) => return Err(StatusCode::SERVICE_UNAVAILABLE),
            Err(_) => after,
        };
        Ok(Json(json!({"cursor":next.to_string()})))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::env;

    #[tokio::test]
    async fn multiple_waiters_reconnect_and_ignore_failed_or_replayed_writes() -> Result<()> {
        let path = env::temp_dir().join(format!("gewu-feed-{}.sqlite", Uuid::new_v4()));
        let feed = Feed::start(Engine::open(&path)?)?;
        let mut writer = Engine::open(&path)?;
        let a = tokio::spawn(feed.clone().wait(Bytes::from_static(br#"{"after":"0"}"#)));
        let b = tokio::spawn(feed.clone().wait(Bytes::from_static(br#"{"after":"0"}"#)));
        tokio::task::yield_now().await;
        let id = Uuid::new_v4();
        let request = Uuid::new_v4();
        let create = || Request {
            request,
            command: Command::Apply {
                change: Change::Create {
                    id,
                    book: id,
                    title: "math".into(),
                    content: Content::Book,
                },
            },
        };
        writer.run(create())?;
        writer.run(create())?;
        assert!(
            writer
                .run(Request {
                    request: Uuid::new_v4(),
                    command: Command::Apply {
                        change: Change::Rename {
                            id,
                            rev: 9,
                            title: "bad".into()
                        }
                    }
                })
                .is_err()
        );
        assert_eq!(writer.event_cursor()?, 1);
        for handle in [a, b] {
            let Json(result) = tokio::time::timeout(Duration::from_secs(3), handle)
                .await??
                .unwrap();
            assert_eq!(result, json!({"cursor":"1"}));
        }
        // No subscriber during these commits. Resume at the last applied snapshot.
        for rev in 1..=3 {
            writer.run(Request {
                request: Uuid::new_v4(),
                command: Command::Apply {
                    change: Change::Rename {
                        id,
                        rev,
                        title: format!("v{rev}"),
                    },
                },
            })?;
        }
        let Json(result) = tokio::time::timeout(
            Duration::from_secs(3),
            feed.clone().wait(Bytes::from_static(br#"{"after":"1"}"#)),
        )
        .await?
        .unwrap();
        assert_eq!(result, json!({"cursor":"4"}));
        assert_eq!(
            writer.workspace_snapshot(None, false, None)?["books"][0]["title"],
            "v3"
        );
        assert_eq!(
            feed.wait(Bytes::from_static(br#"{"after":"-1"}"#))
                .await
                .unwrap_err(),
            StatusCode::BAD_REQUEST
        );
        drop(writer);
        std::fs::remove_file(path)?;
        Ok(())
    }
}
