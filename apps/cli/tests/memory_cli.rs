//! Reopen the same local workspace in a fresh process for each command.
use gewu_engine::{Result, Uuid};
use serde_json::{Value, json};
use std::io::Write;
use std::process::{Command, Stdio};

#[test]
fn named_memory_only_enters_explicit_context_and_stays_forgotten() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let call = |op: &str, input: Value, ok: bool| -> Result<Value> {
        let mut child = Command::new(env!("CARGO_BIN_EXE_gewu-engine"))
            .arg(dir.path().join("workspace.db"))
            .arg(op)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()?;
        child
            .stdin
            .take()
            .unwrap()
            .write_all(&serde_json::to_vec(&input)?)?;
        let output = child.wait_with_output()?;
        assert_eq!(output.status.success(), ok, "{:?}", output);
        if ok {
            Ok(serde_json::from_slice(&output.stdout)?)
        } else {
            Ok(Value::Null)
        }
    };
    let write = |command: Value| {
        call(
            "run",
            json!({"request":Uuid::new_v4(),"command":command}),
            true,
        )
    };
    let a = Uuid::new_v4();
    let b = Uuid::new_v4();
    for (book, text) in [(a, "secret A"), (b, "secret B")] {
        write(
            json!({"op":"apply","change":{"op":"create","id":book,"book":book,
            "title":"测试","content":{"kind":"book"}}}),
        )?;
        write(json!({"op":"remember","book":book,"name":"偏好","body":text}))?;
    }
    write(json!({"op":"remember","book":b,"name":"private","body":"other notebook"}))?;
    let list = json!({"op":"memories","book":a});
    assert_eq!(
        call("query", list.clone(), true)?,
        json!({"book":a,"names":["偏好"],"next":null})
    );
    let context = |book: Uuid, names: Value, ok| {
        call(
            "query",
            json!({"op":"context","book":book,
        "context":{"memories":names,"global":true}}),
            ok,
        )
    };
    assert_eq!(
        context(a, json!([]), true)?["evidence"]["memory"],
        json!([])
    );
    context(a, json!(["private"]), false)?;
    assert_eq!(
        context(a, json!(["偏好"]), true)?["evidence"]["memory"],
        json!([{"name":"偏好","body":"secret A"}])
    );
    let read = json!({"op":"memory","book":a,"name":"偏好"});
    let entry = call("query", read.clone(), true)?;
    assert_eq!(entry["body"], "secret A");
    write(json!({"op":"forget_memory","book":a,"name":"偏好","version":entry["version"]}))?;
    call("query", read, false)?;
    assert_eq!(call("query", list, true)?["names"], json!([]));
    context(a, json!(["偏好"]), false)?;
    assert_eq!(
        context(b, json!(["偏好"]), true)?["evidence"]["memory"],
        json!([{"name":"偏好","body":"secret B"}])
    );
    let journal = call("query", json!({"op":"timeline"}), true)?;
    assert!(!journal.to_string().contains("secret"));
    Ok(())
}
