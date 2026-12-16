//! Authenticated snapshots can still contain a broken workspace. Inject damage
//! into a disposable source *before* sealing it so AEAD verification succeeds.
use gewu_backup::{Snapshot, backup, incremental, restore};
use gewu_storage::{Result, files, open};
use rusqlite::{Connection, params};
use serde_json::json;
use std::{fs, path::Path};

const PASSWORD: &str = "synthetic test only";
const DOC: &str = "26d44baf-3607-49ce-829d-ff0ab7574826";
const BOOK: &str = "b36aec08-19cb-4df0-8d1f-dedf695b347a";
const ORIGINAL: &[u8] = b"nonempty original";

fn fixture(path: &Path) -> Result<Connection> {
    let db = open(path)?;
    let (digest, size) = files::transfer(ORIGINAL, std::io::sink())?;
    files::insert(&db, ORIGINAL, &digest, size)?;
    for (id, kind, rev) in [
        (BOOK, json!({"kind":"book"}), 1),
        (DOC, json!({"kind":"file","digest":digest}), 1),
        (DOC, json!({"kind":"file","digest":digest}), 2),
    ] {
        let archived = rev == 2;
        let data = json!({"id":id,"book":BOOK,"rev":rev,"title":id,
            "archived":archived,"content":kind});
        db.execute(
            "INSERT INTO versions VALUES(?,?,?,?)",
            params![id, rev, data.to_string(), format!("{id}-{rev}")],
        )?;
        db.execute(
            "INSERT INTO heads(id,book,rev,archived,title,body) VALUES(?1,?2,?3,?4,?1,'')
            ON CONFLICT(id) DO UPDATE SET rev=excluded.rev,archived=excluded.archived",
            params![id, BOOK, rev, archived],
        )?;
    }
    Ok(db)
}

#[test]
fn authenticated_corrupt_workspaces_are_never_published() -> Result<()> {
    let cases = [
        ("DELETE FROM blobs", "missing original file"),
        ("UPDATE blobs SET bytes=x'0001'", "corrupted original file"),
        (
            "UPDATE versions SET data=json_set(data,'$.content.digest','missing') WHERE rev=1 AND json_extract(data,'$.content.kind')='file'",
            "missing original file",
        ),
        (
            "UPDATE heads SET title='wrong'",
            "head and document revision disagree",
        ),
        (
            "UPDATE heads SET rev=1 WHERE rev=2",
            "missing or stale head revision",
        ),
        (
            "PRAGMA foreign_keys=OFF; INSERT INTO annotations(doc,rev) VALUES('absent',42)",
            "broken foreign key",
        ),
    ];
    for (mutation, reason) in cases {
        let temp = tempfile::tempdir()?;
        let dir = temp.path();
        let db = fixture(&dir.join("original"))?;
        db.execute_batch(mutation)?;
        let out = dir.join("out");
        fs::create_dir(&out)?;
        let target = out.join("new.sqlite");
        let archive = dir.join("backup.gewu");
        backup(&db, &archive, PASSWORD)?;
        let err = restore(&archive, &target, PASSWORD).unwrap_err();
        assert_eq!(err.to_string(), reason);
        assert!(fs::read_dir(&out)?.next().is_none());
        let info = incremental::save(&db, &dir.join("repo"), PASSWORD)?;
        let manifest = Path::new(info["manifest"].as_str().unwrap());
        let err = incremental::restore(manifest, &target, PASSWORD).unwrap_err();
        assert_eq!(err.to_string(), reason);
        // A valid selected attachment is not a shortcut around a broken
        // workspace: even unrelated foreign key damage must fail closed.
        if reason == "broken foreign key" {
            for snapshot in [Snapshot::Full(&archive), Snapshot::Incremental(manifest)] {
                let err = snapshot
                    .restore_file(DOC, Some(1), &target, PASSWORD)
                    .unwrap_err();
                assert_eq!(err.to_string(), reason);
            }
        }
        assert!(fs::read_dir(&out)?.next().is_none());
        // Preview uses the same verification gate. It must not return any
        // index when even an unrelated relationship has been damaged.
        if reason == "broken foreign key" {
            for snapshot in [Snapshot::Full(&archive), Snapshot::Incremental(manifest)] {
                assert_eq!(
                    snapshot
                        .preview_notebook(BOOK, PASSWORD)
                        .unwrap_err()
                        .to_string(),
                    reason
                );
            }
        }
    }
    Ok(())
}

#[test]
fn valid_archived_file_round_trips_without_checkpoints_or_job_resumption() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let dir = temp.path();
    let db = fixture(&dir.join("original"))?;
    db.execute_batch(
        "INSERT INTO jobs(id,body,state,lease) VALUES('job','{}','paused','lease');
        INSERT INTO jobs(id,body,state,lease) VALUES('review','{\"task\":{\"role\":\"dialogue\",\"review\":true}}','failed',NULL);
        INSERT INTO agent_steps(job,attempt,step,input_hash,state,output)
          VALUES('job',1,'synthetic','fixture','done','private-step-sentinel');",
    )?;
    let archive = dir.join("backup.gewu");
    backup(&db, &archive, PASSWORD)?;
    let info = incremental::save(&db, &dir.join("repo"), PASSWORD)?;
    let manifest = Path::new(info["manifest"].as_str().unwrap());
    let full = dir.join("full.sqlite");
    let inc = dir.join("incremental.sqlite");
    restore(&archive, &full, PASSWORD)?;
    incremental::restore(manifest, &inc, PASSWORD)?;
    assert!(db.prepare("SELECT 1 FROM agent_steps")?.exists([])?);
    assert!(
        db.prepare("SELECT 1 FROM jobs WHERE state='paused'")?
            .exists([])?
    );
    for path in [full, inc] {
        let bytes = fs::read(&path)?;
        let secret = b"private-step-sentinel";
        assert!(!bytes.windows(secret.len()).any(|w| w == secret));
        let copy = open(path)?;
        let digest: String = copy.query_row("SELECT digest FROM blobs", [], |r| r.get(0))?;
        let mut data = Vec::new();
        files::export(&copy, &digest, &mut data)?;
        assert_eq!(data, ORIGINAL);
        assert!(!copy.prepare("SELECT 1 FROM agent_steps")?.exists([])?);
        assert!(
            copy.prepare("SELECT 1 FROM jobs WHERE state='failed' AND lease IS NULL")?
                .exists([])?
        );
        assert!(
            copy.prepare(
                "SELECT 1 FROM jobs WHERE id='review' AND state='cancelled' AND lease IS NULL"
            )?
            .exists([])?
        );
    }
    let existing = dir.join("existing");
    fs::write(&existing, b"untouched")?;
    assert!(restore(&archive, &existing, PASSWORD).is_err());
    assert!(incremental::restore(manifest, &existing, PASSWORD).is_err());
    assert_eq!(fs::read(existing)?, b"untouched");
    Ok(())
}

#[test]
fn authenticated_namespace_drift_cannot_silently_drop_notebook_backlinks() -> Result<()> {
    const OUTSIDE: &str = "3ab4a631-6521-4795-a57f-4277d90ce1a5";
    const EDITOR: &str = "c9b9c3c3-4706-4a0d-acfc-58743a51fa50";
    const INTRUDER: &str = "3a14f489-c1b5-4954-b85a-3b55c2027936";
    const TARGET: &str = "be038b33-013a-463c-9c32-d36ee684f5c1";
    for case in [
        "foreign-active",
        "foreign-archived",
        "missing",
        "moved-index",
        "misnamed",
    ] {
        let tmp = tempfile::tempdir()?;
        let root = tmp.path();
        let input = root.join("workspace.sqlite");
        let mut db = fixture(&input)?;
        for (id, book, title, text, archived) in [
            (OUTSIDE, OUTSIDE, "Other", None, case == "foreign-archived"),
            (
                EDITOR,
                BOOK,
                "Selected Note",
                Some("参见 [[目标|例子]]"),
                false,
            ),
            (
                INTRUDER,
                OUTSIDE,
                "Other Note",
                Some("域外 [[目标]]"),
                false,
            ),
            (TARGET, BOOK, "目标.md", Some("本地资料"), false),
        ] {
            let content = match text {
                Some(text) => json!({"kind":"note","text":text}),
                None => json!({"kind":"book"}),
            };
            let data = json!({"id":id,"book":book,"rev":1,"title":title,"archived":archived,"content":content});
            db.execute(
                "INSERT INTO versions VALUES(?1,1,?2,?1)",
                params![id, data.to_string()],
            )?;
            db.execute(
                "INSERT INTO heads(id,book,rev,archived,title,body) VALUES(?1,?2,1,?3,?4,?5)",
                params![id, book, archived, title, text.unwrap_or_default()],
            )?;
        }
        gewu_storage::reindex(&mut db)?;
        match case {
            "foreign-active" | "foreign-archived" => {
                db.execute(
                    "UPDATE note_names SET book=?1 WHERE id=?2",
                    [BOOK, INTRUDER],
                )?;
                let bogus = gewu_storage::references_for(&db, TARGET.parse()?)?;
                assert!(
                    bogus
                        .as_array()
                        .unwrap()
                        .iter()
                        .any(|entry| entry["source"] == INTRUDER && entry["target"] == TARGET),
                    "independent resolver should reproduce the bad incoming edge"
                );
            }
            "missing" => {
                db.execute("DELETE FROM note_names WHERE id=?1", [TARGET])?;
            }
            "moved-index" => {
                db.execute(
                    "UPDATE note_names SET book=?1 WHERE id=?2",
                    [OUTSIDE, TARGET],
                )?;
            }
            "misnamed" => {
                db.execute("UPDATE note_names SET name='stale' WHERE id=?1", [TARGET])?;
            }
            _ => unreachable!(),
        }
        // Neither encrypted authenticity nor current general DB integrity
        // validates derived names against the authoritative scoped heads.
        gewu_storage::check_workspace(&input, true)?;
        let archive = root.join("full.gewu");
        let repo = root.join("repo");
        backup(&db, &archive, PASSWORD)?;
        let info = incremental::save(&db, &repo, PASSWORD)?;
        let manifest = Path::new(info["manifest"].as_str().unwrap());
        drop(db);
        let out = root.join("out");
        fs::create_dir(&out)?;
        let target = out.join("refused");
        let before = fs::read(&input)?;
        let full = fs::read(&archive)?;
        let blocks = fs::read_dir(&repo)?
            .map(|e| -> Result<_> {
                let path = e?.path();
                Ok((path.clone(), fs::read(&path)?))
            })
            .collect::<Result<Vec<_>>>()?;
        for snapshot in [Snapshot::Full(&archive), Snapshot::Incremental(manifest)] {
            let err = snapshot
                .restore_notebook(BOOK, &target, PASSWORD)
                .unwrap_err();
            assert_eq!(
                err.to_string(),
                "snapshot WikiLink name index does not match the notebook",
                "{case}"
            );
            assert!(fs::read_dir(&out)?.next().is_none());
            assert_eq!(fs::read(&input)?, before);
            assert_eq!(fs::read(&archive)?, full);
            assert_eq!(fs::read_dir(&repo)?.count(), blocks.len());
            for (path, expected) in &blocks {
                assert_eq!(fs::read(path)?, *expected);
            }
        }
    }
    Ok(())
}

#[test]
fn legacy_absent_wiki_tables_allow_only_empty_topology() -> Result<()> {
    const NOTE: &str = "20e7af0e-0739-46f3-8f01-b98e6cfba4ab";
    let plain = "# 旧工作记录\r\n\r\n`[[这是代码，不是链接]]`";
    for (case, reason) in [
        ("plain", None),
        (
            "one-table-missing",
            Some("snapshot is missing the WikiLink index"),
        ),
        (
            "current-link",
            Some("snapshot is missing the WikiLink index"),
        ),
        (
            "historic-link",
            Some("notebook restore does not support WikiLinks in archived or historical revisions"),
        ),
        (
            "other-relationship",
            Some("snapshot contains relationships or state unsupported by notebook restore"),
        ),
    ] {
        let tmp = tempfile::tempdir()?;
        let root = tmp.path();
        let input = root.join("source.sqlite");
        let db = fixture(&input)?;
        let revisions = (
            if case == "historic-link" {
                "[[旧工作记录]]"
            } else {
                plain
            },
            if case == "current-link" {
                "[[旧工作记录]]"
            } else {
                plain
            },
        );
        for (rev, text) in [(1, revisions.0), (2, revisions.1)] {
            let data = json!({"id":NOTE,"book":BOOK,"rev":rev,"title":"旧工作记录","archived":false,
                              "content":{"kind":"note","text":text}});
            db.execute(
                "INSERT INTO versions VALUES(?1,?2,?3,?4)",
                params![NOTE, rev, data.to_string(), format!("note-{rev}")],
            )?;
        }
        db.execute(
            "INSERT INTO heads(id,book,rev,archived,title,body) VALUES(?1,?2,2,0,'旧工作记录',?3)",
            params![NOTE, BOOK, revisions.1],
        )?;
        // A legacy schema really lacks both derived tables; an incomplete
        // modern namespace with a surviving table is not an empty topology.
        db.execute_batch("DROP TABLE wiki_refs;")?;
        if case != "one-table-missing" {
            db.execute_batch("DROP TABLE note_names;")?;
        }
        if case == "other-relationship" {
            db.execute(
                "INSERT INTO links(id,note,source,citation) VALUES('fixture',?1,?2,'{}')",
                params![NOTE, DOC],
            )?;
        }
        gewu_storage::check_workspace(&input, true)?;
        let archive = root.join("full.gewu");
        let repo = root.join("repo");
        backup(&db, &archive, PASSWORD)?;
        let info = incremental::save(&db, &repo, PASSWORD)?;
        let manifest = Path::new(info["manifest"].as_str().unwrap());
        drop(db);
        let out = root.join("out");
        fs::create_dir(&out)?;
        for (kind, snapshot) in [
            ("full", Snapshot::Full(&archive)),
            ("incremental", Snapshot::Incremental(manifest)),
        ] {
            let destination = out.join(kind);
            let outcome = snapshot.restore_notebook(BOOK, &destination, PASSWORD);
            if let Some(expected) = reason {
                assert_eq!(outcome.unwrap_err().to_string(), expected, "{case}/{kind}");
                assert!(fs::read_dir(&out)?.next().is_none(), "{case}/{kind}");
            } else {
                outcome?;
                let work = destination.join("workspace.sqlite");
                gewu_storage::check_workspace(&work, true)?;
                let restored = open(&work)?;
                let id = NOTE.parse()?;
                for rev in [1, 2] {
                    let doc = gewu_storage::document(&restored, id, Some(rev))?;
                    assert_eq!(serde_json::to_value(doc)?["content"]["text"], plain);
                }
                assert_eq!(gewu_storage::references_for(&restored, id)?, json!([]));
            }
        }
    }
    Ok(())
}
