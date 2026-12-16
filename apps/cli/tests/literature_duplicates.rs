//! Synthetic bibliographies, real BibLaTeX parser, SQLite and CLI subprocess.
use gewu_engine::{Change, Command, Content, Engine, Query, Request, Result, Uuid};
use serde_json::{Value, json};
use std::{
    path::Path,
    process::{Command as Process, Stdio},
};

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
            title: "文献".into(),
            content: Content::Book,
        },
    )?;
    Ok(id)
}

fn index(engine: &mut Engine, book: Uuid, id: Uuid, bib: &str) -> Result<()> {
    engine.import(
        Uuid::new_v4(),
        id,
        book,
        format!("{id}.bib"),
        bib.as_bytes(),
    )?;
    engine.extract(id, None)?;
    Ok(())
}

fn cli(db: &Path, book: Uuid, after: Option<(Uuid, usize)>) -> Result<Value> {
    let mut proc = Process::new(env!("CARGO_BIN_EXE_gewu-engine"))
        .arg(db)
        .arg("query")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()?;
    serde_json::to_writer(
        proc.stdin.take().unwrap(),
        &json!({
            "op":"literature_duplicates","book":book,"after":after
        }),
    )?;
    let result = proc.wait_with_output()?;
    assert!(result.status.success());
    Ok(serde_json::from_slice(&result.stdout)?)
}

#[test]
fn exact_doi_across_files_is_scoped_and_never_merges_originals() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let db = tmp.path().join("library.sqlite");
    let mut engine = Engine::open(&db)?;
    let book = notebook(&mut engine)?;
    let other = notebook(&mut engine)?;
    let first = Uuid::from_u128(10);
    let candidate = Uuid::from_u128(20);
    let a = r#"
@article{a, title={同名文献},doi={HTTP://dx.doi.org/10.0000/ALPHA}}
@article{a2,title={同名文献},doi={10.0000/beta}}
@article{a3,title={同名文献},doi={not-a-doi}}
@article{a4,title={同名文献}}"#;
    let b = r#"
@article{b, title={Different title},doi={DOI: 10.0000/Alpha}}
@article{b2,title={同名文献},doi={10.0000/beta.}}
@article{b3,title={同名文献},doi={not-a-doi}}
@article{b4,title={同名文献}}"#;
    index(&mut engine, other, Uuid::new_v4(), a)?;
    index(&mut engine, book, candidate, b)?;
    index(&mut engine, book, first, a)?;
    let cursor = engine.event_cursor()?;
    let expected = json!([{
        "doi":"10.0000/alpha", "first":{"id":first,"rev":1,"part":0},
        "candidate":{"id":candidate,"rev":1,"part":0},"legacy_metadata":false
    }]);
    assert_eq!(cli(&db, book, None)?, expected);
    assert_eq!(cli(&db, other, None)?, json!([]));
    engine.reindex()?;
    assert_eq!(cli(&db, book, None)?, expected);
    assert_eq!(engine.event_cursor()?, cursor);
    assert_eq!(engine.export(first)?, a.as_bytes());
    assert_eq!(engine.export(candidate)?, b.as_bytes());
    apply(
        &mut engine,
        Change::Archive {
            id: first,
            rev: 1,
            archived: true,
        },
    )?;
    assert_eq!(cli(&db, book, None)?, json!([]));
    apply(
        &mut engine,
        Change::Archive {
            id: first,
            rev: 2,
            archived: false,
        },
    )?;
    assert_eq!(cli(&db, book, None)?[0]["first"]["rev"], 3);
    apply(
        &mut engine,
        Change::Archive {
            id: book,
            rev: 1,
            archived: true,
        },
    )?;
    assert!(
        engine
            .query(Query::LiteratureDuplicates { book, after: None })
            .is_err()
    );
    assert!(serde_json::from_value::<Query>(json!({"op":"literature_duplicates"})).is_err());
    Ok(())
}

#[test]
fn thousand_entries_page_without_forgetting_the_first_occurrence() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let db = tmp.path().join("library.sqlite");
    let mut engine = Engine::open(&db)?;
    let book = notebook(&mut engine)?;
    let id = Uuid::new_v4();
    let bib = (0..1000)
        .map(|n| {
            let suffix = if n < 52 { 0 } else { n };
            format!("@article{{item{n}, title={{标题 {n}}}, doi={{10.0000/test{suffix}}}}}\n")
        })
        .collect::<String>();
    index(&mut engine, book, id, &bib)?;
    let hits = cli(&db, book, None)?;
    assert_eq!(hits.as_array().unwrap().len(), 50);
    assert_eq!(hits[49]["candidate"]["part"], 50);
    let rest = cli(&db, book, Some((id, 50)))?;
    assert_eq!(
        rest,
        json!([{
            "doi":"10.0000/test0", "first":{"id":id,"rev":1,"part":0},
            "candidate":{"id":id,"rev":1,"part":51},"legacy_metadata":false
        }])
    );
    assert_eq!(cli(&db, book, Some((id, 51)))?, json!([]));
    assert_eq!(engine.export(id)?, bib.as_bytes());
    Ok(())
}

#[test]
fn strict_comparison_uses_doi_before_legacy_metadata_normalization() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let db = tmp.path().join("library.sqlite");
    let mut engine = Engine::open(&db)?;
    let book = notebook(&mut engine)?;
    let id = Uuid::new_v4();
    let bib = r#"
@article{valid1,doi={10.0000/Prefix}}
@article{nested,doi={https://doi.org/https://doi.org/10.0000/Prefix}}
@article{valid2,doi={10.0000/K}}
@article{unicode,doi={10.0000/K}}
@article{same2,doi={HTTPS://DOI.ORG/10.0000/k}}"#;
    index(&mut engine, book, id, bib)?;
    let hits = cli(&db, book, None)?;
    assert_eq!(hits.as_array().unwrap().len(), 1, "{hits}");
    assert_eq!(hits[0]["doi"], "10.0000/k");
    assert_eq!(hits[0]["first"]["part"], 2);
    assert_eq!(hits[0]["candidate"]["part"], 4);
    assert_eq!(hits[0]["legacy_metadata"], false);
    let parts = engine.query(Query::Parts { id, offset: 0 })?;
    assert_eq!(parts[3]["metadata"]["doi"], "10.0000/k");
    assert_eq!(parts[3]["metadata"]["doi_raw"], "10.0000/K");
    assert_eq!(engine.export(id)?, bib.as_bytes());
    Ok(())
}
