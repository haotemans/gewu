#![cfg(feature = "mcp")]
use gewu_engine::{Change, Command, Content, Engine, Request, Uuid};
use serde_json::{Value, json};
use std::{
    io::Write,
    path::Path,
    process::{Command as Process, Output, Stdio},
};

fn run(db: &Path, op: &str, book: Uuid, allow: Option<&str>, body: &str) -> Output {
    let mut command = Process::new(env!("CARGO_BIN_EXE_gewu-engine"));
    command.arg(db).arg(op).arg(book.to_string());
    if let Some(allow) = allow {
        command.args(["--tools", allow]);
    }
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(body.as_bytes())
        .unwrap();
    child.wait_with_output().unwrap()
}

fn mcp(db: &Path, book: Uuid, allow: Option<&str>, calls: &[Value]) -> (Vec<Value>, Vec<Value>) {
    let mut rows = vec![
        json!({"jsonrpc":"2.0","id":0,"method":"initialize"}),
        json!({"jsonrpc":"2.0","id":1,"method":"tools/list"}),
    ];
    for (i, call) in calls.iter().enumerate() {
        rows.push(
            json!({"jsonrpc":"2.0","method":"tools/call","id":format!("secret-{i}"),"params":call}),
        );
    }
    let request = rows.iter().map(|r| format!("{r}\n")).collect::<String>();
    let out = run(db, "mcp", book, allow, &request);
    assert!(out.status.success(), "{out:?}");
    let stderr = String::from_utf8(out.stderr).unwrap();
    assert!(
        !stderr.contains("secret") && !stderr.contains("导数"),
        "{stderr}"
    );
    let audit = stderr
        .lines()
        .map(|s| serde_json::from_str::<Value>(s).unwrap())
        .collect::<Vec<_>>();
    let replies = String::from_utf8(out.stdout)
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str::<Value>(line).unwrap()["result"].take())
        .collect::<Vec<_>>();
    assert_eq!(replies.len(), calls.len() + 2);
    assert_eq!(audit.len(), calls.len());
    for (entry, reply) in audit.iter().zip(&replies[2..]) {
        assert_eq!(entry["book"], book.to_string());
        assert_eq!(entry["event"], "gewu.read_tool.v1");
        assert_eq!(entry["ok"], !reply["isError"].as_bool().unwrap());
    }
    (replies, audit)
}

fn apply(engine: &mut Engine, change: Change) {
    engine
        .run(Request {
            request: Uuid::new_v4(),
            command: Command::Apply { change },
        })
        .unwrap();
}
fn create(engine: &mut Engine, text: &str) -> (Uuid, Uuid) {
    let (book, id) = (Uuid::new_v4(), Uuid::new_v4());
    apply(
        engine,
        Change::Create {
            id: book,
            book,
            title: book.to_string(),
            content: Content::Book,
        },
    );
    apply(
        engine,
        Change::Create {
            id,
            book,
            title: "Math".into(),
            content: Content::Note { text: text.into() },
        },
    );
    (book, id)
}

#[test]
fn scoped_evidence_cli_mcp_parity_and_redacted_audit() {
    let root = tempfile::tempdir().unwrap();
    let db = root.path().join("workspace");
    let mut engine = Engine::open(&db).unwrap();
    let (book, note) = create(&mut engine, "求导数，secret-visible");
    let (_, other) = create(&mut engine, "导数，secret-outside");
    let hits = json!({"name":"passage_hits","arguments":{"text":"导数"}});
    let read = json!({"name":"read_note","arguments":{"id":note}});
    let calls = [
        hits.clone(),
        read.clone(),
        json!({"name":"secret-forged"}),
        json!({"name":"passage_hits","arguments":{"book":book,"text":"导数"}}),
        json!({"name":"passage_hits","arguments":{"text":123}}),
    ];
    let (replies, audit) = mcp(&db, book, Some("passage_hits"), &calls);
    assert_eq!(replies[1]["tools"].as_array().unwrap().len(), 1);
    assert_eq!(replies[1]["tools"][0]["name"], "passage_hits");
    let found: Value =
        serde_json::from_str(replies[2]["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(found.as_array().unwrap().len(), 1);
    assert_eq!(found[0]["source"]["id"], note.to_string());
    assert_eq!(found[0]["start"], "求".len());
    assert!(
        found[0]["preview"]
            .as_str()
            .unwrap()
            .contains("secret-visible")
    );
    assert!(replies[3..].iter().all(|r| r["isError"] == true));
    assert!(audit[1]["tool"].is_null() && audit[2]["tool"].is_null());
    let output = run(&db, "tool", book, Some("passage_hits"), &hits.to_string());
    assert!(output.status.success());
    assert_eq!(
        serde_json::from_slice::<Value>(&output.stdout).unwrap(),
        found
    );
    let denied = run(&db, "tool", book, Some("passage_hits"), &read.to_string());
    assert!(!denied.status.success() && denied.stdout.is_empty());
    let (legacy, _) = mcp(
        &db,
        book,
        None,
        &[
            hits,
            read.clone(),
            json!({"name":"read_note","arguments":{"id":other}}),
            json!({"name":"schedule"}),
            json!({"name":"schedule","arguments":{"book":book}}),
            json!({"name":"search","arguments":{"text":"导数"}}),
        ],
    );
    assert_eq!(legacy[1]["tools"].as_array().unwrap().len(), 3);
    assert_eq!(legacy[2], legacy[4]); // same failure for not granted vs outside scope
    for (r, denied) in legacy[2..]
        .iter()
        .zip([true, false, true, false, true, false])
    {
        assert_eq!(r["isError"], denied);
    }
    assert!(!json!(legacy).to_string().contains("secret-outside"));
    apply(
        &mut engine,
        Change::Archive {
            id: book,
            rev: 1,
            archived: true,
        },
    );
    let (archived, _) = mcp(&db, book, None, &[read]);
    assert_eq!(archived[2]["isError"], true);
}

#[test]
fn invalid_host_policy_never_falls_back_to_defaults() {
    let root = tempfile::tempdir().unwrap();
    let db = root.path().join("workspace");
    let mut engine = Engine::open(&db).unwrap();
    let (book, _) = create(&mut engine, "a");
    for grant in [
        "",
        "search,",
        "search,search",
        "write",
        "search,secret-forged",
    ] {
        let out = run(&db, "mcp", book, Some(grant), "");
        assert!(!out.status.success() && out.stdout.is_empty());
        assert!(!String::from_utf8(out.stderr).unwrap().contains("secret"));
    }
}

#[test]
fn existing_grant_rechecks_scope_and_withholds_results_if_audit_fails() {
    let root = tempfile::tempdir().unwrap();
    let db = root.path().join("workspace");
    let mut editor = Engine::open(&db).unwrap();
    let (book, id) = create(&mut editor, "authorized");
    let (destination, _) = create(&mut editor, "not authorized");
    let reader = Engine::open(&db).unwrap();
    let grant = gewu_engine::read_tools::ReadTools::new(book, "read_note,schedule").unwrap();
    let read = json!({"name":"read_note","arguments":{"id":id}});
    assert!(
        grant
            .call(&reader, &read, |_| Err("audit not writable".into()))
            .is_err()
    );
    assert_eq!(
        grant.call(&reader, &read, |_| Ok(())).unwrap()["content"]["text"],
        "authorized"
    );
    apply(
        &mut editor,
        Change::Move {
            id,
            rev: 1,
            book: destination,
        },
    );
    assert!(grant.call(&reader, &read, |_| Ok(())).is_err());
    apply(
        &mut editor,
        Change::Archive {
            id: book,
            rev: 1,
            archived: true,
        },
    );
    assert!(
        grant
            .call(&reader, &json!({"name":"schedule"}), |_| Ok(()))
            .is_err()
    );
}
