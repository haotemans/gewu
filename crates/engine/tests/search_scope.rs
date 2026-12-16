//! A document matching the title and an extracted part still appears once.
use gewu_engine::{Change, Command, Content, Engine, Query, Request, Result, Uuid};
use serde_json::{Value, json};
use tempfile::tempdir;

fn change(engine: &mut Engine, change: Change) -> Result<()> {
    engine.run(Request {
        request: Uuid::new_v4(),
        command: Command::Apply { change },
    })?;
    Ok(())
}

fn find(
    engine: &Engine,
    book: Option<Uuid>,
    text: &str,
    after: Option<Uuid>,
    archived: bool,
) -> Result<Value> {
    engine.query(Query::Search {
        book,
        text: text.into(),
        after,
        archived,
    })
}

#[test]
fn scoped_search_deduplicates_and_preserves_archive_and_cursor() -> Result<()> {
    let root = tempdir()?;
    let mut engine = Engine::open(root.path().join("workspace"))?;
    let left = Uuid::new_v4();
    let right = Uuid::new_v4();
    let first = Uuid::from_u128(1);
    let second = Uuid::from_u128(2);
    for (book, doc) in [(left, first), (right, second)] {
        change(
            &mut engine,
            Change::Create {
                id: book,
                book,
                title: "笔记".into(),
                content: Content::Book,
            },
        )?;
        engine.import(
            Uuid::new_v4(),
            doc,
            book,
            "变化率.txt".into(),
            "变化率与导函数".as_bytes(),
        )?;
        engine.extract(doc, None)?;
    }
    for text in ["变化率", "导函数", "变", ""] {
        let scope = find(&engine, Some(right), text, None, false)?;
        assert!(
            scope
                .as_array()
                .unwrap()
                .iter()
                .all(|h| h["book"] == json!(right))
        );
        assert_eq!(
            scope.as_array().unwrap().len(),
            if text.is_empty() { 2 } else { 1 }
        );
        assert_eq!(
            find(&engine, Some(Uuid::new_v4()), text, None, false)?,
            json!([])
        );
    }
    let all = find(&engine, None, "变化率", None, false)?;
    assert_eq!(all.as_array().unwrap().len(), 2);
    assert_eq!(all[0]["id"], json!(first));
    assert_eq!(all[1]["id"], json!(second));
    assert_eq!(
        find(&engine, None, "变化率", Some(first), false)?,
        json!([all[1]])
    );
    assert_eq!(
        find(&engine, Some(left), "变化率", Some(first), false)?,
        json!([])
    );
    change(
        &mut engine,
        Change::Archive {
            id: left,
            rev: 1,
            archived: true,
        },
    )?;
    engine.reindex()?;
    assert_eq!(find(&engine, Some(left), "变化率", None, false)?, json!([]));
    assert_eq!(
        find(&engine, Some(left), "变化率", None, true)?,
        json!([all[0]])
    );
    assert_eq!(find(&engine, None, "变化率", None, false)?, json!([all[1]]));
    Ok(())
}

#[test]
fn uuid_cursor_survives_reverse_insertion_edits_and_reopen() -> Result<()> {
    let root = tempdir()?;
    let path = root.path().join("db");
    let mut engine = Engine::open(&path)?;
    let book = Uuid::new_v4();
    change(
        &mut engine,
        Change::Create {
            id: book,
            book,
            title: "数学".into(),
            content: Content::Book,
        },
    )?;
    // The local integer keys run in the opposite direction to the public cursor.
    for i in (1..=102).rev() {
        change(
            &mut engine,
            Change::Create {
                id: Uuid::from_u128(i),
                book,
                title: format!("{i}.md"),
                content: Content::Note {
                    text: "变化率".into(),
                },
            },
        )?;
    }
    change(
        &mut engine,
        Change::Edit {
            id: Uuid::from_u128(1),
            rev: 1,
            text: "导函数".into(),
        },
    )?;
    drop(engine);
    let mut engine = Engine::open(path)?;
    let hits = find(&engine, Some(book), "变化率", None, false)?;
    let first = hits.as_array().unwrap();
    assert_eq!(first.len(), 100);
    for (n, hit) in first.iter().enumerate() {
        assert_eq!(hit["id"], json!(Uuid::from_u128(n as u128 + 2)));
    }
    let final_page = find(
        &engine,
        Some(book),
        "变化率",
        Some(Uuid::from_u128(101)),
        false,
    )?;
    assert_eq!(final_page.as_array().unwrap().len(), 1);
    assert_eq!(final_page[0]["id"], json!(Uuid::from_u128(102)));
    let updated = find(&engine, Some(book), "导函数", None, false)?;
    assert_eq!(updated.as_array().unwrap().len(), 1);
    assert_eq!(updated[0]["id"], json!(Uuid::from_u128(1)));
    assert_eq!(updated[0]["rev"], 2);
    engine.reindex()?;
    assert_eq!(find(&engine, Some(book), "变化率", None, false)?, hits);
    assert_eq!(find(&engine, Some(book), "导函数", None, false)?, updated);
    Ok(())
}
