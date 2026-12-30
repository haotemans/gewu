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
use std::path::PathBuf;
use tower_http::services::ServeDir;

mod changes;
#[cfg(windows)]
mod instance;
#[cfg(feature = "ai")]
mod outbound;
mod research_publication;
mod sample;

pub const HOST: &str = "127.0.0.1:8792";

/// Decide whether to start a desktop host before creating worker threads,
/// extracting the bundle or accessing a workspace.
pub fn launch(desktop: bool, run: impl Future<Output = Result<()>>) -> Result<()> {
    #[cfg(windows)]
    let _instance = if desktop {
        let Some(handle) = instance::claim_or_activate()? else {
            return Ok(());
        };
        Some(handle)
    } else {
        None
    };
    #[cfg(not(windows))]
    let _ = desktop;
    tokio::runtime::Runtime::new()?.block_on(run)
}

#[derive(Debug, Clone)]
pub struct ServeOptions {
    pub path: PathBuf,
    pub demo: bool,
    pub desktop_ui: Option<PathBuf>,
    pub web_dir: Option<PathBuf>,
}

// The UI may disappear while a remote model is silent. Cancel those futures
// explicitly, including jobs run on blocking workers that outlive their HTTP client.
#[derive(Clone)]
struct DesktopLifetime(tokio::sync::watch::Sender<bool>);

impl DesktopLifetime {
    fn new() -> Self {
        Self(tokio::sync::watch::channel(false).0)
    }

    fn close(&self) {
        self.0.send_replace(true);
    }

    async fn closed(&self) {
        let mut rx = self.0.subscribe();
        let _ = rx.wait_for(|closed| *closed).await;
    }

    async fn until_closed<T>(&self, work: impl Future<Output = T>) -> Option<T> {
        tokio::select! {
            biased;
            () = self.closed() => None,
            value = work => Some(value),
        }
    }
}

#[derive(Clone)]
struct App {
    lifetime: DesktopLifetime,
    feed: changes::Feed,
    path: PathBuf,
    demo: bool,
    research_publication: bool,
    research_previews: research_publication::Pending,
    office_cache: gewu_engine::OfficeCache,
    #[cfg(feature = "ai")]
    ai_status: std::sync::Arc<std::sync::RwLock<gewu_engine::ai::AiConfigStatus>>,
    #[cfg(feature = "ai")]
    previews: outbound::Previews,
    #[cfg(feature = "ai")]
    catalogs: gewu_engine::ai::ModelCatalogs,
}

impl App {
    fn active_model(&self) -> (Option<String>, bool) {
        #[cfg(feature = "ai")]
        {
            let Ok(status) = self.ai_status.read() else {
                return (None, false);
            };
            let model = status.model.trim();
            (
                (!model.is_empty()).then(|| model.to_owned()),
                status.in_chat_menu(),
            )
        }
        #[cfg(not(feature = "ai"))]
        {
            (None, false)
        }
    }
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
        let (model, model_in_menu) = app.active_model();
        return Ok(json!({
            "demo": app.demo,
            "model": model,
            "model_in_menu": model_in_menu,
            "session": app.feed.session,
            "research_publication": app.research_publication,
            "learning_adjustment": true,
            "ai_config": cfg!(feature = "ai"),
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
        "office-order" => engine.office_order(serde_json::from_slice(&body)?),
        "office" => engine.office_view(serde_json::from_slice(&body)?),
        "office-print" => engine.office_print(serde_json::from_slice(&body)?, &app.office_cache),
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
                    | Command::CreateGuide { .. }
                    | Command::CreateStudyPack { .. }
                    | Command::SetStudyChecks { .. }
                    | Command::SaveReadingNote { .. }
                    | Command::ReviewActivity { .. }
                    | Command::ApproveRevisedActivity { .. }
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
            "layout" | "preview" | "ask" | "office" | "office-order" | "office-print" => true,
            name if name.starts_with("agent-") => true,
            // These operations need a current Workbench session, but older
            // local clients keep their existing access to other domain commands.
            "query" => matches!(
                serde_json::from_slice(&body),
                Ok(Query::LearningAdjustmentPreview { .. }
                    | Query::ReadingGuide { .. }
                    | Query::StudySources { .. }
                    | Query::StudyPack { .. }
                    | Query::ReadingNotePreview { .. }
                    | Query::ReadingNotePack { .. }
                    | Query::ReadingNoteLinks { .. }
                    | Query::ReadingNoteSource { .. })
            ),
            "run" => matches!(
                serde_json::from_slice(&body),
                Ok(Request {
                    command: Command::ApplyLearningAdjustment { .. }
                        | Command::CreateGuide { .. }
                        | Command::CreateStudyPack { .. }
                        | Command::SetStudyChecks { .. }
                        | Command::SaveReadingNote { .. },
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
        return app
            .lifetime
            .until_closed(app.feed.wait(body))
            .await
            .unwrap_or(Err(StatusCode::SERVICE_UNAVAILABLE));
    }
    static PAGES: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
    let pdf_op = matches!(op.as_str(), "page" | "cite");
    let printing = op == "office-print";
    let permit = if pdf_op || matches!(op.as_str(), "office" | "office-order") || printing {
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
        if matches!(op.as_str(), "preview" | "agent-preview") {
            return outbound::preview(&app, body, op == "agent-preview");
        }
        #[cfg(feature = "ai")]
        if op.starts_with("agent-") {
            return outbound::agent(&app, &op, body);
        }
        #[cfg(feature = "ai")]
        if op == "ask" {
            let job = app.previews.confirm(body, false)?;
            let mut engine = Engine::open(app.path)?;
            engine.enqueue(&job)?;
            return outbound::run_queued(engine, job.request, app.lifetime);
        }
        local(app, &op, body)
    })
    .await
    .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    result.map(Json).map_err(|err| {
        if err.is::<tokio::sync::TryAcquireError>() {
            return StatusCode::TOO_MANY_REQUESTS;
        }
        if (pdf_op || printing) && err.is::<PdfToolsUnavailable>()
            || printing && err.is::<gewu_engine::OfficeToolsUnavailable>()
        {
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

#[cfg(feature = "ai")]
async fn ai_config(State(app): State<App>, h: HeaderMap, body: Bytes) -> Reply {
    authorize(&app, &h)?;
    if !h.contains_key("x-gewu-session") {
        return Err(StatusCode::PRECONDITION_FAILED);
    }
    if body.len() > 2 * 1024 * 1024 {
        return Err(StatusCode::PAYLOAD_TOO_LARGE);
    }
    let mut input: Value = serde_json::from_slice(&body).map_err(|_| StatusCode::BAD_REQUEST)?;
    let op = input
        .as_object_mut()
        .and_then(|v| v.remove("op"))
        .ok_or(StatusCode::BAD_REQUEST)?;
    // Only explicit selections may exceed the normal 32 KiB settings limit.
    let checked = if op == "save" {
        input
            .as_object_mut()
            .and_then(|v| v.remove("checked_models"))
    } else {
        None
    };
    if body.len() > 32 * 1024
        && (checked.is_none()
            || serde_json::to_vec(&input)
                .map_err(|_| StatusCode::BAD_REQUEST)?
                .len()
                > 32 * 1024)
    {
        return Err(StatusCode::PAYLOAD_TOO_LARGE);
    }
    static SETTINGS: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let lock = SETTINGS.lock().await;
    match op.as_str() {
        Some("choices") => {
            let status = app
                .ai_status
                .read()
                .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
            Ok(Json(
                json!({"provider":status.provider,"model":status.model,
                "profiles":gewu_engine::ai::chat_choices()}),
            ))
        }
        Some("get") => {
            let status = gewu_engine::ai::load_ai_config().await;
            if let Ok(mut guard) = app.ai_status.write() {
                *guard = status.clone();
            }
            configuration_json(status)
        }
        Some("image-get") => configuration_json(gewu_engine::ai::load_image_config().await),
        Some(action @ ("models" | "test" | "test-image")) => {
            if action == "test-image"
                && input.as_object_mut().and_then(|v| v.remove("allow_cloud"))
                    != Some(Value::Bool(true))
            {
                return Err(StatusCode::BAD_REQUEST);
            }
            static CHECKS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
            let _permit = CHECKS
                .try_acquire()
                .map_err(|_| StatusCode::TOO_MANY_REQUESTS)?;
            let draft = serde_json::from_value(input).map_err(|_| StatusCode::BAD_REQUEST)?;
            let probe = gewu_engine::ai::ModelProbe::prepare(action, draft).await;
            drop(lock);
            let probe = match probe {
                Ok(probe) => probe,
                Err(code) => return Ok(Json(json!({"error":code}))),
            };
            let started = std::time::Instant::now();
            let timeout = std::time::Duration::from_secs(probe.timeout_secs());
            let result = app
                .lifetime
                .until_closed(tokio::time::timeout(timeout, probe.run(&app.catalogs)))
                .await
                .ok_or(StatusCode::SERVICE_UNAVAILABLE)?
                .unwrap_or(Err("timeout"));
            let mut reply = result.unwrap_or_else(|code| json!({"error":code}));
            reply["elapsed_ms"] = json!(started.elapsed().as_millis());
            Ok(Json(reply))
        }
        Some(action @ ("save" | "switch")) => {
            let saved = if action == "switch" {
                let choice = serde_json::from_value(input).map_err(|_| StatusCode::BAD_REQUEST)?;
                gewu_engine::ai::switch_ai_model(choice).await
            } else {
                let ticket = input
                    .as_object_mut()
                    .and_then(|v| v.remove("catalog_id"))
                    .map(serde_json::from_value)
                    .transpose()
                    .map_err(|_| StatusCode::BAD_REQUEST)?;
                let update = serde_json::from_value(input).map_err(|_| StatusCode::BAD_REQUEST)?;
                let checked = checked
                    .map(serde_json::from_value)
                    .transpose()
                    .map_err(|_| StatusCode::BAD_REQUEST)?;
                app.catalogs.save(update, ticket, checked).await
            }
            .map_err(|_| StatusCode::CONFLICT)?;
            if saved.is_image() {
                app.previews
                    .set_illustration(None)
                    .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
            } else {
                let mut guard = app
                    .ai_status
                    .write()
                    .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
                app.previews.clear();
                *guard = saved.clone();
            }
            if action == "switch" {
                Ok(Json(json!(saved)))
            } else {
                configuration_json(saved)
            }
        }
        _ => Err(StatusCode::BAD_REQUEST),
    }
}

#[cfg(feature = "ai")]
fn configuration_json(status: gewu_engine::ai::AiConfigStatus) -> Reply {
    let mut body = serde_json::to_value(status).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    body["profiles"] = gewu_engine::ai::ai_profiles();
    Ok(Json(body))
}

#[cfg(feature = "ai")]
async fn illustration(State(app): State<App>, h: HeaderMap, body: Bytes) -> Reply {
    authorize(&app, &h)?;
    if !h.contains_key("x-gewu-session") {
        return Err(StatusCode::PRECONDITION_FAILED);
    }
    let input: Value = serde_json::from_slice(&body).map_err(|_| StatusCode::BAD_REQUEST)?;
    match input["op"].as_str() {
        Some("preview") => {
            let prompt = input["prompt"].as_str().ok_or(StatusCode::BAD_REQUEST)?;
            if input != json!({"op":"preview","prompt":prompt}) {
                return Err(StatusCode::BAD_REQUEST);
            }
            let (pending, shown) = gewu_engine::ai::Illustration::preview(prompt.to_owned())
                .await
                .map_err(|_| StatusCode::CONFLICT)?;
            app.previews
                .set_illustration(Some(pending))
                .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
            Ok(Json(shown))
        }
        Some("generate") => {
            static IMAGES: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);
            let _permit = IMAGES
                .try_acquire()
                .map_err(|_| StatusCode::TOO_MANY_REQUESTS)?;
            let job = app
                .previews
                .confirm_illustration(input)
                .map_err(|_| StatusCode::CONFLICT)?;
            app.lifetime
                .until_closed(job.generate())
                .await
                .ok_or(StatusCode::SERVICE_UNAVAILABLE)?
                .map(Json)
                .map_err(|_| StatusCode::BAD_GATEWAY)
        }
        _ => Err(StatusCode::BAD_REQUEST),
    }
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
    #[cfg(feature = "ai")]
    let ai_status = std::sync::Arc::new(std::sync::RwLock::new(
        gewu_engine::ai::load_ai_config().await,
    ));
    let research_publication = desktop_ui.is_some() && web_dir.is_none();
    let mut router = Router::new().route("/ui/{op}", post(api)).route(
        "/ui/import/{book}/{title}",
        post(import).layer(DefaultBodyLimit::max(32 * 1024 * 1024)),
    );
    #[cfg(feature = "ai")]
    {
        router = router
            .route("/ui/ai-config", post(ai_config))
            .route("/ui/illustration", post(illustration));
    }
    if research_publication {
        router = router.route(
            "/ui/research-publication",
            post(research_publication::route),
        );
    }
    let lifetime = DesktopLifetime::new();
    let mut router = router.with_state(App {
        lifetime: lifetime.clone(),
        path,
        demo,
        research_publication,
        office_cache: Default::default(),
        research_previews: Default::default(),
        #[cfg(feature = "ai")]
        ai_status,
        #[cfg(feature = "ai")]
        previews: Default::default(),
        #[cfg(feature = "ai")]
        catalogs: Default::default(),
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
        let mut child = desktop_command(&ui_exe).spawn()?;
        let signal = lifetime.clone();
        let server = axum::serve(listener, router).with_graceful_shutdown(async move {
            let _ = child.wait().await;
            signal.close();
        });
        // An idle or half-written HTTP connection must not keep the single-instance
        // lock alive. Blocking database operations still finish on runtime shutdown.
        tokio::select! {
            result = server => result?,
            () = async {
                lifetime.closed().await;
                tokio::time::sleep(std::time::Duration::from_secs(2)).await;
            } => {}
        }
    } else {
        axum::serve(listener, router).await?;
    }
    Ok(())
}

fn desktop_command(exe: &std::path::Path) -> tokio::process::Command {
    let mut cmd = gewu_engine::local_tool(exe);
    if let Some(dir) = exe.parent() {
        cmd.current_dir(dir);
    }
    cmd.into()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::env;

    #[test]
    fn desktop_does_not_inherit_model_keys() {
        let exe = PathBuf::from("runtime").join("gewu-ui.exe");
        let child = desktop_command(&exe);
        let cmd = child.as_std();
        assert_eq!(cmd.get_current_dir(), exe.parent());
        for name in [
            "GEMINI_API_KEY",
            "OPENAI_API_KEY",
            "DEEPSEEK_API_KEY",
            "SENSENOVA_API_KEY",
            "ANTHROPIC_API_KEY",
            "XAI_API_KEY",
            "DASHSCOPE_API_KEY",
            "MOONSHOT_API_KEY",
            "ZHIPUAI_API_KEY",
            "OPENAI_IMAGE_API_KEY",
        ] {
            assert!(cmd.get_envs().any(|(k, v)| k == name && v.is_none()));
        }
    }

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
            lifetime: DesktopLifetime::new(),
            feed: changes::Feed::start(Engine::open(&path)?)?,
            path: path.clone(),
            demo: true,
            research_publication: false,
            office_cache: Default::default(),
            research_previews: Default::default(),
            #[cfg(feature = "ai")]
            ai_status: std::sync::Arc::new(std::sync::RwLock::new(
                gewu_engine::ai::AiConfigStatus {
                    provider: serde_json::from_value(json!("openai")).unwrap(),
                    protocol: serde_json::from_value(json!("chat")).unwrap(),
                    model: String::new(),
                    base_url: String::new(),
                    endpoint: "https://api.openai.com/v1/chat/completions".into(),
                    has_key: false,
                    key_source: "none".into(),
                },
            )),
            #[cfg(feature = "ai")]
            previews: Default::default(),
            #[cfg(feature = "ai")]
            catalogs: Default::default(),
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

    #[cfg(feature = "ai")]
    #[tokio::test]
    async fn ai_config_requires_session_and_never_returns_secrets() -> Result<()> {
        let path = env::temp_dir().join(format!("gewu-ai-{}.sqlite", Uuid::new_v4()));
        let app = App {
            lifetime: DesktopLifetime::new(),
            feed: changes::Feed::start(Engine::open(&path)?)?,
            path: path.clone(),
            demo: false,
            research_publication: false,
            office_cache: Default::default(),
            research_previews: Default::default(),
            ai_status: std::sync::Arc::new(std::sync::RwLock::new(
                gewu_engine::ai::AiConfigStatus {
                    provider: serde_json::from_value(json!("deepseek")).unwrap(),
                    protocol: serde_json::from_value(json!("chat")).unwrap(),
                    model: "deepseek-chat".into(),
                    base_url: String::new(),
                    endpoint: "https://api.deepseek.com/chat/completions".into(),
                    has_key: true,
                    key_source: "credential".into(),
                },
            )),
            previews: Default::default(),
            catalogs: Default::default(),
        };
        let mut h = HeaderMap::new();
        h.insert("host", HOST.parse().unwrap());
        h.insert("x-gewu-client", "workbench".parse().unwrap());
        let err = ai_config(
            State(app.clone()),
            h.clone(),
            Bytes::from(r#"{"op":"get"}"#),
        )
        .await
        .unwrap_err();
        assert_eq!(err, StatusCode::PRECONDITION_FAILED);

        h.insert("x-gewu-session", app.feed.session.parse().unwrap());
        let status = ai_config(State(app.clone()), h, Bytes::from(r#"{"op":"get"}"#))
            .await
            .unwrap()
            .0;
        assert!(status.get("api_key").is_none());
        assert!(status.get("provider").is_some());
        assert!(status.get("endpoint").is_some());
        drop(app);
        let _ = std::fs::remove_file(path);
        Ok(())
    }
}
