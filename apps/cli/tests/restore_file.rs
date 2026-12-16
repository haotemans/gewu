//! Restore through the real command parser, including when backup is absent.
use gewu_engine::Result;
use std::{fs, process::Command};

fn command(output: &std::path::Path) -> Command {
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_gewu-engine"));
    cmd.arg(output)
        .arg("restore-file")
        .env_remove("GEWU_BACKUP_PASSWORD");
    cmd
}

#[test]
fn invalid_invocation_never_initializes_the_output_as_sqlite() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let target = dir.path().join("uncreated");
    assert!(!command(&target).output()?.status.success());
    assert!(
        !command(&target)
            .args(["full", "missing", "26d44baf-3607-49ce-829d-ff0ab7574826"])
            .output()?
            .status
            .success()
    );
    assert!(fs::read_dir(dir.path())?.next().is_none());
    Ok(())
}

#[cfg(feature = "backup")]
#[test]
fn extract_authenticated_revision_to_new_file_only() -> Result<()> {
    use gewu_engine::{Change, Command, Content, Engine, Request, Uuid};
    use std::path::Path;
    const PASSWORD: &str = "synthetic test only";
    let dir = tempfile::tempdir()?;
    let root = dir.path();
    let book = Uuid::new_v4();
    let note = Uuid::new_v4();
    let file = Uuid::new_v4();
    let old = "# 历史\r\n[[不改写]]";
    let latest = "# 当前\n";
    let original = vec![0xab; 1024 * 1024 + 33];
    let db = root.join("original.sqlite");
    let mut source = Engine::open(&db)?;
    let apply = |change| Request {
        request: Uuid::new_v4(),
        command: Command::Apply { change },
    };
    source.run(apply(Change::Create {
        id: book,
        book,
        title: "私有".into(),
        content: Content::Book,
    }))?;
    source.import(
        Uuid::new_v4(),
        note,
        book,
        "../ignored.md".into(),
        old.as_bytes(),
    )?;
    source.run(apply(Change::Edit {
        id: note,
        rev: 1,
        text: latest.into(),
    }))?;
    source.import(Uuid::new_v4(), file, book, "file.bin".into(), &original)?;
    source.run(apply(Change::Archive {
        id: file,
        rev: 1,
        archived: true,
    }))?;
    let full = root.join("full.gewu");
    source.backup(&full, PASSWORD)?;
    let info = source.incremental(&root.join("blocks"), PASSWORD)?;
    let inc = Path::new(info["manifest"].as_str().unwrap());
    assert!(info["blocks"].as_u64().unwrap() > 1);
    drop(source);
    fs::remove_file(&db)?;

    for (mode, path) in [("full", full.as_path()), ("incremental", inc)] {
        let out = root.join(mode);
        fs::create_dir(&out)?;
        let target = out.join("恢复 副本");
        let attempt = |doc: Uuid, rev: &[&str], password: Option<&str>| -> Result<bool> {
            let mut cmd = command(&target);
            if let Some(secret) = password {
                cmd.env("GEWU_BACKUP_PASSWORD", secret);
            }
            let result = cmd
                .arg(mode)
                .arg(path)
                .arg(doc.to_string())
                .args(rev)
                .output()?;
            assert!(result.stdout.is_empty());
            if let Some(secret) = password {
                assert!(!String::from_utf8_lossy(&result.stderr).contains(secret));
            }
            Ok(result.status.success())
        };
        for (id, rev, bytes) in [
            (note, &["1"][..], old.as_bytes()),
            (note, &[][..], latest.as_bytes()),
            (file, &[][..], original.as_slice()),
        ] {
            assert!(attempt(id, rev, Some(PASSWORD))?);
            assert_eq!(fs::read(&target)?, bytes);
            fs::remove_file(&target)?;
        }
        fs::write(&target, b"keep")?;
        assert!(!attempt(note, &[], Some(PASSWORD))?);
        assert_eq!(fs::read(&target)?, b"keep");
        fs::remove_file(&target)?;
        assert!(!attempt(note, &[], None)?);
        assert!(!attempt(note, &[], Some("wrong test password"))?);
        assert!(!attempt(book, &[], Some(PASSWORD))?);
        assert!(!attempt(note, &["0"], Some(PASSWORD))?);
        assert!(!attempt(note, &["3"], Some(PASSWORD))?);
        if mode == "full" {
            let mut bytes = fs::read(path)?;
            *bytes.last_mut().unwrap() ^= 1;
            fs::write(path, bytes)?;
        } else {
            let block = fs::read_dir(root.join("blocks"))?
                .filter_map(|item| item.ok().map(|e| e.path()))
                .find(|p| p.extension().is_none())
                .unwrap();
            fs::remove_file(block)?;
        }
        assert!(!attempt(note, &[], Some(PASSWORD))?);
        assert!(fs::read_dir(out)?.next().is_none());
        assert!(!root.join("ignored.md").exists());
    }
    Ok(())
}
