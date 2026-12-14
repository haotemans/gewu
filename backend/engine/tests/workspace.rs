use gewu_engine::{Change, Command, Content, Engine, Policy, Query, Request, Result, Uuid};
use serde_json::{Value, json};
use tempfile::{TempDir, tempdir};
fn id() -> Uuid {
    Uuid::new_v4()
}
fn run(e: &mut Engine, c: Command) -> Result<Value> {
    e.run(Request {
        request: id(),
        command: c,
    })
}
fn change(e: &mut Engine, c: Change) -> Result<Value> {
    run(e, Command::Apply { change: c })
}
fn create(id: Uuid, book: Uuid, content: Content) -> Change {
    Change::Create {
        id,
        book,
        title: "高数".into(),
        content,
    }
}
fn fixture() -> Result<(TempDir, Engine, Uuid, Uuid)> {
    let root = tempdir()?;
    let mut e = Engine::open(root.path().join("db"))?;
    let b = id();
    let n = id();
    change(&mut e, create(b, b, Content::Book))?;
    change(
        &mut e,
        create(
            n,
            b,
            Content::Note {
                text: "一\n二\n三\n".into(),
            },
        ),
    )?;
    Ok((root, e, b, n))
}
#[test]
fn retry_reopen_and_concurrent_writer() -> Result<()> {
    let (root, mut e, book, n) = fixture()?;
    let mut other = Engine::open(root.path().join("db"))?;
    let key = id();
    let edit = |text: &str| Request {
        request: key,
        command: Command::Apply {
            change: Change::Edit {
                id: n,
                rev: 1,
                text: text.into(),
            },
        },
    };
    let res = e.run(edit("极限"))?;
    assert_eq!(res, other.run(edit("极限"))?);
    assert!(other.run(edit("别的")).is_err());
    assert!(
        change(
            &mut other,
            Change::Edit {
                id: n,
                rev: 1,
                text: "旧".into()
            }
        )
        .is_err()
    );
    assert_eq!(
        other
            .query(Query::Timeline { after: 2 })?
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        other.query(Query::Search {
            book: Some(book),
            text: "极".into(),
            archived: false,
            after: None
        })?[0]["id"],
        json!(n)
    );
    change(
        &mut e,
        Change::Restore {
            id: n,
            rev: 2,
            version: 1,
        },
    )?;
    assert_eq!(other.export(n)?, "一\n二\n三\n".as_bytes());
    Ok(())
}
#[test]
fn review_and_scope() -> Result<()> {
    let (_root, mut e, book, n) = fixture()?;
    let other = id();
    change(&mut e, create(other, other, Content::Book))?;
    let propose = |book, change| Command::Propose {
        book,
        change,
        reason: "整理".into(),
    };
    let edit = Change::Edit {
        id: n,
        rev: 1,
        text: "new".into(),
    };
    assert!(run(&mut e, propose(other, edit.clone())).is_err());
    let key = id();
    e.run(Request {
        request: key,
        command: propose(book, edit),
    })?;
    assert_ne!(e.export(n)?, b"new");
    change(
        &mut e,
        Change::Rename {
            id: n,
            rev: 1,
            title: "new".into(),
        },
    )?;
    assert!(
        run(
            &mut e,
            Command::Review {
                proposal: key,
                approve: true
            }
        )
        .is_err()
    );
    run(
        &mut e,
        Command::Review {
            proposal: key,
            approve: false,
        },
    )?;
    run(
        &mut e,
        Command::Policy {
            book,
            mode: Policy::Assisted,
        },
    )?;
    assert_eq!(
        run(
            &mut e,
            propose(
                book,
                create(id(), book, Content::Note { text: "ok".into() })
            )
        )?["state"],
        "applied"
    );
    run(
        &mut e,
        Command::Policy {
            book,
            mode: Policy::Autonomous,
        },
    )?;
    assert_eq!(
        run(
            &mut e,
            propose(
                book,
                Change::Move {
                    id: n,
                    rev: 2,
                    book: other
                }
            )
        )?["state"],
        "pending"
    );
    assert_eq!(
        run(
            &mut e,
            propose(
                book,
                Change::Archive {
                    id: n,
                    rev: 2,
                    archived: true
                }
            )
        )?["state"],
        "applied"
    );
    Ok(())
}
#[test]
fn merge_and_human_verdict() -> Result<()> {
    let (_root, mut e, book, n) = fixture()?;
    change(
        &mut e,
        Change::Edit {
            id: n,
            rev: 1,
            text: "A\n二\n三\n".into(),
        },
    )?;
    run(
        &mut e,
        Command::Merge {
            id: n,
            base: 1,
            text: "一\n二\nC\n".into(),
        },
    )?;
    assert_eq!(e.export(n)?, "A\n二\nC\n".as_bytes());
    run(
        &mut e,
        Command::Policy {
            book,
            mode: Policy::Autonomous,
        },
    )?;
    let proposal = id();
    let r = e.run(Request {
        request: proposal,
        command: Command::Merge {
            id: n,
            base: 1,
            text: "B\n二\n三\n".into(),
        },
    })?;
    assert_eq!(r["state"], "pending");
    assert_eq!(e.query(Query::Proposals { book })?[0]["base"], 1);
    run(
        &mut e,
        Command::Review {
            proposal,
            approve: true,
        },
    )?;
    assert!(
        run(
            &mut e,
            Command::Review {
                proposal,
                approve: true
            }
        )
        .is_err()
    );
    Ok(())
}
#[test]
fn answer_drives_review_and_progress() -> Result<()> {
    let (root, mut e, book, n) = fixture()?;
    let quiz = id();
    change(
        &mut e,
        create(
            quiz,
            book,
            Content::Quiz {
                question: "首行？".into(),
                choices: vec!["一".into(), "二".into()],
                answer: 0,
                explanation: "原文".into(),
                source: n,
                source_rev: 1,
            },
        ),
    )?;
    let key = id();
    assert_eq!(
        e.query(Query::Plan { book: Some(book) })?[0]["step"],
        "practice"
    );
    for _ in 0..2 {
        e.run(Request {
            request: key,
            command: Command::Answer { quiz, choice: 1 },
        })?;
    }
    assert_eq!(
        e.query(Query::Progress { book: None })?["review"],
        json!([quiz])
    );
    assert_eq!(e.query(Query::Plan { book: None })?[0]["step"], "review");
    run(&mut e, Command::Answer { quiz, choice: 0 })?;
    assert_eq!(
        e.query(Query::Progress { book: Some(book) })?,
        json!({"attempts":2,"earned":1,"possible":2,"review":[]})
    );
    assert_eq!(
        gewu_progress::History::open(root.path().join("db"))?
            .summary(Some(book))?
            .attempts,
        2
    );
    assert_eq!(e.query(Query::Plan { book: None })?[0]["step"], "advance");
    change(
        &mut e,
        Change::Edit {
            id: n,
            rev: 1,
            text: "修订".into(),
        },
    )?;
    assert_eq!(
        e.query(Query::Plan { book: None })?[0]["step"],
        "check_source"
    );
    Ok(())
}
#[test]
fn citation_links_track_restored_revision() -> Result<()> {
    let (_root, mut e, book, n) = fixture()?;
    let s = id();
    let link = id();
    e.import(id(), s, book, "x.pdf".into(), b"%PDF-1.7")?;
    let selection = serde_json::from_value(
        json!({"page_index":3,"quote":"hello","rects":[{"left":1,"right":2,"bottom":1,"top":3}]}),
    )?;
    e.run(Request {
        request: link,
        command: Command::Apply {
            change: Change::Cite {
                id: n,
                rev: 1,
                source: s,
                selection,
            },
        },
    })?;
    assert_eq!(e.query(Query::Resolve { link })?["quote"], "hello");
    assert_eq!(e.query(Query::Links { id: s })?[0]["note"], json!(n));
    change(
        &mut e,
        Change::Restore {
            id: n,
            rev: 2,
            version: 1,
        },
    )?;
    assert_eq!(e.query(Query::Links { id: s })?, json!([]));
    assert!(e.query(Query::Resolve { link }).is_err());
    change(
        &mut e,
        Change::Restore {
            id: n,
            rev: 3,
            version: 2,
        },
    )?;
    assert_eq!(e.query(Query::Resolve { link })?["quote"], "hello");
    Ok(())
}
#[cfg(feature = "backup")]
#[test]
fn encrypted_roundtrip_and_tamper() -> Result<()> {
    let (root, e, _, n) = fixture()?;
    let file = root.path().join("safe");
    let restored = root.path().join("restored");
    let pass = "test-very-long-passphrase";
    #[cfg(feature = "ai")]
    let mut e = e;
    #[cfg(feature = "ai")]
    e.enqueue(&serde_json::from_value(json!({
     "request":id(),"source":n,"revision":1,"provider":"openai","model":"mock","prompt":"test",
     "task":{"role":"tutor"},"allow_cloud":true
    }))?)?;
    e.backup(&file, pass)?;
    assert!(e.backup(&file, pass).is_err());
    assert!(gewu_engine::backup::restore(&file, &restored, "not-the-password").is_err());
    assert!(!restored.exists());
    gewu_engine::backup::restore(&file, &restored, pass)?;
    let copy = Engine::open(&restored)?;
    #[cfg(feature = "ai")]
    {
        assert_eq!(copy.jobs()?[0]["state"], "failed");
        assert_eq!(e.jobs()?[0]["state"], "queued");
    }
    assert_eq!(
        copy.query(Query::Search {
            book: None,
            text: "一\n二".into(),
            archived: false,
            after: None
        })?[0]["id"],
        json!(n)
    );
    assert_eq!(copy.export(n)?, e.export(n)?);
    let mut bad = std::fs::read(&file)?;
    bad[52] ^= 1;
    std::fs::write(&file, bad)?;
    assert!(gewu_engine::backup::restore(&file, root.path().join("tamper"), pass).is_err());
    Ok(())
}

#[test]
fn rebuild_and_archive_parent() -> Result<()> {
    let (_root, mut e, book, _) = fixture()?;
    let md = id();
    let text = "一阶偏导数与全微分";
    e.import(id(), md, book, "小记.md".into(), text.as_bytes())?;
    let search = || Query::Search {
        book: None,
        text: "偏导数".into(),
        archived: false,
        after: None,
    };
    assert_eq!(e.query(search())?[0]["id"], json!(md));
    e.reindex()?;
    assert_eq!(e.query(search())?[0]["id"], json!(md));
    change(
        &mut e,
        Change::Archive {
            id: book,
            rev: 1,
            archived: true,
        },
    )?;
    assert_eq!(e.query(search())?, json!([]));
    assert_eq!(e.export(md)?, text.as_bytes());
    Ok(())
}

#[cfg(feature = "server")]
#[test]
fn credentials_must_stay_out_of_backups() -> Result<()> {
    let (root, _e, _, _) = fixture()?;
    assert!(gewu_progress::devices::issue(&root.path().join("db"), "phone", "workspace").is_err());
    let devices = root.path().join("registry");
    gewu_progress::devices::issue(&devices, "laptop", "progress")?;
    assert!(Engine::open(devices).is_err());
    Ok(())
}
