//! Local-only bridge for a single trusted desktop user. Remote clients use the separate authenticated server.
use axum::{
    Json, Router,
    body::Bytes,
    extract::{DefaultBodyLimit, Path, State},
    http::{HeaderMap, StatusCode},
    routing::post,
};
use gewu_engine::{
    Change, Command, Content, Engine, PdfToolsUnavailable, Query, Request, Result, Uuid,
};
use serde_json::{Value, json};
use std::{env, path::PathBuf};
use tower_http::services::ServeDir;

mod changes;
#[cfg(feature = "ai")]
mod outbound;
mod research_publication;
mod sample;

pub const HOST: &str = "127.0.0.1:8792";

#[derive(Debug, Clone)]
pub struct ServeOptions {
    pub path: PathBuf,
    pub demo: bool,
    pub desktop_ui: Option<PathBuf>,
    pub web_dir: Option<PathBuf>,
}

#[derive(Clone)]
struct App {
    feed: changes::Feed,
    path: PathBuf,
    demo: bool,
    research_publication: bool,
    research_previews: research_publication::Pending,
    model: Option<String>,
    #[cfg(feature = "ai")]
    previews: outbound::Previews,
}

fn client(headers: &HeaderMap) -> bool {
    let get = |k: &str| headers.get(k).and_then(|v| v.to_str().ok());
    get("host") == Some(HOST)
        && get("x-gewu-client") == Some("workbench")
        && (get("origin").is_none() || get("origin") == Some("http://127.0.0.1:8792"))
        && !headers.contains_key("x-forwarded-for")
}

fn authorize(app: &App, h: &HeaderMap) -> std::result::Result<(), StatusCode> {
    if !client(h) {
        return Err(StatusCode::FORBIDDEN);
    }
    // A newly started host on the same port may serve a different database.
    if h.get("x-gewu-session")
        .is_some_and(|id| id != app.feed.session.as_str())
    {
        return Err(StatusCode::PRECONDITION_FAILED);
    }
    Ok(())
}

fn local(app: App, op: &str, body: Bytes) -> Result<Value> {
    if op == "status" {
        return Ok(json!({
            "demo": app.demo,
            "model": app.model,
            "session": app.feed.session,
            "research_publication": app.research_publication,
            "learning_adjustment": true,
        }));
    }
    if op == "check" {
        return Engine::check_workspace(&app.path, true);
    }
    if op == "snapshot" {
        return app.feed.snapshot(serde_json::from_slice(&body)?);
    }
    if op == "layout" {
        if body.len() > 4096 {
            return Err("layout request too large".into());
        }
        let args = serde_json::from_slice(&body)?;
        let path = gewu_engine::layout::profile_path(&app.path)?;
        let engine = Engine::open(&app.path)?;
        return Ok(serde_json::to_value(engine.reading_layout(&path, args)?)?);
    }
    let mut engine = Engine::open(app.path)?;
    match op {
        "checkpoint" => engine.checkpoint(serde_json::from_slice(&body)?),
        "page" => {
            let args: Value = serde_json::from_slice(&body)?;
            let id = serde_json::from_value(args["id"].clone())?;
            let index = serde_json::from_value(args["index"].clone())?;
            if let Some(restore) = args.get("restore") {
                engine.resume_pdf(
                    id,
                    index,
                    serde_json::from_value(restore["book"].clone())?,
                    serde_json::from_value(restore["rev"].clone())?,
                )
            } else {
                engine.pdf_page(id, index)
            }
        }
        "cite" => engine.cite_range(serde_json::from_slice(&body)?),
        "query" => {
            let q = serde_json::from_slice(&body)?;
            if matches!(q, Query::ResearchNotePreview { .. }) {
                return Err("operation unavailable".into());
            }
            engine.query(q)
        }
        "run" => {
            let req: Request = serde_json::from_slice(&body)?;
            if !matches!(
                req.command,
                Command::Apply { .. }
                    | Command::Answer { .. }
                    | Command::CreateActivity { .. }
                    | Command::ReviewActivity { .. }
                    | Command::SetLearningGoal { .. }
                    | Command::ClearLearningGoal { .. }
                    | Command::RestoreLearningPlan { .. }
                    | Command::ApplyLearningAdjustment { .. }
                    | Command::Submit { .. }
            ) {
                return Err("operation unavailable".into());
            }
            engine.run(req)
        }
        "list" => {
            let args: Value = serde_json::from_slice(&body)?;
            let mut after = None;
            let mut out = vec![];
            let book = serde_json::from_value(args["book"].clone())?;
            loop {
                let rows = engine.query(Query::Search {
                    book,
                    text: args["text"].as_str().unwrap_or("").into(),
                    archived: args["archived"] == true,
                    after,
                })?;
                let rows = rows.as_array().ok_or("bad result")?;
                for row in rows {
                    let id = serde_json::from_value(row["id"].clone())?;
                    after = Some(id);
                    if book.is_none() && row["id"] != row["book"] {
                        continue;
                    }
                    if book.is_some() && row["id"] == row["book"] {
                        continue;
                    }
                    out.push(row.clone())
                }
                if rows.len() < 100 {
                    break;
                }
            }
            Ok(Value::Array(out))
        }
        _ => Err("unknown operation".into()),
    }
}

type Reply = std::result::Result<Json<Value>, StatusCode>;

async fn api(State(app): State<App>, Path(op): Path<String>, h: HeaderMap, body: Bytes) -> Reply {
    authorize(&app, &h)?;
    if !h.contains_key("x-gewu-session") {
        let requires_session = match op.as_str() {
            "layout" | "preview" | "ask" => true,
            // These two operations need a current Workbench session, but older
            // local clients keep their existing access to other domain commands.
            "query" => matches!(
                serde_json::from_slice(&body),
                Ok(Query::LearningAdjustmentPreview { .. })
            ),
            "run" => matches!(
                serde_json::from_slice(&body),
                Ok(Request {
                    command: Command::ApplyLearningAdjustment { .. },
                    ..
                })
            ),
            _ => false,
        };
        if requires_session {
            return Err(StatusCode::PRECONDITION_FAILED);
        }
    }
    if op == "changes" {
        return app.feed.wait(body).await;
    }
    static PAGES: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
    let pdf_op = matches!(op.as_str(), "page" | "cite");
    let permit = if pdf_op {
        Some(
            PAGES
                .try_acquire()
                .map_err(|_| StatusCode::TOO_MANY_REQUESTS)?,
        )
    } else {
        None
    };
    let result = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        #[cfg(feature = "ai")]
        if op == "preview" {
            return outbound::preview(&app, body);
        }
        #[cfg(feature = "ai")]
        if op == "ask" {
            let job = app.previews.confirm(body)?;
            return tokio::runtime::Handle::current().block_on(Engine::open(app.path)?.ask(job));
        }
        local(app, &op, body)
    })
    .await
    .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    result.map(Json).map_err(|err| {
        if pdf_op && err.is::<PdfToolsUnavailable>() {
            return StatusCode::FAILED_DEPENDENCY;
        }
        eprintln!("workbench: {err}");
        StatusCode::CONFLICT
    })
}

async fn import(
    State(app): State<App>,
    Path((book, title)): Path<(Uuid, String)>,
    h: HeaderMap,
    bytes: Bytes,
) -> Reply {
    authorize(&app, &h)?;
    tokio::task::spawn_blocking(move || -> Result<_> {
        let mut e = Engine::open(app.path)?;
        let id = Uuid::new_v4();
        let md = title.to_lowercase().ends_with(".md");
        let mut value = e.import(Uuid::new_v4(), id, book, title, &bytes)?;
        value["indexed"] = json!(md || e.extract(id, None).is_ok());
        Ok(Json(value))
    })
    .await
    .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
    .map_err(|_| StatusCode::CONFLICT)
}

pub async fn serve_workbench(options: ServeOptions) -> Result<()> {
    let ServeOptions {
        path,
        demo,
        desktop_ui,
        web_dir,
    } = options;
    if let Some(parent) = path.parent()
        && !parent.as_os_str().is_empty()
    {
        std::fs::create_dir_all(parent)?;
    }
    if path.exists() && path.metadata()?.len() > 0 {
        Engine::check_workspace(&path, false)?;
    }
    if demo && !path.exists() {
        sample::seed(&mut Engine::open(&path)?)?;
    }
    let engine = Engine::open(&path)?;
    let interrupted = engine.recover_jobs()?;
    if interrupted > 0 {
        eprintln!("Paused {interrupted} interrupted jobs. Review before retrying.")
    }
    let feed = changes::Feed::start(engine)?;
    let model = if cfg!(feature = "ai") {
        env::var("GEWU_MODEL").ok().filter(|s| !s.is_empty())
    } else {
        None
    };
    let research_publication = desktop_ui.is_some() && web_dir.is_none();
    let mut router = Router::new().route("/ui/{op}", post(api)).route(
        "/ui/import/{book}/{title}",
        post(import).layer(DefaultBodyLimit::max(32 * 1024 * 1024)),
    );
    if research_publication {
        router = router.route(
            "/ui/research-publication",
            post(research_publication::route),
        );
    }
    let mut router = router.with_state(App {
        path,
        demo,
        research_publication,
        research_previews: Default::default(),
        model,
        #[cfg(feature = "ai")]
        previews: Default::default(),
        feed,
    });
    if let Some(dir) = web_dir {
        if !dir.join("index.html").is_file() {
            return Err("expected packaged NSH site".into());
        }
        router = router.fallback_service(ServeDir::new(dir));
    }
    let listener = tokio::net::TcpListener::bind(HOST).await?;
    println!("GEWU http://{HOST}");
    if let Some(ui_exe) = desktop_ui {
        let mut cmd = tokio::process::Command::new(&ui_exe);
        if let Some(dir) = ui_exe.parent() {
            cmd.current_dir(dir);
        }
        let mut child = cmd
            .env_remove("OPENAI_API_KEY")
            .env_remove("DEEPSEEK_API_KEY")
            .spawn()?;
        axum::serve(listener, router)
            .with_graceful_shutdown(async move {
                let _ = child.wait().await;
            })
            .await?;
    } else {
        axum::serve(listener, router).await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_foreign_pages_and_proxy_requests() {
        let mut h = HeaderMap::new();
        h.insert("host", HOST.parse().unwrap());
        assert!(!client(&h));
        h.insert("x-gewu-client", "workbench".parse().unwrap());
        assert!(client(&h));
        h.insert("origin", "https://example.org".parse().unwrap());
        assert!(!client(&h));
        h.insert("origin", "http://127.0.0.1:8792".parse().unwrap());
        assert!(client(&h));
        h.insert("x-forwarded-for", "127.0.0.1".parse().unwrap());
        assert!(!client(&h));
    }

    #[test]
    fn sample_books_notes_and_progress() -> Result<()> {
        let path = env::temp_dir().join(format!("gewu-{}.sqlite", Uuid::new_v4()));
        let app = App {
            feed: changes::Feed::start(Engine::open(&path)?)?,
            path: path.clone(),
            demo: true,
            research_publication: false,
            research_previews: Default::default(),
            model: None,
            #[cfg(feature = "ai")]
            previews: Default::default(),
        };
        sample::seed(&mut Engine::open(&path)?)?;
        let call = |op, body: Value| local(app.clone(), op, body.to_string().into());
        let books = call("list", json!({}))?;
        assert_eq!(books.as_array().unwrap().len(), 3);
        let book = &books[0]["id"];
        let notes = call("list", json!({"book": book}))?;
        assert_eq!(notes[0]["kind"], "note");
        let plan = call("query", json!({"op": "schedule", "book": book}))?;
        assert_eq!(plan[0]["kind"], "fill");
        assert!(plan[0].get("accepted").is_none());
        let cmd = json!({"op": "submit", "activity": plan[0]["id"], "reply": "4"});
        assert_eq!(
            call("run", json!({"request": Uuid::new_v4(), "command": cmd}))?["correct"],
            true
        );
        for scope in [book, &Value::Null] {
            assert_eq!(
                call("query", json!({"op": "progress", "book": scope}))?["earned"],
                1
            );
        }
        let snapshot = call("snapshot", json!({"book": book, "opened": notes[0]["id"]}))?;
        assert_eq!(snapshot["items"], notes);
        assert_eq!(snapshot["document"]["title"], notes[0]["title"]);
        assert_eq!(snapshot["progress"]["earned"], 1);
        assert_eq!(
            snapshot["cursor"],
            Engine::open(&path)?.event_cursor()?.to_string()
        );
        let mut h = HeaderMap::new();
        h.insert("host", HOST.parse().unwrap());
        h.insert("x-gewu-client", "workbench".parse().unwrap());
        h.insert("x-gewu-session", app.feed.session.parse().unwrap());
        assert!(authorize(&app, &h).is_ok());
        h.insert("x-gewu-session", "old-window".parse().unwrap());
        assert_eq!(authorize(&app, &h), Err(StatusCode::PRECONDITION_FAILED));
        drop(app);
        std::fs::remove_file(path)?;
        Ok(())
    }
}
