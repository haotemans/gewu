use gewu_engine::{Change, Command, Content, Engine, Query, Request, Result, Uuid};
use rusqlite::params;
use serde_json::{Value, json};
use tempfile::tempdir;

fn apply(engine: &mut Engine, change: Change) -> Result<()> {
    engine.run(Request {
        request: Uuid::new_v4(),
        command: Command::Apply { change },
    })?;
    Ok(())
}

fn notebook(engine: &mut Engine) -> Result<Uuid> {
    let id = Uuid::new_v4();
    apply(
        engine,
        Change::Create {
            id,
            book: id,
            title: "研究".into(),
            content: Content::Book,
        },
    )?;
    Ok(id)
}

fn note(engine: &mut Engine, book: Uuid, text: &str) -> Result<Uuid> {
    let id = Uuid::new_v4();
    apply(
        engine,
        Change::Create {
            id,
            book,
            title: "极限.md".into(),
            content: Content::Note { text: text.into() },
        },
    )?;
    Ok(id)
}

fn search(engine: &Engine, book: Uuid, text: &str) -> Result<Value> {
    engine.query(serde_json::from_value(
        json!({"op":"passage_hits","book":book,"text":text}),
    )?)
}

fn check(engine: &Engine, book: Uuid, hit: &Value) -> Result<Value> {
    engine.query(serde_json::from_value(
        json!({"op":"check_passage","book":book,
        "source":hit["source"],"start":hit["start"],"part_sha256":hit["part_sha256"]}),
    )?)
}

#[test]
fn short_chinese_scope_offsets_and_revisions() -> Result<()> {
    let root = tempdir()?;
    let mut engine = Engine::open(root.path().join("db"))?;
    let book = notebook(&mut engine)?;
    let other = notebook(&mut engine)?;
    let original = format!(
        "{}📘极限 \"OR\" * 极限{}",
        "汉字".repeat(50),
        "乙".repeat(100)
    );
    note(&mut engine, other, &original)?;
    note(&mut engine, book, "标题命中不算证据")?;
    let id = note(&mut engine, book, &original)?;
    let cursor = engine.event_cursor()?;
    for term in ["极", "极限", "📘极限", "\"OR\" *"] {
        let hits = search(&engine, book, term)?;
        assert_eq!(hits.as_array().unwrap().len(), 1);
        let hit = &hits[0];
        assert_eq!(
            hit["source"],
            json!({"id":id,"rev":1,"part":0,"quote":term})
        );
        let start = original.find(term).unwrap();
        assert_eq!(hit["start"], start);
        assert_eq!(hit["end"], start + term.len());
        let preview = hit["preview"].as_str().unwrap();
        assert!(preview.len() <= term.len() + 198);
        let local = start - hit["preview_start"].as_u64().unwrap() as usize;
        assert_eq!(&preview[local..local + term.len()], term);
        assert_eq!(check(&engine, book, hit)?, json!({"stale":false}));
        assert_eq!(check(&engine, other, hit)?, json!({"stale":true}));
        let mut bad = hit.clone();
        bad["start"] = json!(start + 1);
        assert_eq!(check(&engine, book, &bad)?, json!({"stale":true}));
    }
    assert_eq!(search(&engine, book, "or\" *")?, json!([]));
    assert_eq!(engine.event_cursor()?, cursor);
    let hits = search(&engine, book, "极限")?;
    apply(
        &mut engine,
        Change::Edit {
            id,
            rev: 1,
            text: original + ".",
        },
    )?;
    assert_eq!(check(&engine, book, &hits[0])?, json!({"stale":true}));
    apply(
        &mut engine,
        Change::Archive {
            id,
            rev: 2,
            archived: true,
        },
    )?;
    assert_eq!(search(&engine, book, "极限")?, json!([]));
    apply(
        &mut engine,
        Change::Archive {
            id: book,
            rev: 1,
            archived: true,
        },
    )?;
    assert!(search(&engine, book, "极限").is_err());
    Ok(())
}

#[test]
fn extracted_parts_survive_reindex_not_changed_text() -> Result<()> {
    let root = tempdir()?;
    let path = root.path().join("db");
    let mut engine = Engine::open(&path)?;
    let book = notebook(&mut engine)?;
    let id = Uuid::new_v4();
    let original = "初始内容";
    engine.import(
        Uuid::new_v4(),
        id,
        book,
        "test.txt".into(),
        original.as_bytes(),
    )?;
    engine.extract(id, None)?;
    assert_eq!(
        search(&engine, book, "初始内容")?[0]["source"]["id"],
        json!(id)
    );
    // Synthetic second extraction: distinct pages containing the same quote.
    let mut db = gewu_storage::open(&path)?;
    let mut replace = |suffix: &str| -> Result<()> {
        let tx = db.transaction()?;
        tx.execute("DELETE FROM extracted WHERE doc=?", [id.to_string()])?;
        for (p, s) in [
            "无关".to_owned(),
            format!("矩阵分解{suffix}"),
            "矩阵分解乙".to_owned(),
        ]
        .iter()
        .enumerate()
        {
            tx.execute(
                "INSERT INTO extracted VALUES(?,?,?,?,'null')",
                params![id.to_string(), p, format!("Page {}", p + 1), s],
            )?;
        }
        tx.commit()?;
        Ok(())
    };
    replace("甲")?;
    let hits = search(&engine, book, "矩阵分解")?;
    assert_eq!(hits.as_array().unwrap().len(), 2);
    assert_eq!(hits[0]["source"]["part"], 1);
    assert_eq!(hits[0]["label"], "Page 2");
    assert_eq!(hits[1]["source"]["part"], 2);
    engine.reindex()?;
    assert_eq!(search(&engine, book, "矩阵分解")?, hits);
    assert_eq!(
        engine.query(Query::PassageHits {
            book,
            text: "矩阵分解".into(),
            after: Some((id, 1))
        })?,
        json!([hits[1]])
    );
    replace("丙")?;
    assert_eq!(check(&engine, book, &hits[0])?, json!({"stale":true}));
    assert_eq!(check(&engine, book, &hits[1])?, json!({"stale":false}));
    assert_eq!(engine.export(id)?, original.as_bytes());
    Ok(())
}

#[test]
fn invalid_queries_rejected_and_pages_are_bounded() -> Result<()> {
    let root = tempdir()?;
    let mut engine = Engine::open(root.path().join("db"))?;
    let book = notebook(&mut engine)?;
    for term in ["", "\t  ", "x\0y", &"字".repeat(257)] {
        assert!(search(&engine, book, term).is_err());
    }
    assert!(search(&engine, Uuid::new_v4(), "x").is_err());
    for _ in 0..51 {
        note(&mut engine, book, "极限理论")?;
    }
    let hits = search(&engine, book, "极限理论")?;
    assert_eq!(hits.as_array().unwrap().len(), 50);
    let last = &hits[49]["source"]["id"];
    let next = engine.query(serde_json::from_value(
        json!({"op":"passage_hits","book":book,
        "text":"极限理论","after":[last,0]}),
    )?)?;
    assert_eq!(next.as_array().unwrap().len(), 1);
    assert!(next[0]["source"]["id"].as_str() > last.as_str());
    Ok(())
}
