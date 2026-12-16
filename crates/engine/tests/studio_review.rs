use gewu_engine::adaptive::{Activity, Exercise};
use gewu_engine::{Change, Command, Content, Engine, Query, Request, Result, Uuid};
use serde_json::{Value, json};

fn run(engine: &mut Engine, command: Command) -> Result<Value> {
    engine.run(Request {
        request: Uuid::new_v4(),
        command,
    })
}

fn notebook(engine: &mut Engine, title: &str) -> Result<(Uuid, Uuid)> {
    let book = Uuid::new_v4();
    let source = Uuid::new_v4();
    for (id, content) in [
        (book, Content::Book),
        (
            source,
            Content::Note {
                text: "2 + 2 = 4".into(),
            },
        ),
    ] {
        run(
            engine,
            Command::Apply {
                change: Change::Create {
                    id,
                    book,
                    title: title.into(),
                    content,
                },
            },
        )?;
    }
    Ok((book, source))
}

fn exercise(engine: &mut Engine, source: Uuid) -> Result<Uuid> {
    let id = run(
        engine,
        Command::CreateActivity {
            activity: Activity {
                source,
                rev: 1,
                topic: "加法".into(),
                requires: None,
                prompt: "2 + 2 等于多少？".into(),
                explanation: "二加二等于四。".into(),
                exercise: Exercise::Fill {
                    accepted: vec!["4".into()],
                },
            },
        },
    )?;
    Ok(serde_json::from_value(id["id"].clone())?)
}

fn submit(activity: Uuid, request: Uuid, reply: &str) -> Request {
    Request {
        request,
        command: Command::Submit {
            activity,
            reply: json!(reply),
        },
    }
}

#[test]
fn offline_progress_reviews_latest_response_per_activity_and_notebook() -> Result<()> {
    let root = tempfile::tempdir()?;
    let path = root.path().join("workspace.db");
    let mut engine = Engine::open(&path)?;
    let (book, source) = notebook(&mut engine, "本册")?;
    let (other_book, other_source) = notebook(&mut engine, "另一册")?;
    let first = exercise(&mut engine, source)?;
    let same_topic = exercise(&mut engine, source)?;
    let other = exercise(&mut engine, other_source)?;
    let wrong = Uuid::from_u128(2);
    let correct = Uuid::from_u128(1);
    let grade = engine.run(submit(first, wrong, "3"))?;
    assert_eq!(grade["correct"], false);
    assert_eq!(engine.run(submit(first, wrong, "3"))?, grade);
    assert_eq!(
        engine.query(Query::Progress { book: Some(book) })?,
        json!({"attempts":1,"earned":0,"possible":1,"review":[first]})
    );
    assert_eq!(
        engine.query(Query::Progress {
            book: Some(other_book)
        })?,
        json!({"attempts":0,"earned":0,"possible":0,"review":[]})
    );

    engine.run(submit(same_topic, Uuid::new_v4(), "4"))?;
    engine.run(submit(other, Uuid::new_v4(), "3"))?;
    assert_eq!(
        engine.query(Query::Progress { book: None })?,
        json!({"attempts":3,"earned":1,"possible":3,"review":[other,first]})
    );

    engine.run(submit(first, correct, "4"))?;
    assert_eq!(engine.run(submit(first, wrong, "3"))?, grade);
    // Guarantee a same-second tie without sleeping or relying on machine speed;
    // the later local submission deliberately also has the smaller request ID.
    rusqlite::Connection::open(&path)?.execute(
        "UPDATE responses SET created=100 WHERE activity=?",
        [first.to_string()],
    )?;
    drop(engine);
    let reopened = Engine::open(&path)?;
    assert_eq!(
        reopened.query(Query::Progress { book: Some(book) })?,
        json!({"attempts":3,"earned":2,"possible":3,"review":[]})
    );
    assert_eq!(
        reopened.query(Query::Progress {
            book: Some(other_book)
        })?,
        json!({"attempts":1,"earned":0,"possible":1,"review":[other]})
    );
    assert_eq!(
        reopened.query(Query::Progress { book: None })?,
        json!({"attempts":4,"earned":2,"possible":4,"review":[other]})
    );
    Ok(())
}

#[test]
fn progress_keeps_legacy_quiz_ids_alongside_studio_exercises() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut engine = Engine::open(root.path().join("workspace.db"))?;
    let (book, source) = notebook(&mut engine, "兼容旧练习")?;
    let quiz = Uuid::new_v4();
    run(
        &mut engine,
        Command::Apply {
            change: Change::Create {
                id: quiz,
                book,
                title: "旧练习".into(),
                content: Content::Quiz {
                    question: "2 + 2 等于多少？".into(),
                    choices: vec!["4".into(), "3".into()],
                    answer: 0,
                    explanation: "二加二等于四。".into(),
                    source,
                    source_rev: 1,
                },
            },
        },
    )?;
    let activity = exercise(&mut engine, source)?;
    run(&mut engine, Command::Answer { quiz, choice: 1 })?;
    engine.run(submit(activity, Uuid::new_v4(), "3"))?;
    assert_eq!(
        engine.query(Query::Progress { book: Some(book) })?,
        json!({"attempts":2,"earned":0,"possible":2,"review":[quiz,activity]})
    );
    run(&mut engine, Command::Answer { quiz, choice: 0 })?;
    assert_eq!(
        engine.query(Query::Progress { book: Some(book) })?,
        json!({"attempts":3,"earned":1,"possible":3,"review":[activity]})
    );
    Ok(())
}
#[test]
fn progress_only_sync_uses_studio_ids_without_question_or_answer_text() -> Result<()> {
    let root = tempfile::tempdir()?;
    let path = root.path().join("workspace.db");
    let mut engine = Engine::open(&path)?;
    let (book, source) = notebook(&mut engine, "私有资料")?;
    let activity = exercise(&mut engine, source)?;
    engine.run(submit(activity, Uuid::new_v4(), "我的私有回答"))?;
    let mut history = gewu_progress::History::open(&path)?;
    assert_eq!(history.review(book)?, [activity]);
    let id = Uuid::new_v4();
    history.record_question(book, activity, id, true)?;
    history.record_question(book, activity, id, true)?;
    assert_eq!(
        engine.query(Query::Progress { book: Some(book) })?,
        json!({"attempts":2,"earned":1,"possible":2,"review":[]})
    );
    let db = rusqlite::Connection::open(&path)?;
    assert_eq!(
        db.query_row("SELECT count(*) FROM responses", [], |r| r.get::<_, i64>(0))?,
        1
    );
    assert_eq!(
        db.query_row("SELECT count(*) FROM skills_log", [], |r| r
            .get::<_, i64>(0))?,
        1
    );
    Ok(())
}
