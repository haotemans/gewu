use gewu_engine::{Change, Command, Content, Engine, Query, Request, Result, Uuid};
use serde_json::{Value, json};

fn run(engine: &mut Engine, command: Command) -> Result<Value> {
    engine.run(Request {
        request: Uuid::new_v4(),
        command,
    })
}

fn book(engine: &mut Engine) -> Result<Uuid> {
    let book = Uuid::new_v4();
    run(
        engine,
        Command::Apply {
            change: Change::Create {
                id: book,
                book,
                title: "课程".into(),
                content: Content::Book,
            },
        },
    )?;
    Ok(book)
}

#[test]
fn stale_or_wrong_scope_cannot_erase_even_an_identical_replacement() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("workspace.db");
    let mut first = Engine::open(&path)?;
    let mut second = Engine::open(&path)?;
    let a = book(&mut first)?;
    let b = book(&mut first)?;
    let remember = |book| Command::Remember {
        book,
        name: "style".into(),
        body: Some("brief".into()),
    };
    let read = |book| Query::Memory {
        book,
        name: "style".into(),
    };
    for book in [a, b] {
        run(&mut first, remember(book))?;
    }
    let old = first.query(read(a))?;
    let forget = |book, entry: &Value| Command::ForgetMemory {
        book,
        name: "style".into(),
        version: entry["version"].as_str().unwrap().into(),
    };
    assert!(run(&mut first, forget(b, &old)).is_err());
    run(&mut second, forget(a, &old))?;
    run(&mut second, remember(a))?;
    let cursor = first.event_cursor()?;
    let err = run(&mut first, forget(a, &old)).unwrap_err();
    assert!(err.to_string().contains("stale memory"));
    let new = first.query(read(a))?;
    assert_ne!(new["version"], old["version"]);
    assert_eq!(new["body"], old["body"]);
    assert_eq!(first.event_cursor()?, cursor);
    let key = Uuid::new_v4();
    let delete = || Request {
        request: key,
        command: forget(a, &new),
    };
    let receipt = first.run(delete())?;
    run(&mut second, remember(a))?;
    assert_eq!(first.run(delete())?, receipt);
    assert_eq!(first.query(read(a))?["body"], "brief");
    assert_eq!(first.query(read(b))?["body"], "brief");
    Ok(())
}

#[test]
fn bounded_keyset_navigation_and_archived_notebook_guard() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let mut e = Engine::open(dir.path().join("workspace.db"))?;
    let book = book(&mut e)?;
    for i in (0..33).rev() {
        run(
            &mut e,
            Command::Remember {
                book,
                name: format!("m{i:02}"),
                body: Some("private".into()),
            },
        )?;
    }
    let list = || Query::Memories { book, after: None };
    let first = e.query(list())?;
    assert_eq!(first["names"].as_array().unwrap().len(), 32);
    assert_eq!(first["next"], "m31");
    run(
        &mut e,
        Command::Remember {
            book,
            name: "m31".into(),
            body: None,
        },
    )?;
    let last = e.query(Query::Memories {
        book,
        after: Some("m31".into()),
    })?;
    assert_eq!(last, json!({"book":book,"names":["m32"],"next":null}));
    let inspect = || Query::Memory {
        book,
        name: "m32".into(),
    };
    let version = e.query(inspect())?["version"].as_str().unwrap().to_owned();
    run(
        &mut e,
        Command::Apply {
            change: Change::Archive {
                id: book,
                rev: 1,
                archived: true,
            },
        },
    )?;
    assert!(e.query(list()).is_err());
    assert!(e.query(inspect()).is_err());
    assert!(
        run(
            &mut e,
            Command::ForgetMemory {
                book,
                name: "m32".into(),
                version
            }
        )
        .is_err()
    );
    Ok(())
}
