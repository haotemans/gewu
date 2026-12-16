use gewu_engine::{Change, Command, Content, Engine, Query, Request, Result, Uuid};
use rusqlite::params;
use serde_json::{Value, json};
use tempfile::tempdir;

fn run(engine: &mut Engine, command: Command) -> Result<Value> {
    engine.run(Request {
        request: Uuid::new_v4(),
        command,
    })
}

fn change(engine: &mut Engine, change: Change) -> Result<Value> {
    run(engine, Command::Apply { change })
}

fn create_book(engine: &mut Engine) -> Result<Uuid> {
    let book = Uuid::new_v4();
    change(
        engine,
        Change::Create {
            id: book,
            book,
            title: "Research".into(),
            content: Content::Book,
        },
    )?;
    Ok(book)
}

fn annotate(engine: &mut Engine, id: Uuid, part: usize, quote: &str) -> Result<Value> {
    run(
        engine,
        Command::Annotate {
            id,
            rev: 1,
            part,
            quote: quote.into(),
            comment: "Evidence".into(),
        },
    )
}

#[test]
fn annotations_follow_the_exact_extracted_part_at_the_same_document_revision() -> Result<()> {
    let root = tempdir()?;
    let path = root.path().join("workspace.db");
    let mut engine = Engine::open(&path)?;
    let book = create_book(&mut engine)?;
    let id = Uuid::new_v4();
    let original = "矩阵分解支持结论；证据未变";
    engine.import(
        Uuid::new_v4(),
        id,
        book,
        "source.txt".into(),
        original.as_bytes(),
    )?;
    assert_eq!(engine.extract(id, None)?["rev"], 1);
    assert!(annotate(&mut engine, id, 1, "矩阵分解").is_err());
    assert!(annotate(&mut engine, id, 0, "不存在").is_err());
    let a = annotate(&mut engine, id, 0, "矩阵分解")?;
    let b = annotate(&mut engine, id, 0, "证据未变")?;
    let record = |annotation: &Value, quote, stale| {
        json!({
            "id": annotation["annotation"], "rev": 1, "part": 0,
            "quote": quote, "comment": "Evidence", "stale": stale,
        })
    };
    assert_eq!(
        engine.query(Query::Annotations { id })?,
        json!([record(&a, "矩阵分解", false), record(&b, "证据未变", false)]),
    );

    // Simulate the persisted output of a changed extractor without depending on
    // platform OCR tooling. Like Engine::extract, this replaces the parts, not
    // the source document revision or original bytes.
    let mut db = gewu_storage::open(&path)?;
    let tx = db.transaction()?;
    tx.execute("DELETE FROM extracted WHERE doc=?", [id.to_string()])?;
    for (part, text) in ["证据未变", "矩阵分解"].into_iter().enumerate() {
        tx.execute(
            "INSERT INTO extracted(doc,part,label,body,metadata) VALUES(?,?,?,?,'null')",
            params![id.to_string(), part, format!("Part {part}"), text],
        )?;
    }
    tx.commit()?;
    assert_eq!(engine.query(Query::Get { id, version: None })?["rev"], 1);
    assert_eq!(engine.export(id)?, original.as_bytes());
    assert_eq!(
        engine.query(Query::Annotations { id })?,
        json!([record(&a, "矩阵分解", true), record(&b, "证据未变", false)]),
    );

    db.execute(
        "DELETE FROM extracted WHERE doc=? AND part=0",
        [id.to_string()],
    )?;
    assert_eq!(
        engine.query(Query::Annotations { id })?,
        json!([record(&a, "矩阵分解", true), record(&b, "证据未变", true)]),
    );

    // When a later extraction restores the exact passage, the annotation can
    // be used again; neither annotation row was rewritten or deleted.
    assert_eq!(engine.extract(id, None)?["rev"], 1);
    assert_eq!(
        engine.query(Query::Annotations { id })?,
        json!([record(&a, "矩阵分解", false), record(&b, "证据未变", false)]),
    );
    Ok(())
}

#[test]
fn markdown_annotations_use_note_text_and_remain_revision_pinned() -> Result<()> {
    let root = tempdir()?;
    let mut engine = Engine::open(root.path().join("workspace.db"))?;
    let book = create_book(&mut engine)?;
    let id = Uuid::new_v4();
    change(
        &mut engine,
        Change::Create {
            id,
            book,
            title: "Note.md".into(),
            content: Content::Note {
                text: "先复习旧笔记".into(),
            },
        },
    )?;
    assert!(annotate(&mut engine, id, 1, "旧笔记").is_err());
    annotate(&mut engine, id, 0, "旧笔记")?;
    assert_eq!(engine.query(Query::Annotations { id })?[0]["stale"], false);
    change(
        &mut engine,
        Change::Edit {
            id,
            rev: 1,
            text: "再复习旧笔记".into(),
        },
    )?;
    assert_eq!(engine.query(Query::Annotations { id })?[0]["stale"], true);
    Ok(())
}
