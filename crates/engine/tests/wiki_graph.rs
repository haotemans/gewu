use gewu_engine::{Change, Command, Content, Engine, Query, Request, Result, Uuid};
use serde_json::json;

fn apply(db: &mut Engine, change: Change) -> Result<()> {
    db.run(Request {
        request: Uuid::new_v4(),
        command: Command::Apply { change },
    })?;
    Ok(())
}

fn notebook(db: &mut Engine) -> Result<Uuid> {
    let book = Uuid::new_v4();
    apply(
        db,
        Change::Create {
            book,
            id: book,
            title: "数学".into(),
            content: Content::Book,
        },
    )?;
    Ok(book)
}

#[test]
fn embeds_and_backlinks_keep_exact_source_spans_across_reindex() -> Result<()> {
    let root = tempfile::tempdir()?;
    let path = root.path().join("db");
    let mut db = Engine::open(&path)?;
    let book = notebook(&mut db)?;
    let source = Uuid::new_v4();
    let target = Uuid::new_v4();
    let md = "🌱 参见 ![[微分.MD#^abc| 定义 ]]，再看 ![[微分#证明]]。\r\n\r\n%%plugin:unknown%%";
    db.import(
        Uuid::new_v4(),
        source,
        book,
        "小记.md".into(),
        md.as_bytes(),
    )?;
    db.import(
        Uuid::new_v4(),
        target,
        book,
        "微分.md".into(),
        "正文".as_bytes(),
    )?;
    let outgoing = db.query(Query::References { id: source })?;
    assert_eq!(outgoing.as_array().unwrap().len(), 2);
    assert_eq!(outgoing, db.query(Query::References { id: target })?);
    assert_eq!(outgoing[0]["alias"], " 定义 ");
    assert_eq!(outgoing[0]["heading"], "^abc");
    assert_eq!(outgoing[1]["alias"], json!(null));
    for (i, span) in ["![[微分.MD#^abc| 定义 ]]", "![[微分#证明]]"]
        .iter()
        .enumerate()
    {
        let row = &outgoing[i];
        assert_eq!(row["embed"], true);
        assert_eq!(row["source_rev"], 1);
        assert_eq!(row["offset"], md.find(span).unwrap());
        assert_eq!(row["end"], md.find(span).unwrap() + span.len());
    }
    let edges = json!([{"from":source,"to":target,"kind":"wiki"}]);
    assert_eq!(db.query(Query::Graph { book })?["edges"], edges);
    drop(db);
    let mut db = Engine::open(&path)?;
    db.reindex()?;
    assert_eq!(db.query(Query::References { id: source })?, outgoing);
    assert_eq!(db.query(Query::Graph { book })?["edges"], edges);
    assert_eq!(db.export(source)?, md.as_bytes());
    apply(
        &mut db,
        Change::Edit {
            id: source,
            rev: 1,
            text: "[[微分|新别名]]".into(),
        },
    )?;
    let changed = db.query(Query::References { id: target })?;
    assert_eq!(changed.as_array().unwrap().len(), 1);
    assert_eq!(changed[0]["source_rev"], 2);
    assert_eq!(changed[0]["alias"], "新别名");
    assert_eq!(changed[0]["embed"], false);
    assert_eq!(changed[0]["offset"], 0);
    Ok(())
}

#[test]
fn embeds_do_not_resolve_across_books_or_guess_between_duplicates() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut db = Engine::open(root.path().join("db"))?;
    let book = notebook(&mut db)?;
    let other = notebook(&mut db)?;
    let source = Uuid::new_v4();
    let foreign = Uuid::new_v4();
    let target = Uuid::new_v4();
    let duplicate = Uuid::new_v4();
    db.import(
        Uuid::new_v4(),
        source,
        book,
        "小记.md".into(),
        "![[微分|A]]".as_bytes(),
    )?;
    db.import(Uuid::new_v4(), foreign, other, "微分.md".into(), b"foreign")?;
    assert_eq!(
        db.query(Query::References { id: source })?[0]["state"],
        "missing"
    );
    assert_eq!(db.query(Query::References { id: foreign })?, json!([]));
    for id in [target, duplicate] {
        db.import(Uuid::new_v4(), id, book, "微分.md".into(), b"local")?;
    }
    let refs = db.query(Query::References { id: source })?;
    assert_eq!(refs[0]["state"], "ambiguous");
    assert_eq!(refs[0]["target"], json!(null));
    assert_eq!(db.query(Query::References { id: target })?, json!([]));
    assert_eq!(db.query(Query::Graph { book })?["edges"], json!([]));
    apply(
        &mut db,
        Change::Archive {
            id: duplicate,
            rev: 1,
            archived: true,
        },
    )?;
    assert_eq!(
        db.query(Query::References { id: source })?[0]["target"],
        json!(target)
    );
    Ok(())
}

#[test]
fn unrelated_links_are_skipped_but_stale_index_rows_fail_closed() -> Result<()> {
    let root = tempfile::tempdir()?;
    let path = root.path().join("db");
    let mut db = Engine::open(&path)?;
    let book = notebook(&mut db)?;
    let source = Uuid::new_v4();
    let target = Uuid::new_v4();
    db.import(
        Uuid::new_v4(),
        source,
        book,
        "小记.md".into(),
        "[[未知|之前]] [[微分|正确]]".as_bytes(),
    )?;
    db.import(Uuid::new_v4(), target, book, "微分.md".into(), b"local")?;
    let backlinks = db.query(Query::References { id: target })?;
    assert_eq!(backlinks.as_array().unwrap().len(), 1);
    assert_eq!(backlinks[0]["alias"], "正确");
    let damaged = rusqlite::Connection::open(&path)?;
    damaged.execute(
        "UPDATE wiki_refs SET target='微分' WHERE source=? AND pos=0",
        [source.to_string()],
    )?;
    assert!(db.query(Query::References { id: target }).is_err());
    db.reindex()?;
    assert_eq!(db.query(Query::References { id: target })?, backlinks);
    Ok(())
}
