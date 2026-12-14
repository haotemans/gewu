use gewu_engine::{Engine, Result};
use std::{
    fs::OpenOptions,
    io::{self, Write},
};

fn main() -> Result<()> {
    let args: Vec<_> = std::env::args().skip(1).collect();
    let [db, op, rest @ ..] = args.as_slice() else {
        return Err("usage: gewu-engine DB OP".into());
    };
    #[cfg(feature = "backup")]
    if op == "restore" && rest.len() == 1 {
        return gewu_engine::backup::restore(&rest[0], db, &std::env::var("GEWU_BACKUP_PASSWORD")?);
    }
    #[cfg(feature = "backup")]
    if let ("pull", [provider, remote]) = (op.as_str(), rest) {
        return cloud::pull(
            db.as_ref(),
            provider,
            remote,
            &std::env::var("GEWU_BACKUP_PASSWORD")?,
        );
    }
    let mut engine = Engine::open(db)?;
    let result = match (op.as_str(), rest) {
        #[cfg(feature = "backup")]
        ("push", [provider]) => {
            return cloud::push(&engine, provider, &std::env::var("GEWU_BACKUP_PASSWORD")?);
        }
        ("reindex", []) => {
            engine.reindex()?;
            return Ok(());
        }
        #[cfg(feature = "sync")]
        ("sync-note", [id, server]) => tokio::runtime::Runtime::new()?.block_on(
            engine.sync_note(id.parse()?, server, &std::env::var("GEWU_WORKSPACE_TOKEN")?),
        )?,
        ("run", []) => engine.run(serde_json::from_reader(io::stdin())?)?,
        ("query", []) => engine.query(serde_json::from_reader(io::stdin())?)?,
        ("import", [key, id, book, title, path]) => engine.import(
            key.parse()?,
            id.parse()?,
            book.parse()?,
            title.clone(),
            &std::fs::read(path)?,
        )?,
        ("export", [id, path]) => {
            let bytes = engine.export(id.parse()?)?;
            let mut f = OpenOptions::new().create_new(true).write(true).open(path)?;
            f.write_all(&bytes)?;
            f.sync_all()?;
            return Ok(());
        }
        #[cfg(feature = "backup")]
        ("backup", [path]) => {
            engine.backup(path, &std::env::var("GEWU_BACKUP_PASSWORD")?)?;
            return Ok(());
        }
        #[cfg(feature = "ai")]
        ("enqueue", []) => engine.enqueue(&serde_json::from_reader(io::stdin())?)?,
        #[cfg(feature = "ai")]
        ("work", []) => tokio::runtime::Runtime::new()?.block_on(engine.work(None))?,
        #[cfg(feature = "ai")]
        ("jobs", []) => engine.jobs()?,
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
mod server;

#[cfg(feature = "backup")]
mod cloud;
