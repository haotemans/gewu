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
