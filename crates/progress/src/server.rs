use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State},
    http::{HeaderMap, StatusCode},
    routing::post,
};
use gewu_progress::{Attempt, History, Result, transfer::Batch};
use std::sync::{Arc, Mutex};
use subtle::ConstantTimeEq;

#[derive(Clone)]
struct App {
    auth: Arc<String>,
    registry: Option<std::path::PathBuf>,
    history: Arc<Mutex<History>>,
}

async fn exchange(
    State(app): State<App>,
    headers: HeaderMap,
    Json(batch): Json<Batch>,
) -> std::result::Result<Json<Vec<Attempt>>, StatusCode> {
    authorize(&app, &headers)?;
    tokio::task::spawn_blocking(move || {
        let mut h = app
            .history
            .lock()
            .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
        h.exchange(batch).map(Json).map_err(|e| {
            if e.is::<rusqlite::Error>() {
                StatusCode::INTERNAL_SERVER_ERROR
            } else {
                StatusCode::CONFLICT
            }
        })
    })
    .await
    .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
}

async fn exchange_questions(
    State(app): State<App>,
    headers: HeaderMap,
    Json(batch): Json<gewu_progress::v3::Batch>,
) -> std::result::Result<Json<Vec<gewu_progress::v3::Event>>, StatusCode> {
    authorize(&app, &headers)?;
    tokio::task::spawn_blocking(move || {
        app.history
            .lock()
            .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
            .exchange_questions(batch)
            .map(Json)
            .map_err(|e| {
                if e.is::<rusqlite::Error>() {
                    StatusCode::INTERNAL_SERVER_ERROR
                } else {
                    StatusCode::CONFLICT
                }
            })
    })
    .await
    .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
}
#[tokio::main]
async fn main() -> Result<()> {
    let registry = std::env::var_os("GEWU_DEVICES").map(std::path::PathBuf::from);
    let token = if registry.is_none() {
        std::env::var("GEWU_PROGRESS_TOKEN")?
    } else {
        String::new()
    };
    if registry.is_none() && (token.len() < 32 || !token.bytes().all(|b| b.is_ascii_graphic())) {
        return Err("provide a random token of at least 32 printable ASCII characters".into());
    }
    let path = std::env::args_os()
        .nth(1)
        .ok_or("expected private database path")?;
    let app = router(token, History::open(path)?, registry);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:8789").await?;
    axum::serve(listener, app).await?;
    Ok(())
}

fn router(token: String, history: History, registry: Option<std::path::PathBuf>) -> Router {
    Router::new()
        .route(
            "/v1/session",
            post(
                |State(app): State<App>, Json(login): Json<gewu_progress::devices::Login>| {
                    gewu_progress::devices::session(app.registry, login, "progress")
                },
            ),
        )
        .route("/v3/progress", post(exchange_questions))
        .route("/v1/progress", post(exchange))
        .route("/v2/progress", post(exchange))
        .route("/v2/progress/manifest", post(manifest))
        .layer(DefaultBodyLimit::max(32768))
        .with_state(App {
            registry,
            auth: Arc::new(format!("Bearer {token}")),
            history: Arc::new(Mutex::new(history)),
        })
}

#[cfg(all(test, feature = "sync"))]
#[tokio::test]
async fn two_devices_retry_and_isolation() -> Result<()> {
    use gewu_progress::Uuid;
    let token = Uuid::new_v4().to_string();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let url = format!("http://{}/v1/progress", listener.local_addr()?);
    let app = router(token.clone(), History::open(":memory:")?, None);
    let task = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let mut a = History::open(":memory:")?;
    let mut b = History::open(":memory:")?;
    let book = Uuid::new_v4();
    let private = Uuid::new_v4();
    let attempt = || Attempt {
        id: Uuid::new_v4().to_string(),
        earned: 7,
        possible: 10,
    };
    a.merge(private, &[attempt()])?;
    a.merge(book, &(0..257).map(|_| attempt()).collect::<Vec<_>>())?;
    b.merge(book, &[attempt()])?;
    assert!(
        a.sync(book, &url, &Uuid::new_v4().to_string())
            .await
            .is_err()
    );
    assert!(a.sync(book, "http://example.org", &token).await.is_err());
    a.sync(book, &url, &token).await?;
    b.sync(book, &url, &token).await?;
    a.sync(book, &url, &token).await?;
    b.sync(private, &url, &token).await?;
    assert_eq!(a.summary(Some(book))?, b.summary(None)?);
    assert_eq!(a.summary(None)?.attempts, 259);
    assert_eq!(b.summary(None)?.attempts, 258);
    assert_eq!(b.summary(Some(private))?.attempts, 0);
    let v2 = url.replace("/v1/", "/v2/");
    let extra = attempt();
    b.merge(book, &[extra])?;
    a.sync(book, &v2, &token).await?;
    b.sync(book, &v2, &token).await?;
    a.sync(book, &v2, &token).await?;
    assert_eq!(a.fingerprints(book)?, b.fingerprints(book)?);
    assert_eq!(a.summary(Some(book))?.attempts, 259);
    a.sync(book, &v2, &token).await?;
    task.abort();
    Ok(())
}

fn authorize(app: &App, headers: &HeaderMap) -> std::result::Result<(), StatusCode> {
    let auth = headers
        .get("authorization")
        .map(|v| v.as_bytes())
        .unwrap_or_default();
    let authorized = match &app.registry {
        Some(path) => gewu_progress::devices::allowed(path, auth, "progress"),
        None => bool::from(auth.ct_eq(app.auth.as_bytes())),
    };
    if !authorized {
        return Err(StatusCode::UNAUTHORIZED);
    }
    Ok(())
}
async fn manifest(
    State(app): State<App>,
    headers: HeaderMap,
    Json(book): Json<String>,
) -> std::result::Result<Json<Vec<String>>, StatusCode> {
    authorize(&app, &headers)?;
    let id = book.parse().map_err(|_| StatusCode::BAD_REQUEST)?;
    tokio::task::spawn_blocking(move || {
        app.history
            .lock()
            .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
            .fingerprints(id)
            .map(Json)
            .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)
    })
    .await
    .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
}
#[cfg(all(test, feature = "sync"))]
#[tokio::test]
async fn question_progress_converges_after_offline_branches_and_replay() -> Result<()> {
    use gewu_progress::Uuid;
    let token = Uuid::new_v4().to_string();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let url = format!("http://{}/v3/progress", listener.local_addr()?);
    let app = router(token.clone(), History::open(":memory:")?, None);
    let task = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let mut a = History::open(":memory:")?;
    let mut b = History::open(":memory:")?;
    let mut c = History::open(":memory:")?;
    let book = Uuid::new_v4();
    let private = Uuid::new_v4();
    let question = Uuid::new_v4();
    let first = Uuid::from_u128(300);
    a.record_question(private, question, Uuid::new_v4(), false)?;
    a.record_question(book, question, first, false)?;
    a.record_question(book, question, first, false)?;
    assert!(
        a.sync(book, &url, &Uuid::new_v4().to_string())
            .await
            .is_err()
    );
    a.sync(book, &url, &token).await?;
    b.sync(book, &url.replace("/v3/", "/v2/"), &token).await?;
    assert_eq!(b.summary(None)?.attempts, 1);
    assert!(b.review(book)?.is_empty()); // v2 still contains only scores
    b.sync(book, &url, &token).await?;
    assert_eq!(b.review(book)?, [question]);
    c.record_question(book, question, Uuid::from_u128(400), false)?;
    // Several pages. Earlier observations have greater UUIDs. B's successes
    // cover A's mistake, not C's as-yet-unseen concurrent failure.
    for id in (1..=33).rev() {
        b.record_question(book, question, Uuid::from_u128(id), true)?;
    }
    b.sync(book, &url, &token).await?;
    a.sync(book, &url, &token).await?;
    assert!(a.review(book)?.is_empty());
    c.sync(book, &url, &token).await?;
    let mut generations = None;
    for h in [&mut a, &mut b, &mut c] {
        h.sync(book, &url, &token).await?;
        assert_eq!(h.review(book)?, [question]);
        assert_eq!(h.summary(Some(book))?.attempts, 35);
        let digest = h.fingerprints(book)?;
        assert_eq!(generations.get_or_insert(digest.clone()), &digest);
    }
    assert_eq!(c.summary(Some(private))?.attempts, 0);
    assert_eq!(b.summary(Some(private))?.attempts, 0);
    c.record_question(book, question, Uuid::new_v4(), true)?;
    c.sync(book, &url, &token).await?;
    for h in [&mut b, &mut a, &mut c] {
        h.sync(book, &url, &token).await?;
        assert!(h.review(book)?.is_empty());
        assert_eq!(h.summary(Some(book))?.attempts, 36);
        assert_eq!(h.summary(Some(book))?.earned, 34);
    }
    assert_eq!(a.review(private)?, [question]);
    let rejected = reqwest::Client::new()
        .post(&url)
        .bearer_auth(&token)
        .header("content-type", "application/json")
        .body(format!(
            r#"{{"book":"{book}","items":[],"body":"must-not-travel"}}"#
        ))
        .send()
        .await?;
    assert!(rejected.status().is_client_error());
    task.abort();
    Ok(())
}
