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

#[test]
fn review_continuation_matches_only_current_materials_in_the_selected_book() -> Result<()> {
    let root = tempfile::tempdir()?;
    let path = root.path().join("workspace.db");
    let mut engine = Engine::open(&path)?;
    let (book, source) = notebook(&mut engine, "only here")?;
    let (other, _) = notebook(&mut engine, "private")?;
    let intro = exercise(&mut engine, source)?;
    let advanced = Uuid::new_v4();
    engine.run(Request {
        request: advanced,
        command: Command::CreateActivity {
            activity: Activity {
                source,
                rev: 1,
                topic: "进阶".into(),
                requires: Some("加法".into()),
                prompt: "2 + 2".into(),
                explanation: "private explanation".into(),
                exercise: Exercise::Fill {
                    accepted: vec!["4".into()],
                },
            },
        },
    })?;
    let mut history = gewu_progress::History::open(&path)?;
    for scope in [book, other] {
        history.record_question(scope, advanced, Uuid::new_v4(), false)?;
    }
    let next = |e: &Engine, book| e.query(Query::ReviewContinuation { book, after: None });
    let item = |step| json!([{"question":advanced,"step":step,"failed_tips":1}]);
    assert_eq!(next(&engine, other)?["items"], item("need_material"));
    assert_eq!(next(&engine, book)?["items"], item("verify_material"));
    for _ in 0..2 {
        engine.run(submit(intro, Uuid::new_v4(), "4"))?;
    }
    assert_eq!(next(&engine, book)?["items"], item("verify_material"));
    run(
        &mut engine,
        Command::Apply {
            change: Change::Edit {
                id: source,
                rev: 1,
                text: "updated".into(),
            },
        },
    )?;
    assert_eq!(next(&engine, book)?["items"], item("check_source"));
    assert_eq!(next(&engine, other)?["items"], item("need_material"));
    Ok(())
}

#[test]
fn review_continuation_paginates_without_enabling_archived_quizzes() -> Result<()> {
    let root = tempfile::tempdir()?;
    let path = root.path().join("workspace.db");
    let mut engine = Engine::open(&path)?;
    let (book, source) = notebook(&mut engine, "local")?;
    let quiz = Uuid::from_u128(101);
    run(
        &mut engine,
        Command::Apply {
            change: Change::Create {
                id: quiz,
                book,
                title: "legacy".into(),
                content: Content::Quiz {
                    question: "2 + 2".into(),
                    choices: vec!["4".into(), "3".into()],
                    answer: 0,
                    explanation: "private".into(),
                    source,
                    source_rev: 1,
                },
            },
        },
    )?;
    run(&mut engine, Command::Answer { quiz, choice: 1 })?;
    let mut history = gewu_progress::History::open(&path)?;
    for n in 1..=100 {
        history.record_question(book, Uuid::from_u128(n), Uuid::new_v4(), false)?;
    }
    let page = engine.query(Query::ReviewContinuation { book, after: None })?;
    assert_eq!(page["items"].as_array().unwrap().len(), 100);
    assert_eq!(page["after"], json!(Uuid::from_u128(100)));
    let last = |e: &Engine| {
        e.query(Query::ReviewContinuation {
            book,
            after: Some(Uuid::from_u128(100)),
        })
    };
    assert_eq!(
        last(&engine)?,
        json!({"book":book, "after":null,"items":[
            {"question":quiz,"step":"retry_quiz","failed_tips":1}
        ]})
    );
    run(
        &mut engine,
        Command::Apply {
            change: Change::Archive {
                id: quiz,
                rev: 1,
                archived: true,
            },
        },
    )?;
    assert_eq!(last(&engine)?["items"][0]["step"], "check_source");
    Ok(())
}
