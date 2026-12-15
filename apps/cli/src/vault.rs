//! A local-only Markdown binding. Scan existing files only, ignore hidden paths
//! and symlinks, never propagate deletion or treat document titles as paths.
use gewu_engine::{Change, Command, Engine, Request, Result, Uuid};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{fs, io::Write, path::Path};

fn scan(dir: &Path, files: &mut Vec<std::path::PathBuf>) -> Result<()> {
    for e in fs::read_dir(dir)? {
        let e = e?;
        if e.file_name().to_string_lossy().starts_with('.') {
            continue;
        }
        if e.file_type()?.is_dir() {
            scan(&e.path(), files)?
        } else if e.file_type()?.is_file()
            && e.path()
                .extension()
                .is_some_and(|x| x.eq_ignore_ascii_case("md"))
        {
            files.push(e.path())
        }
    }
    Ok(())
}
fn hash(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}
pub fn sync(e: &mut Engine, book: Uuid, root: &Path) -> Result<Value> {
    let root = root.canonicalize()?;
    let scope = e.query(gewu_engine::Query::Get {
        id: book,
        version: None,
    })?;
    if scope["archived"] != false || scope["content"]["kind"] != "book" {
        return Err("inactive notebook".into());
    }
    let mut files = vec![];
    scan(&root, &mut files)?;
    let mut report = vec![];
    for path in files {
        let name = path
            .strip_prefix(&root)?
            .to_str()
            .ok_or("non-UTF8 path")?
            .replace(std::path::MAIN_SEPARATOR, "/");
        let id = Uuid::from_bytes(
            Sha256::digest(format!("gewu-vault/{book}/{name}").as_bytes())[..16].try_into()?,
        );
        let binding = Uuid::from_bytes(
            Sha256::digest(format!("{}:{id}", root.display()).as_bytes())[..16].try_into()?,
        );
        let text = fs::read_to_string(&path)?;
        let disk = hash(text.as_bytes());
        let base = e.vault_base(binding)?;
        let mut baseline = disk.clone();
        let state = match e.find_note(id)? {
            None => {
                e.import(Uuid::new_v4(), id, book, name.clone(), text.as_bytes())?;
                "imported"
            }
            Some(d) if d.archived || d.book != book => "detached",
            Some(d) => {
                let content = e.export(id)?;
                let current = hash(&content);

                if current == disk {
                    "unchanged"
                } else if base.as_ref() == Some(&current) {
                    e.run(Request {
                        request: Uuid::new_v4(),
                        command: Command::Apply {
                            change: Change::Edit {
                                id,
                                rev: d.rev,
                                text,
                            },
                        },
                    })?;
                    "imported"
                } else if base.as_ref() == Some(&disk) {
                    // Publish via a same-directory temporary file, retaining an original copy.
                    let parent = path.parent().ok_or("invalid path")?;
                    let mut tmp = tempfile::NamedTempFile::new_in(parent)?;
                    tmp.write_all(&content)?;
                    tmp.as_file().sync_all()?;
                    if fs::symlink_metadata(&path)?.file_type().is_symlink()
                        || fs::read(&path)? != text.as_bytes()
                    {
                        return Err("vault file changed during export".into());
                    }
                    let mut old = tempfile::Builder::new()
                        .prefix(".gewu-original-")
                        .tempfile_in(parent)?;
                    old.write_all(text.as_bytes())?;
                    old.as_file().sync_all()?;
                    old.keep()?;
                    tmp.persist(&path)?;
                    baseline = current;
                    "exported"
                } else {
                    "conflict"
                }
            }
        };
        if matches!(state, "imported" | "unchanged" | "exported")
            && base.as_ref() != Some(&baseline)
        {
            e.vault_mark(binding, &baseline)?;
        }
        if state != "unchanged" {
            report.push(json!({"id":id,"path":name,"state":state}))
        }
    }
    Ok(Value::Array(report))
}
