use gewu_engine::Result;
use std::{fs, path::Path, process::Command};

fn preview(path: &Path, scratch: &Path) -> Command {
    let mut cli = Command::new(env!("CARGO_BIN_EXE_gewu-engine"));
    cli.arg(path)
        .arg("restore-preview")
        .env_remove("GEWU_BACKUP_PASSWORD")
        .env("TMPDIR", scratch)
        .env("TEMP", scratch)
        .env("TMP", scratch);
    cli
}

#[test]
fn invalid_or_disabled_preview_does_not_create_a_workspace() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let scratch = dir.path();
    let absent = scratch.join("absent");
    let err = preview(&absent, scratch).output()?;
    assert!(!err.status.success());
    assert!(err.stdout.is_empty());
    let err = String::from_utf8(err.stderr)?;
    #[cfg(not(feature = "backup"))]
    assert!(err.contains("requires the backup component"));
    #[cfg(feature = "backup")]
    assert!(err.contains("usage:"));
    assert!(fs::read_dir(scratch)?.next().is_none());
    Ok(())
}

#[cfg(feature = "backup")]
#[test]
fn exact_scope_dependencies_and_metadata_only_for_both_snapshot_formats() -> Result<()> {
    use gewu_engine::{Change, Command as EngineCommand, Engine, Request, Uuid};
    use serde_json::{Value, json};
    use sha2::{Digest, Sha256};
    use std::collections::BTreeMap;
    const PASSWORD: &str = "synthetic snapshot password";

    fn digest(path: &Path) -> Result<[u8; 32]> {
        Ok(Sha256::digest(fs::read(path)?).into())
    }
    fn artifacts(dir: &Path) -> Result<BTreeMap<String, [u8; 32]>> {
        fs::read_dir(dir)?
            .map(|entry| {
                let entry = entry?;
                Ok((
                    entry.file_name().into_string().unwrap(),
                    digest(&entry.path())?,
                ))
            })
            .collect()
    }

    let dir = tempfile::tempdir()?;
    let root = dir.path();
    let scratch = root.join("temp");
    fs::create_dir(&scratch)?;
    let original = root.join("original.sqlite");
    let mut db = Engine::open(&original)?;
    let scope = Uuid::new_v4();
    let other = Uuid::new_v4();
    let consumer = Uuid::new_v4();
    let moving_note = Uuid::new_v4();
    let imported = Uuid::new_v4();
    let archived = Uuid::new_v4();
    let quiz = Uuid::new_v4();
    let pdf_outside = Uuid::new_v4();
    let pdf_inside = Uuid::new_v4();
    let missing_marker = Uuid::new_v4();
    let mut apply = |change: Value| -> Result<()> {
        db.run(serde_json::from_value(json!({
            "request":Uuid::new_v4(),"command":{"op":"apply","change":change}
        }))?)?;
        Ok(())
    };
    for id in [scope, other] {
        apply(
            json!({"op":"create","book":id,"id":id,"title":"book-title-secret",
                     "content":{"kind":"book"}}),
        )?;
    }
    for (id, book, title, text) in [
        (
            consumer,
            scope,
            "consumer-title-secret",
            format!(
                "text-secret\n[[missing-target-secret]] [[duplicate-name]] [[archived-note-name]]\n<!-- gewu:{missing_marker} -->"
            ),
        ),
        (
            moving_note,
            scope,
            "move-out-name",
            "outside-note-secret".to_owned(),
        ),
        (
            imported,
            other,
            "duplicate-name",
            "moved-in-private-revision".to_owned(),
        ),
        (
            archived,
            scope,
            "archived-note-name",
            "archived-body-secret".to_owned(),
        ),
        (
            Uuid::new_v4(),
            scope,
            "duplicate-name.md",
            "another-body-secret".to_owned(),
        ),
    ] {
        apply(
            json!({"op":"create","id":id,"book":book,"title":title,"content":{"kind":"note","text":text}}),
        )?;
    }
    apply(
        json!({"op":"create","id":quiz,"book":scope,"title":"quiz-title-secret",
                 "content":{"kind":"quiz","source":moving_note,"source_rev":1,"question":"quiz-body-secret",
                            "choices":["one","two"],"answer":0,"explanation":"private explanation"}}),
    )?;
    for change in [
        Change::Move {
            id: imported,
            rev: 1,
            book: scope,
        },
        Change::Move {
            id: moving_note,
            rev: 1,
            book: other,
        },
        Change::Archive {
            id: archived,
            rev: 1,
            archived: true,
        },
    ] {
        db.run(Request {
            request: Uuid::new_v4(),
            command: EngineCommand::Apply { change },
        })?;
    }
    for (index, pdf) in [pdf_outside, pdf_inside].into_iter().enumerate() {
        db.import(
            Uuid::new_v4(),
            pdf,
            scope,
            "filename-secret.pdf".into(),
            b"%PDF-1.7\nattachment-content-secret",
        )?;
        db.run(serde_json::from_value(
            json!({"request":Uuid::new_v4(),"command":{"op":"apply","change":{
                "op":"cite","id":consumer,"rev":index+1,"source":pdf,"selection":{
                    "page_index":0,"quote":"excerpt-secret",
                    "rects":[{"left":1.0,"right":2.0,"top":2.0,"bottom":1.0}]
                }
            }}}),
        )?)?;
    }
    db.run(Request {
        request: Uuid::new_v4(),
        command: EngineCommand::Apply {
            change: Change::Move {
                id: pdf_outside,
                rev: 1,
                book: other,
            },
        },
    })?;

    let archive = root.join("full.gewu");
    let repo = root.join("incremental");
    db.backup(&archive, PASSWORD)?;
    let manifest = db.incremental(&repo, PASSWORD)?;
    let manifest = Path::new(manifest["manifest"].as_str().unwrap());
    drop(db);
    let original_sha = digest(&original)?;
    let archive_sha = digest(&archive)?;
    let blocks_sha = artifacts(&repo)?;
    let mut previous = None;
    for (kind, path) in [("full", archive.as_path()), ("incremental", manifest)] {
        let invoke = |id: &str, pw: Option<&str>| -> Result<std::process::Output> {
            let mut command = preview(path, &scratch);
            command.arg(kind).arg(id);
            if let Some(pw) = pw {
                command.env("GEWU_BACKUP_PASSWORD", pw);
            }
            let result = command.output()?;
            assert!(fs::read_dir(&scratch)?.next().is_none());
            assert_eq!(digest(&archive)?, archive_sha);
            assert_eq!(artifacts(&repo)?, blocks_sha);
            assert_eq!(digest(&original)?, original_sha);
            Ok(result)
        };
        let output = invoke(&scope.to_string(), Some(PASSWORD))?;
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        let text = String::from_utf8(output.stdout)?;
        for secret in [
            "-secret",
            "moved-in-private-revision",
            "duplicate-name",
            "archived-note-name",
            PASSWORD,
            &other.to_string(),
            &moving_note.to_string(),
            &pdf_outside.to_string(),
            &missing_marker.to_string(),
        ] {
            assert!(!text.contains(secret), "leaked disallowed metadata");
        }
        let report: Value = serde_json::from_str(&text)?;
        assert_eq!(report["format"], "gewu-notebook-restore-preview-v1");
        assert_eq!(report["mode"], "preview_only");
        assert_eq!(report["scope"], scope.to_string());
        assert_eq!(report["excluded_history_count"], 1);
        assert_eq!(report["revision_count"], 9);
        let docs = report["documents"].as_array().unwrap();
        assert_eq!(docs.len(), 6);
        let doc = |id: Uuid| docs.iter().find(|d| d["id"] == id.to_string()).unwrap();
        assert_eq!(doc(imported)["revisions"], json!([2]));
        assert_eq!(doc(archived)["archived"], true);
        assert_eq!(doc(consumer)["revisions"], json!([1, 2, 3]));
        assert_eq!(
            report["unresolved"],
            json!({
                "pdf_source":{"outside_notebook":1,"missing":1,"invalid_or_inactive":0},
                "quiz_source":{"outside_notebook":1,"missing":0,"invalid_or_inactive":0},
                "wiki_target":{"missing_in_notebook":2,"ambiguous_in_notebook":1}
            })
        );
        if let Some(other) = previous.replace(report.clone()) {
            assert_eq!(other, report);
        }
        for (id, pw, expected) in [
            (scope.to_string(), None, "GEWU_BACKUP_PASSWORD is not set"),
            (
                scope.to_string(),
                Some("wrong synthetic password"),
                "password",
            ),
            (
                Uuid::new_v4().to_string(),
                Some(PASSWORD),
                "notebook not found",
            ),
            (consumer.to_string(), Some(PASSWORD), "notebook not found"),
            (
                "not a notebook UUID".into(),
                Some(PASSWORD),
                "expected notebook UUID",
            ),
        ] {
            let output = invoke(&id, pw)?;
            assert!(!output.status.success());
            assert!(output.stdout.is_empty());
            let error = String::from_utf8(output.stderr)?;
            assert!(error.contains(expected), "{error}");
            assert!(!error.contains(PASSWORD));
        }
    }

    let corrupt = root.join("tampered.gewu");
    let mut bytes = fs::read(archive)?;
    *bytes.last_mut().unwrap() ^= 1;
    fs::write(&corrupt, &bytes)?;
    let output = preview(&corrupt, &scratch)
        .args(["full", &scope.to_string()])
        .env("GEWU_BACKUP_PASSWORD", PASSWORD)
        .output()?;
    assert!(!output.status.success());
    assert!(output.stdout.is_empty());
    assert_eq!(fs::read(corrupt)?, bytes);
    let block = fs::read_dir(&repo)?
        .filter_map(|e| e.ok().map(|e| e.path()))
        .find(|p| p.extension().is_none())
        .unwrap();
    fs::remove_file(block)?;
    let damaged_sha = artifacts(&repo)?;
    let output = preview(manifest, &scratch)
        .args(["incremental", &scope.to_string()])
        .env("GEWU_BACKUP_PASSWORD", PASSWORD)
        .output()?;
    assert!(!output.status.success());
    assert!(output.stdout.is_empty());
    assert_eq!(artifacts(&repo)?, damaged_sha);
    assert!(fs::read_dir(scratch)?.next().is_none());
    Ok(())
}
