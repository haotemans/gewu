use gewu_engine::Result;
use std::{fs, path::Path, process::Command};

fn restore(destination: &Path) -> Command {
    let mut cli = Command::new(env!("CARGO_BIN_EXE_gewu-engine"));
    cli.arg(destination)
        .arg("restore-notebook")
        .env_remove("GEWU_BACKUP_PASSWORD");
    cli
}

#[test]
fn malformed_or_disabled_invocation_never_creates_the_database() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let out = dir.path().join("no.sqlite");
    let result = restore(&out).output()?;
    let error = String::from_utf8(result.stderr)?;
    #[cfg(feature = "backup")]
    assert!(error.contains("usage:"));
    #[cfg(not(feature = "backup"))]
    assert!(error.contains("requires the backup component"));
    assert!(!result.status.success());
    assert!(fs::read_dir(dir.path())?.next().is_none());
    Ok(())
}

#[cfg(feature = "backup")]
mod enabled {
    use super::*;
    use gewu_engine::{Change, Command as EngineCommand, Content, Engine, Query, Request, Uuid};
    use sha2::{Digest, Sha256};

    const PASSWORD: &str = "synthetic isolated password";

    fn run(db: &mut Engine, command: EngineCommand) -> Result<()> {
        db.run(Request {
            request: Uuid::new_v4(),
            command,
        })?;
        Ok(())
    }

    fn apply(db: &mut Engine, change: Change) -> Result<()> {
        run(db, EngineCommand::Apply { change })
    }

    fn book(db: &mut Engine) -> Result<Uuid> {
        let id = Uuid::new_v4();
        apply(
            db,
            Change::Create {
                id,
                book: id,
                title: "合成笔记本".into(),
                content: Content::Book,
            },
        )?;
        Ok(id)
    }

    fn note(db: &mut Engine, book: Uuid, text: &str) -> Result<Uuid> {
        named_note(db, book, "中文.md", text)
    }

    fn named_note(db: &mut Engine, book: Uuid, title: &str, text: &str) -> Result<Uuid> {
        let id = Uuid::new_v4();
        apply(
            db,
            Change::Create {
                id,
                book,
                title: title.into(),
                content: Content::Note { text: text.into() },
            },
        )?;
        Ok(id)
    }

    #[test]
    fn both_formats_make_an_independent_editable_notebook_and_preserve_inputs() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path();
        let live = root.join("source.sqlite");
        let mut db = Engine::open(&live)?;
        let selected = book(&mut db)?;
        let other = book(&mut db)?;
        let previous = "# 原文\r\n平常 Markdown";
        let current = "# 修改\n复原测试词，参见 [[目标.MD|按实例]]";
        let linked = named_note(&mut db, selected, "目标.md", "# 目标真身")?;
        let duplicate_abroad = named_note(&mut db, other, "目标.md", "unrelated")?;
        let doc = note(&mut db, selected, previous)?;
        apply(
            &mut db,
            Change::Edit {
                id: doc,
                rev: 1,
                text: current.into(),
            },
        )?;
        let file = Uuid::new_v4();
        let original_bytes = vec![0x9a; 2 * 1024 * 1024 + 13];
        db.import(
            Uuid::new_v4(),
            file,
            selected,
            "选中原件.bin".into(),
            &original_bytes,
        )?;
        apply(
            &mut db,
            Change::Archive {
                id: file,
                rev: 1,
                archived: true,
            },
        )?;
        let foreign = Uuid::new_v4();
        let outside = b"outside-notebook-unique-plaintext";
        db.import(
            Uuid::new_v4(),
            foreign,
            other,
            "foreign.bin".into(),
            outside,
        )?;

        let references = db.query(Query::References { id: doc })?;
        let links = references.as_array().unwrap();
        assert_eq!(links.len(), 1);
        assert_eq!(links[0]["target"], linked.to_string());
        assert_eq!(links[0]["alias"], "按实例");
        assert_eq!(links[0]["source_rev"], 2);
        let backlinks = db.query(Query::References { id: linked })?;
        assert_eq!(backlinks.as_array().unwrap().len(), 1);
        assert_eq!(backlinks[0]["source"], doc.to_string());
        let full = root.join("full.gewu");
        let repo = root.join("repo");
        db.backup(&full, PASSWORD)?;
        let info = db.incremental(&repo, PASSWORD)?;
        let inc = Path::new(info["manifest"].as_str().unwrap());
        drop(db);
        let hash = |p: &Path| -> Result<[u8; 32]> { Ok(Sha256::digest(fs::read(p)?).into()) };
        let source_hash = hash(&live)?;
        let full_hash = hash(&full)?;
        let before: Vec<_> = fs::read_dir(&repo)?
            .map(|e| -> Result<_> {
                let path = e?.path();
                Ok((path.clone(), hash(&path)?))
            })
            .collect::<Result<_>>()?;
        for (kind, input) in [("full", full.as_path()), ("incremental", inc)] {
            let target = root.join(format!("{kind}-workspace"));
            let dest = target.join("workspace.sqlite");
            let attempt = |root: &Path| {
                restore(root)
                    .arg(kind)
                    .arg(input)
                    .arg(selected.to_string())
                    .env("GEWU_BACKUP_PASSWORD", PASSWORD)
                    .output()
            };
            let output = attempt(&target)?;
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
            assert!(output.stdout.is_empty());
            let dest_hash = hash(&dest)?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                assert_eq!(target.metadata()?.permissions().mode() & 0o077, 0);
            }
            let now = attempt(&target)?;
            assert!(!now.status.success());
            assert!(String::from_utf8(now.stderr)?.contains("already exists"));
            assert_eq!(hash(&dest)?, dest_hash);
            if kind == "incremental" {
                assert!(!attempt(&repo.join("not-inside"))?.status.success());
                assert!(!repo.join("not-inside").exists());
            }
            Engine::check_workspace(&dest, true)?;
            assert!(
                !fs::read(&dest)?
                    .windows(outside.len())
                    .any(|w| w == outside)
            );
            let mut copy = Engine::open(&dest)?;
            assert_eq!(copy.query(Query::References { id: doc })?, references);
            assert_eq!(copy.query(Query::References { id: linked })?, backlinks);
            assert!(
                copy.query(Query::Get {
                    id: duplicate_abroad,
                    version: None
                })
                .is_err()
            );
            for (version, text) in [(1, previous), (2, current)] {
                assert_eq!(
                    copy.query(Query::Get {
                        id: doc,
                        version: Some(version)
                    })?["content"]["text"],
                    text
                );
            }
            assert_eq!(
                copy.query(Query::Get {
                    id: file,
                    version: None
                })?["archived"],
                true
            );
            assert_eq!(copy.export(file)?, original_bytes);
            assert!(
                copy.query(Query::Get {
                    id: foreign,
                    version: None
                })
                .is_err()
            );
            assert!(
                copy.query(Query::Get {
                    id: other,
                    version: None
                })
                .is_err()
            );
            let hits = copy.query(Query::Search {
                book: Some(selected),
                text: "复原测试词".into(),
                archived: false,
                after: None,
            })?;
            assert!(
                hits.as_array()
                    .is_some_and(|items| items.iter().any(|d| d["id"] == doc.to_string()))
            );
            apply(
                &mut copy,
                Change::Edit {
                    id: doc,
                    rev: 2,
                    text: "独立的新编辑".into(),
                },
            )?;
            assert_eq!(
                copy.query(Query::Get {
                    id: doc,
                    version: None
                })?["rev"],
                3
            );
            assert!(
                copy.query(Query::References { id: doc })?
                    .as_array()
                    .unwrap()
                    .is_empty()
            );
            assert_eq!(
                copy.query(Query::Get {
                    id: doc,
                    version: Some(2)
                })?["content"]["text"],
                current
            );
            assert_eq!(hash(&live)?, source_hash);
            assert_eq!(hash(&full)?, full_hash);
            assert_eq!(fs::read_dir(&repo)?.count(), before.len());
            for (path, digest) in &before {
                assert_eq!(hash(path)?, *digest);
            }
        }
        // A name reused around hostile SQLite entries must be rejected
        // before opening SQLite, and never touch those existing entries.
        let occupied = root.join("existing-dir");
        fs::create_dir(&occupied)?;
        let wal = occupied.join("workspace.sqlite-wal");
        fs::create_dir(&wal)?;
        fs::write(wal.join("keep"), b"wal directory")?;
        fs::write(occupied.join("workspace.sqlite-shm"), b"shm file")?;
        #[cfg(unix)]
        std::os::unix::fs::symlink("nonexistent", occupied.join("workspace.sqlite-journal"))?;
        #[cfg(not(unix))]
        fs::write(occupied.join("workspace.sqlite-journal"), b"journal file")?;
        let result = restore(&occupied)
            .arg("full")
            .arg(&full)
            .arg(selected.to_string())
            .env("GEWU_BACKUP_PASSWORD", PASSWORD)
            .output()?;
        assert!(!result.status.success());
        assert!(String::from_utf8(result.stderr)?.contains("destination already exists"));
        assert!(!occupied.join("workspace.sqlite").exists());
        assert_eq!(fs::read(wal.join("keep"))?, b"wal directory");
        assert_eq!(
            fs::read(occupied.join("workspace.sqlite-shm"))?,
            b"shm file"
        );
        #[cfg(unix)]
        assert_eq!(
            fs::read_link(occupied.join("workspace.sqlite-journal"))?,
            Path::new("nonexistent")
        );
        #[cfg(not(unix))]
        assert_eq!(
            fs::read(occupied.join("workspace.sqlite-journal"))?,
            b"journal file"
        );
        Ok(())
    }

    #[test]
    fn history_and_related_state_fail_closed_even_after_links_removed() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path();
        let output = root.join("out");
        fs::create_dir(&output)?;
        let target = output.join("never");
        let cause = [
            ("moved-out", "cross-notebook revision history"),
            (
                "historical-link",
                "does not support WikiLinks in archived or historical revisions",
            ),
            ("other-book-state", "relationships or state unsupported"),
        ];
        for (label, msg) in cause {
            let mut db = Engine::open(root.join(format!("{label}.sqlite")))?;
            let selected = book(&mut db)?;
            let other = book(&mut db)?;
            let id = note(
                &mut db,
                selected,
                if label == "historical-link" {
                    "[[old-link]]"
                } else {
                    "new plaintext"
                },
            )?;
            match label {
                "moved-out" => apply(
                    &mut db,
                    Change::Move {
                        id,
                        rev: 1,
                        book: other,
                    },
                )?,
                "historical-link" => {
                    named_note(&mut db, selected, "old-link", "old target still exists")?;
                    let before = db.query(Query::References { id })?;
                    assert_eq!(before[0]["state"], "resolved");
                    apply(
                        &mut db,
                        Change::Edit {
                            id,
                            rev: 1,
                            text: "no live links".into(),
                        },
                    )?;
                }
                "other-book-state" => run(
                    &mut db,
                    EngineCommand::Remember {
                        book: other,
                        name: "private".into(),
                        body: Some("unrelated state".into()),
                    },
                )?,
                _ => unreachable!(),
            }
            let file = root.join(format!("{label}.gewu"));
            db.backup(&file, PASSWORD)?;
            let mut attempts = vec![(selected, PASSWORD, msg)];
            if label == "historical-link" {
                attempts.push((
                    selected,
                    "wrong password fixture",
                    "incorrect password or damaged backup",
                ));
            }
            for (scope, pw, reason) in attempts {
                let before = fs::read(&file)?;
                let result = restore(&target)
                    .arg("full")
                    .arg(&file)
                    .arg(scope.to_string())
                    .env("GEWU_BACKUP_PASSWORD", pw)
                    .output()?;
                assert!(!result.status.success());
                assert!(result.stdout.is_empty());
                assert!(String::from_utf8(result.stderr)?.contains(reason));
                assert!(fs::read_dir(&output)?.next().is_none());
                assert_eq!(fs::read(&file)?, before);
            }
        }
        Ok(())
    }

    #[test]
    fn both_formats_reject_ambiguous_missing_foreign_only_and_archived_wiki_targets() -> Result<()>
    {
        let dir = tempfile::tempdir()?;
        let root = dir.path();
        let out = root.join("out");
        fs::create_dir(&out)?;
        for case in [
            "foreign-only",
            "ambiguous",
            "archived-target",
            "archived-source",
        ] {
            let mut db = Engine::open(root.join(format!("{case}.sqlite")))?;
            let selected = book(&mut db)?;
            let other = book(&mut db)?;
            let id = note(&mut db, selected, "参见 [[目标]]")?;
            let reason = if case == "archived-source" {
                "archived or historical revisions"
            } else {
                "missing, inactive or ambiguous same-notebook WikiLink target"
            };
            if case == "foreign-only" {
                named_note(&mut db, other, "目标", "foreign only")?;
            } else {
                let target = named_note(&mut db, selected, "目标", "target")?;
                if case == "ambiguous" {
                    named_note(&mut db, selected, "目标.md", "same normalized name")?;
                }
                if case == "archived-target" || case == "archived-source" {
                    let archived = if case == "archived-target" {
                        target
                    } else {
                        id
                    };
                    apply(
                        &mut db,
                        Change::Archive {
                            id: archived,
                            rev: 1,
                            archived: true,
                        },
                    )?;
                }
            }
            let archive = root.join(format!("{case}.gewu"));
            db.backup(&archive, PASSWORD)?;
            let repo = root.join(format!("{case}-repo"));
            let value = db.incremental(&repo, PASSWORD)?;
            let manifest = Path::new(value["manifest"].as_str().unwrap());
            for (kind, source) in [("full", archive.as_path()), ("incremental", manifest)] {
                let bytes = fs::read(source)?;
                let result = restore(&out.join("refused"))
                    .arg(kind)
                    .arg(source)
                    .arg(selected.to_string())
                    .env("GEWU_BACKUP_PASSWORD", PASSWORD)
                    .output()?;
                let error = String::from_utf8(result.stderr)?;
                assert!(!result.status.success(), "{case} returned success");
                assert!(result.stdout.is_empty());
                assert!(error.contains(reason), "{case}: {error}");
                assert_eq!(fs::read(source)?, bytes);
                assert!(fs::read_dir(&out)?.next().is_none());
            }
        }
        Ok(())
    }
}
