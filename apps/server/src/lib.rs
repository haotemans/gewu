use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State},
    http::{HeaderMap, StatusCode},
    routing::post,
};
use gewu_engine::{Command, Engine, Query, Request, Result};
use serde_json::Value;
use std::{
    path::PathBuf,
    sync::{Arc, Mutex},
};
#[derive(Clone)]
struct App {
    registry: PathBuf,
    engine: Arc<Mutex<Engine>>,
}
type Reply = std::result::Result<Json<Value>, StatusCode>;

async fn execute(
    app: App,
    headers: HeaderMap,
    f: impl FnOnce(&mut Engine) -> Result<Value> + Send + 'static,
) -> Reply {
    execute_in_scope(app, headers, true, f).await
}

async fn execute_in_scope(
    app: App,
    headers: HeaderMap,
    allowed: bool,
    f: impl FnOnce(&mut Engine) -> Result<Value> + Send + 'static,
) -> Reply {
    tokio::task::spawn_blocking(move || {
        let header = headers
            .get("authorization")
            .map(|v| v.as_bytes())
            .unwrap_or_default();
        if !gewu_identity::allowed(&app.registry, header, "workspace") {
            return Err(StatusCode::UNAUTHORIZED);
        }
        if !allowed {
            return Err(StatusCode::FORBIDDEN);
        }
        let mut engine = app
            .engine
            .lock()
            .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
        f(&mut engine).map(Json).map_err(|_| StatusCode::CONFLICT)
    })
    .await
    .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
}
#[tokio::main]
pub async fn serve(engine: Engine) -> Result<()> {
    let registry = std::env::var_os("GEWU_DEVICES")
        .ok_or("GEWU_DEVICES required")?
        .into();
    let router = Router::new()
        .route("/v1/events", axum::routing::get(events))
        .route(
            "/v1/links",
            post(
                |State(a), h: HeaderMap, Json(batch): Json<gewu_engine::links::LinkSet>| {
                    execute(a, h, move |e| {
                        Ok(serde_json::to_value(e.exchange_links(batch)?)?)
                    })
                },
            ),
        )
        .route(
            "/v1/collection",
            post(
                |State(a), h: HeaderMap, Json(op): Json<gewu_engine::collection::Transfer>| {
                    execute(a, h, move |e| e.transfer(op))
                },
            ),
        )
        .route(
            "/v1/session",
            post(
                |State(app): State<App>, Json(login): Json<gewu_identity::Login>| {
                    gewu_identity::session(Some(app.registry), login, "workspace")
                },
            ),
        )
        .route(
            "/v1/note",
            post(
                |State(a), h: HeaderMap, Json(id): Json<gewu_engine::Uuid>| {
                    execute(a, h, move |e| Ok(serde_json::to_value(e.find_note(id)?)?))
                },
            ),
        )
        .route(
            "/v1/run",
            post(|State(a), h: HeaderMap, Json(r): Json<Request>| {
                // The workspace token grants synchronization, not authority
                // to attest that a human reviewed a local publication.
                let allowed = !matches!(r.command, Command::PublishResearchNote { .. });
                execute_in_scope(a, h, allowed, move |e| e.run(r))
            }),
        )
        .route(
            "/v1/query",
            post(|State(a), h: HeaderMap, Json(q): Json<Query>| {
                let allowed = !matches!(q, Query::ResearchNotePreview { .. });
                execute_in_scope(a, h, allowed, move |e| e.query(q))
            }),
        )
        .layer(DefaultBodyLimit::max(2 * 1024 * 1024))
        .with_state(App {
            registry,
            engine: Arc::new(Mutex::new(engine)),
        });
    let listener = tokio::net::TcpListener::bind("127.0.0.1:8790").await?;
    axum::serve(listener, router).await?;
    Ok(())
}

// Re-read the durable journal so writes from other CLI and embedded processes
// are visible. Never hold the engine mutex while waiting on the client.
async fn events(
    State(app): State<App>,
    headers: HeaderMap,
) -> std::result::Result<impl axum::response::IntoResponse, StatusCode> {
    use axum::response::sse::{Event, KeepAlive, Sse};
    static LIMIT: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(32);
    let mut after = match headers.get("last-event-id") {
        Some(value) => value
            .to_str()
            .ok()
            .and_then(|v| v.parse::<i64>().ok())
            .filter(|v| *v >= 0)
            .ok_or(StatusCode::BAD_REQUEST)?,
        None => 0,
    };
    let fetch = move |cursor| {
        execute(app.clone(), headers.clone(), move |e| {
            e.query(Query::Timeline { after: cursor })
        })
    };
    let Json(mut page) = fetch(after).await?;
    let permit = LIMIT
        .try_acquire()
        .map_err(|_| StatusCode::TOO_MANY_REQUESTS)?;
    let stream = async_stream::stream! {
        let _permit=permit;
        while let Some(rows) = page.as_array() {
            for row in rows{
                let Some(seq)=row["seq"].as_i64() else {return};
                after=seq;
                yield Ok::<_,std::convert::Infallible>(Event::default().id(seq.to_string()).data(row.to_string()));
            }
            if rows.len()<100{
                tokio::time::sleep(std::time::Duration::from_millis(500)).await;
            }
            // Each batch rechecks the token. Revocation closes the connection.
            let Ok(Json(next))=fetch(after).await else {break};
            page=next;
        }
    };
    Ok(Sse::new(stream).keep_alive(KeepAlive::default()))
}
