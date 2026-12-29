use gewu_engine::{Change, Command, Content, Engine, Query, Request, Result, Selection, Uuid};
use serde_json::{Value, json};

fn apply(e: &mut Engine, change: Change) -> Result<Value> {
    e.run(Request {
        request: Uuid::new_v4(),
        command: Command::Apply { change },
    })
}

fn notebook(e: &mut Engine) -> Result<Uuid> {
    let id = Uuid::new_v4();
    apply(
        e,
        Change::Create {
            id,
            book: id,
            title: "考试".into(),
            content: Content::Book,
        },
    )?;
    Ok(id)
}

fn create(request: Uuid, book: Uuid, source: &Selection) -> Request {
    Request {
        request,
        command: Command::CreateGuide {
            book,
            source: source.clone(),
        },
    }
}

#[test]
fn excerpt_is_explicit_idempotent_and_shared_with_studio() -> Result<()> {
    let root = tempfile::tempdir()?;
    let path = root.path().join("workspace.db");
    let mut e = Engine::open(&path)?;
    let book = notebook(&mut e)?;
    let other = notebook(&mut e)?;
    let note = Uuid::new_v4();
    let id = Uuid::new_v4();
    let text = "一模：68分\n二模：72分\n三模：81分\n四模：86分";
    e.import(
        Uuid::new_v4(),
        note,
        book,
        "复习.md".into(),
        format!("前言\n{text}\n后记").as_bytes(),
    )?;
    let source = Selection {
        id: note,
        rev: 1,
        part: 0,
        quote: Some(text.into()),
    };
    let cursor = e.event_cursor()?;
    for bad in [
        Selection {
            quote: None,
            ..source.clone()
        },
        Selection {
            quote: Some(" ".into()),
            ..source.clone()
        },
        Selection {
            quote: Some("虚构".into()),
            ..source.clone()
        },
        Selection {
            rev: 2,
            ..source.clone()
        },
        Selection {
            part: 1,
            ..source.clone()
        },
    ] {
        assert!(e.run(create(id, book, &bad)).is_err());
    }
    assert!(e.run(create(id, other, &source)).is_err());
    assert_eq!(e.event_cursor()?, cursor);
    let result = e.run(create(id, book, &source))?;
    assert_eq!(result["id"], json!(id));
    assert_eq!(e.run(create(id, book, &source))?, result);
    assert!(e.query(Query::ReadingGuide { book: other, id }).is_err());
    let chat = e.query(Query::Get { id, version: None })?;
    assert_eq!(chat["reading_guide"], true);
    assert!(!chat.to_string().contains("后记"));
    let guide = e.query(Query::ReadingGuide { book, id })?;
    assert_eq!(guide["state"], "ready");
    assert_eq!(guide["points"].as_array().unwrap().len(), 4);
    assert_eq!(guide["points"][1]["detail"], "72分");
    let quiz = &guide["quiz"];
    assert_eq!(*quiz, e.query(Query::Activity { id, reveal: false })?);
    assert!(quiz["exercise"].get("answers").is_none() && quiz.get("explanation").is_none());
    let answer = quiz["exercise"]["choices"]
        .as_array()
        .unwrap()
        .iter()
        .position(|x| x == "二模：72分")
        .unwrap();
    let request = Uuid::new_v4();
    for _ in 0..2 {
        let grade = e.run(Request {
            request,
            command: Command::Submit {
                activity: id,
                reply: json!([answer]),
            },
        })?;
        assert_eq!(grade["correct"], true);
    }
    drop(e);
    let mut e = Engine::open(&path)?;
    assert_eq!(
        e.query(Query::Progress { book: Some(book) })?["attempts"],
        1
    );
    assert_eq!(e.query(Query::ReadingGuide { book, id })?, guide);
    // Copying guide-shaped JSON into a regular chat doesn't enable controls.
    let copy = Uuid::new_v4();
    apply(
        &mut e,
        Change::Create {
            id: copy,
            book,
            title: "伴读 · 复习".into(),
            content: serde_json::from_value(chat["content"].clone())?,
        },
    )?;
    assert!(e.query(Query::ReadingGuide { book, id: copy }).is_err());
    assert!(
        e.query(Query::Get {
            id: copy,
            version: None
        })?
        .get("reading_guide")
        .is_none()
    );
    apply(
        &mut e,
        Change::Edit {
            id: note,
            rev: 1,
            text: text.into(),
        },
    )?;
    assert!(e.query(Query::ReadingGuide { book, id }).is_err());
    assert!(e.run(create(Uuid::new_v4(), book, &source)).is_err());
    Ok(())
}

#[test]
fn file_guide_pins_the_actual_part_and_rechecks_it_on_reveal_and_submit() -> Result<()> {
    let root = tempfile::tempdir()?;
    let path = root.path().join("workspace.db");
    let mut e = Engine::open(&path)?;
    let book = notebook(&mut e)?;
    let file = Uuid::new_v4();
    let id = Uuid::new_v4();
    e.import(Uuid::new_v4(), file, book, "first.txt".into(), b"unrelated")?;
    e.extract(file, None)?;
    let db = gewu_storage::open(&path)?;
    let text = "状态：用 bit 保存。";
    db.execute(
        "INSERT INTO extracted VALUES(?,1,'Page 2',?,'null')",
        [file.to_string(), text.into()],
    )?;
    let mut source = Selection {
        id: file,
        rev: 1,
        part: 0,
        quote: Some(text.into()),
    };
    assert!(e.run(create(id, book, &source)).is_err());
    source.part = 1;
    e.run(create(id, book, &source))?;
    let guide = e.query(Query::ReadingGuide { book, id })?;
    assert_eq!(guide["source"]["part"], 1);
    assert_eq!(guide["title"], "first.txt · 第 2 页");
    assert_eq!(guide["quiz"]["exercise"], json!({"kind":"flashcard"}));
    assert_eq!(e.query(Query::Activity { id, reveal: true })?["back"], text);
    e.extract(file, None)?;
    assert!(e.query(Query::ReadingGuide { book, id }).is_err());
    assert!(e.query(Query::Activity { id, reveal: true }).is_err());
    assert!(
        e.run(Request {
            request: Uuid::new_v4(),
            command: Command::Submit {
                activity: id,
                reply: json!(true)
            }
        })
        .is_err()
    );
    assert_eq!(
        e.query(Query::Progress { book: Some(book) })?["attempts"],
        0
    );
    Ok(())
}

#[test]
fn local_lists_preserve_completed_items_and_only_recognize_explicit_sequences() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut e = Engine::open(root.path().join("lists.db"))?;
    let book = notebook(&mut e)?;
    for (text, layout) in [
        (
            "## 今日任务\n\n- [ ] 听力练习。及时订正。\n- [x] 复习数学\n* [X] 核对答案",
            "checklist",
        ),
        ("1. 阅读题干\n2. 画受力图\n3. 列方程", "steps"),
        ("1、梳理资料\n2、提取要点", "steps"),
        ("1.25 毫米\n2.75 毫米", "map"),
        ("1. 首项\n3. 漏一项", "map"),
        ("- [x] 练习\n普通文字", "map"),
    ] {
        let source = Selection {
            id: Uuid::new_v4(),
            rev: 1,
            part: 0,
            quote: Some(text.to_owned()),
        };
        e.import(
            Uuid::new_v4(),
            source.id,
            book,
            "练习.md".into(),
            text.as_bytes(),
        )?;
        let id = Uuid::new_v4();
        e.run(create(id, book, &source))?;
        let guide = e.query(Query::ReadingGuide { book, id })?;
        assert_eq!(guide["layout"], layout);
        if layout == "checklist" {
            assert_eq!(guide["points"][0]["quote"], "听力练习。及时订正。");
            assert_eq!(guide["initial_checks"], json!([1, 2]));
        } else {
            assert!(guide.get("initial_checks").is_none());
        }
    }
    Ok(())
}
