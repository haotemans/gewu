#[cfg(feature = "mcp")]
mod mcp;
#[cfg(feature = "media")]
mod media;
#[cfg(feature = "scholar")]
mod scholar;
mod vault;
use gewu_engine::{Engine, Result};
use std::io;

fn main() -> Result<()> {
    let args: Vec<_> = std::env::args().skip(1).collect();
    let [db, op, rest @ ..] = args.as_slice() else {
        return Err("usage: gewu-engine DB OP".into());
    };
    if op == "check" && rest.is_empty() {
        println!("{}", Engine::check_workspace(db.as_ref(), true)?);
        return Ok(());
    }
    // The first path is an encrypted input, never a workspace to initialize.
    if op == "restore-preview" {
        #[cfg(not(feature = "backup"))]
        return Err("restore-preview requires the backup component".into());
        #[cfg(feature = "backup")]
        {
            let [kind, book] = rest else {
                return Err(
                    "usage: gewu-engine SNAPSHOT restore-preview full|incremental BOOK_ID".into(),
                );
            };
            let preview = snapshot(kind, db)?.preview_notebook(book, &backup_password()?)?;
            println!("{preview}");
            return Ok(());
        }
    }
    if op == "restore-notebook" {
        #[cfg(not(feature = "backup"))]
        return Err("restore-notebook requires the backup component".into());
        #[cfg(feature = "backup")]
        {
            let [kind, source, book] = rest else {
                return Err(
                    "usage: gewu-engine NEW_DIR restore-notebook full|incremental SNAPSHOT BOOK_ID"
                        .into(),
                );
            };
            return snapshot(kind, source)?.restore_notebook(
                book,
                db.as_ref(),
                &backup_password()?,
            );
        }
    }
    // Even an unavailable feature or malformed restore invocation must never
    // create an empty SQLite workspace at the requested export path.
    if op == "restore-file" {
        #[cfg(not(feature = "backup"))]
        return Err("restore-file requires the backup component".into());
        #[cfg(feature = "backup")]
        {
            let [kind, source, id, tail @ ..] = rest else {
                return Err(
                    "usage: gewu-engine OUTPUT restore-file full|incremental SNAPSHOT ID [REV]"
                        .into(),
                );
            };
            let revision = match tail {
                [] => None,
                [rev] => Some(rev.parse()?),
                _ => return Err("expected at most one revision".into()),
            };
            return snapshot(kind, source)?.restore_file(
                id,
                revision,
                db.as_ref(),
                &backup_password()?,
            );
        }
    }
    #[cfg(feature = "backup")]
    if let ("restore-incremental", [manifest]) = (op.as_str(), rest) {
        return gewu_engine::backup::incremental::restore(
            manifest.as_ref(),
            db.as_ref(),
            &backup_password()?,
        );
    }
    #[cfg(feature = "backup")]
    if op == "restore" && rest.len() == 1 {
        return gewu_engine::backup::restore(&rest[0], db, &backup_password()?);
    }
    #[cfg(feature = "backup")]
    if let ("pull", [provider, remote]) = (op.as_str(), rest) {
        return cloud::pull(db.as_ref(), provider, remote, &backup_password()?);
    }
    #[cfg(feature = "scholar")]
    if let ("crossref", [term]) = (op.as_str(), rest) {
        println!(
            "{}",
            tokio::runtime::Runtime::new()?.block_on(scholar::crossref(term))?
        );
        return Ok(());
    }
    if matches!(
        op.as_str(),
        "backup"
            | "backup-every"
            | "push"
            | "push-verified"
            | "export"
            | "query"
            | "pdf-page"
            | "cite-range"
            | "reindex"
            | "ai"
            | "work"
            | "enqueue"
            | "jobs"
            | "job-steps"
            | "pause"
            | "resume"
            | "retry-review"
            | "recover-jobs"
            | "reset"
            | "vectorize"
            | "similar"
            | "cancel"
            | "mcp"
            | "tool"
            | "media"
            | "watch"
            | "vault"
            | "extract"
            | "ocr"
            | "incremental"
            | "merge-snapshot"
    ) && !std::path::Path::new(db).is_file()
    {
        return Err("workspace does not exist".into());
    }
    let mut engine = Engine::open(db)?;
    let result = match (op.as_str(), rest) {
        #[cfg(feature = "backup")]
        ("push" | "push-verified", [provider]) => {
            return cloud::push(
                &engine,
                provider,
                &backup_password()?,
                op == "push-verified",
            );
        }
        ("extract", [id]) => engine.extract(id.parse()?, None)?,
        ("ocr", [id, language]) => engine.extract(id.parse()?, Some(language))?,
        ("vault", [book, path]) => vault::sync(&mut engine, book.parse()?, path.as_ref())?,
        ("watch", [book, path]) => {
            let book = book.parse()?;
            loop {
                let changes = vault::sync(&mut engine, book, path.as_ref())?;
                if changes != serde_json::json!([]) {
                    println!("{changes}")
                }
                let config = engine.query(gewu_engine::Query::Settings { book: Some(book) })?;
                std::thread::sleep(std::time::Duration::from_millis(
                    config["autosave_ms"].as_u64().ok_or("invalid interval")?,
                ));
            }
        }
        #[cfg(feature = "backup")]
        ("incremental", [dir]) => engine.incremental(dir.as_ref(), &backup_password()?)?,
        #[cfg(feature = "backup")]
        ("merge-snapshot", [manifest]) => {
            engine.merge_snapshot(manifest.as_ref(), &backup_password()?)?
        }
        #[cfg(feature = "mcp")]
        ("mcp", [book]) => return mcp::serve(&engine, book.parse()?, "search,read_note,schedule"),
        #[cfg(feature = "mcp")]
        ("mcp", [book, flag, allow]) if flag == "--tools" => {
            return mcp::serve(&engine, book.parse()?, allow);
        }
        #[cfg(feature = "mcp")]
        ("tool", [book, flag, allow]) if flag == "--tools" => {
            mcp::once(&engine, book.parse()?, allow)?
        }

        #[cfg(feature = "media")]
        ("media", [id, voice, target]) => {
            return media::render(&engine, id.parse()?, voice, target.as_ref());
        }
        #[cfg(feature = "scholar")]
        ("vectorize", [book, id, rev, part, model]) => {
            tokio::runtime::Runtime::new()?.block_on(scholar::vectorize(
                &mut engine,
                book.parse()?,
                gewu_engine::Selection {
                    id: id.parse()?,
                    rev: rev.parse()?,
                    part: part.parse()?,
                    quote: None,
                },
                model.clone(),
            ))?
        }
        #[cfg(feature = "scholar")]
        ("similar", [book, model, text]) => tokio::runtime::Runtime::new()?.block_on(
            scholar::similar(&engine, book.parse()?, model.clone(), text.clone()),
        )?,
        ("reindex", []) => {
            engine.reindex()?;
            return Ok(());
        }
        #[cfg(feature = "sync")]
        ("sync-collection", [book, kind, server]) => {
            let selected = match kind.as_str() {
                "files" => gewu_engine::collection::Kind::Files,
                "chats" => gewu_engine::collection::Kind::Chats,
                _ => return Err("select files or chats".into()),
            };
            tokio::runtime::Runtime::new()?.block_on(engine.sync_collection(
                book.parse()?,
                selected,
                server,
                &std::env::var("GEWU_WORKSPACE_TOKEN")?,
            ))?
        }
        #[cfg(feature = "sync")]
        ("sync-links", [id, server]) => tokio::runtime::Runtime::new()?.block_on(
            engine.sync_links(id.parse()?, server, &std::env::var("GEWU_WORKSPACE_TOKEN")?),
        )?,
        #[cfg(feature = "sync")]
        ("sync-note", [id, server]) => tokio::runtime::Runtime::new()?.block_on(
            engine.sync_note(id.parse()?, server, &std::env::var("GEWU_WORKSPACE_TOKEN")?),
        )?,
        ("pdf-page", [id, index]) => engine.pdf_page(id.parse()?, index.parse()?)?,
        ("cite-range", []) => engine.cite_range(serde_json::from_reader(io::stdin())?)?,
        ("run", []) => engine.run(serde_json::from_reader(io::stdin())?)?,
        ("query", []) => engine.query(serde_json::from_reader(io::stdin())?)?,
        ("import", [key, id, book, title, path]) => engine.import_path(
            key.parse()?,
            id.parse()?,
            book.parse()?,
            title.clone(),
            path.as_ref(),
        )?,
        ("export", [id, path]) => {
            let path = std::path::Path::new(path);
            let parent = path
                .parent()
                .filter(|p| !p.as_os_str().is_empty())
                .unwrap_or(std::path::Path::new("."));
            let mut stage = tempfile::NamedTempFile::new_in(parent)?;
            engine.export_to(id.parse()?, &mut stage)?;
            stage.as_file().sync_all()?;
            stage.persist_noclobber(path)?;
            return Ok(());
        }
        #[cfg(feature = "backup")]
        ("backup-every", [directory, seconds]) => {
            let interval: u64 = seconds.parse()?;
            if interval < 60 {
                return Err("minimum interval 60 seconds".into());
            }
            let password = backup_password()?;
            loop {
                let name = format!(
                    "gewu-{}-{}.gewu",
                    std::time::SystemTime::now()
                        .duration_since(std::time::UNIX_EPOCH)?
                        .as_secs(),
                    gewu_engine::Uuid::new_v4()
                );
                let path = std::path::Path::new(directory).join(name);
                engine.backup(&path, &password)?;
                let test = tempfile::tempdir()?;
                gewu_engine::backup::restore(&path, test.path().join("verify.sqlite"), &password)?;
                eprintln!("verified {}", path.display());
                std::thread::sleep(std::time::Duration::from_secs(interval));
            }
        }
        #[cfg(feature = "backup")]
        ("backup", [path]) => {
            engine.backup(path, &backup_password()?)?;
            return Ok(());
        }
        #[cfg(feature = "ai")]
        ("enqueue", []) => engine.enqueue(&serde_json::from_reader(io::stdin())?)?,
        #[cfg(feature = "ai")]
        ("work", []) => tokio::runtime::Runtime::new()?.block_on(engine.work(None))?,
        #[cfg(feature = "ai")]
        ("work", [id]) => {
            tokio::runtime::Runtime::new()?.block_on(engine.work(Some(id.parse()?)))?
        }
        #[cfg(feature = "ai")]
        ("jobs", []) => engine.jobs()?,
        #[cfg(feature = "ai")]
        ("job-steps", [id]) => engine.job_steps(id.parse()?)?,
        #[cfg(feature = "ai")]
        ("pause", [id]) => {
            engine.pause_job(id.parse()?)?;
            return Ok(());
        }
        #[cfg(feature = "ai")]
        ("resume", [id]) => {
            engine.resume_job(id.parse()?)?;
            return Ok(());
        }
        #[cfg(feature = "ai")]
        ("retry-review", [id, ack]) if ack == "--accept-possible-charge" => {
            engine.retry_interrupted_review(id.parse()?)?;
            return Ok(());
        }
        ("recover-jobs", []) => serde_json::json!({"failed":engine.recover_jobs()?}),
        #[cfg(feature = "ai")]
        ("cancel", [id]) => {
            engine.cancel_job(id.parse()?)?;
            return Ok(());
        }
        #[cfg(feature = "ai")]
        ("reset", [id]) => {
            engine.reset_job(id.parse()?)?;
            return Ok(());
        }
        #[cfg(feature = "ai")]
        ("ai", []) => tokio::runtime::Runtime::new()?
            .block_on(engine.ask(serde_json::from_reader(io::stdin())?))?,
        #[cfg(feature = "server")]
        ("serve", []) => return server::serve(engine),
        _ => return Err("unknown operation or arguments".into()),
    };
    println!("{result}");
    Ok(())
}
#[cfg(feature = "server")]
use gewu_server_host as server;

#[cfg(feature = "backup")]
use gewu_cloud as cloud;

#[cfg(feature = "backup")]
fn backup_password() -> Result<String> {
    // main's Termination prints errors with Debug. VarError::NotUnicode
    // retains the raw environment value, so never propagate it.
    use std::env::VarError;
    std::env::var("GEWU_BACKUP_PASSWORD").map_err(|error| {
        match error {
            VarError::NotPresent => "GEWU_BACKUP_PASSWORD is not set",
            VarError::NotUnicode(_) => "GEWU_BACKUP_PASSWORD must be valid UTF-8",
        }
        .into()
    })
}

#[cfg(feature = "backup")]
fn snapshot<'a>(kind: &str, source: &'a str) -> Result<gewu_engine::backup::Snapshot<'a>> {
    use gewu_engine::backup::Snapshot;
    match kind {
        "full" => Ok(Snapshot::Full(source.as_ref())),
        "incremental" => Ok(Snapshot::Incremental(source.as_ref())),
        _ => Err("expected full or incremental".into()),
    }
}
