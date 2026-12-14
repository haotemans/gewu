use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State},
    http::{HeaderMap, StatusCode},
    routing::post,
};
use gewu_engine::{Engine, Query, Request, Result};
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
async fn execute(
    app: App,
    headers: HeaderMap,
    f: impl FnOnce(&mut Engine) -> Result<Value> + Send + 'static,
) -> std::result::Result<Json<Value>, StatusCode> {
    tokio::task::spawn_blocking(move || {
        let header = headers
            .get("authorization")
            .map(|v| v.as_bytes())
            .unwrap_or_default();
        if !gewu_progress::devices::allowed(&app.registry, header, "workspace") {
            return Err(StatusCode::UNAUTHORIZED);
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
                |State(app): State<App>, Json(login): Json<gewu_progress::devices::Login>| {
                    gewu_progress::devices::session(Some(app.registry), login, "workspace")
                },
            ),
        )
        .route(
            "/v1/note",
            post(
                |State(a), h: HeaderMap, Json(id): Json<gewu_engine::Uuid>| {
                    execute(a, h, move |e| {
                        match e.query(Query::Get { id, version: None }) {
                            Ok(v) if v["content"]["kind"] == "note" => Ok(v),
                            Err(err)
                                if matches!(
                                    err.downcast_ref::<rusqlite::Error>(),
                                    Some(rusqlite::Error::QueryReturnedNoRows)
                                ) =>
                            {
                                Ok(Value::Null)
                            }
                            _ => Err("expected note".into()),
                        }
                    })
                },
            ),
        )
        .route(
            "/v1/run",
            post(|State(a), h: HeaderMap, Json(r): Json<Request>| execute(a, h, move |e| e.run(r))),
        )
        .route(
            "/v1/query",
            post(|State(a), h: HeaderMap, Json(q): Json<Query>| execute(a, h, move |e| e.query(q))),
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
