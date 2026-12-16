//! Deliberately narrow, fail-closed copy into a freshly staged workspace.
use super::*;
use std::collections::HashSet;

const MAX_REVISIONS: usize = 100_000;

/// Source has passed full snapshot verification and is opened read-only.
/// The caller owns a private, newly initialized destination and publishes it
/// only after this commit and the resulting full workspace verification.
pub fn transplant_plain_notebook(
    source: &Connection,
    destination: &mut Connection,
    book: Uuid,
) -> Result<()> {
    let book = book.to_string();
    reject_unsupported_state(source)?;
    if source
        .prepare(
            "SELECT 1 FROM versions v JOIN heads h ON h.id=v.id
         WHERE (h.book=?1 OR json_extract(v.data,'$.book')=?1)
           AND (h.book<>?1 OR json_extract(v.data,'$.book')<>?1) LIMIT 1",
        )?
        .exists([&book])?
    {
        return Err("notebook restore does not support cross-notebook revision history".into());
    }

    let mut selected = source.prepare(
        "SELECT v.data,v.rev=h.rev
         FROM heads h JOIN versions v ON v.id=h.id
         WHERE h.book=?1 ORDER BY v.id,v.rev",
    )?;
    let tx = destination.transaction_with_behavior(TransactionBehavior::Immediate)?;
    if tx.prepare("SELECT 1 FROM heads LIMIT 1")?.exists([])? {
        return Err("notebook restore requires a new empty workspace".into());
    }
    let mut rows = selected.query([&book])?;
    let mut copied = 0;
    let mut found_book = false;
    let mut wiki_links = 0usize;
    let mut originals = HashSet::new();
    while let Some(row) = rows.next()? {
        if copied == MAX_REVISIONS {
            return Err("notebook restore exceeds 100000 revision records".into());
        }
        let data = row.get_ref(0)?.as_str()?;
        let doc: Document = serde_json::from_str(data).map_err(|_| "invalid source revision")?;
        let id = doc.id.to_string();
        let head: bool = row.get(1)?;
        match &doc.content {
            Content::Book if id == book => found_book = true,
            Content::Note { text } if id != book => {
                let count = gewu_knowledge::count_plain_wikilinks(text)?;
                if count > 0 && (!head || doc.archived) {
                    return Err("notebook restore does not support WikiLinks in archived or historical revisions".into());
                }
                wiki_links += count;
            }
            Content::File { digest } if id != book => {
                if originals.insert(digest.clone()) {
                    let rowid: i64 = source.query_row(
                        "SELECT rowid FROM blobs WHERE digest=?",
                        [digest],
                        |r| r.get(0),
                    )?;
                    let file = source.blob_open("main", "blobs", "bytes", rowid, true)?;
                    let size = file.len() as u64;
                    files::insert(&tx, file, digest, size)?;
                }
            }
            _ => return Err("notebook restore supports notebooks, Markdown and files only".into()),
        }
        // Do not carry receipts or trigger any previous request again. Preserve
        // the revision IDs and body, but assign a new provenance request ID.
        tx.execute(
            "INSERT INTO versions VALUES(?,?,?,?)",
            params![id, doc.rev, data, Uuid::new_v4().to_string()],
        )?;
        if head {
            tx.execute(
                "INSERT INTO heads(id,book,rev,archived,title,body) VALUES(?,?,?,?,?,?)",
                params![id, book, doc.rev, doc.archived, doc.title, index(&doc)],
            )?;
            knowledge::update(&tx, &doc)?;
        }
        copied += 1;
    }
    if !found_book {
        return Err("notebook not found in snapshot".into());
    }
    verify_wikilinks(source, &tx, &book, wiki_links)?;
    tx.commit()?;
    Ok(())
}

// Read the same book-local name index used by references_for. Compare the
// authenticated source index to the freshly rebuilt index before publication.
// In particular an outdated snapshot must not acquire changed resolved edges.
fn verify_wikilinks(
    source: &Connection,
    staged: &Connection,
    scope: &str,
    parsed: usize,
) -> Result<()> {
    const EDGES: &str = "
        SELECT r.source,r.pos,r.target,r.heading,
               (SELECT count(*) FROM
                 (SELECT 1 FROM note_names n WHERE n.book=s.book AND n.name=r.target LIMIT 2)),
               (SELECT n.id FROM note_names n WHERE n.book=s.book AND n.name=r.target LIMIT 1),
               s.book=h.book
        FROM wiki_refs r JOIN heads h ON h.id=r.source
        LEFT JOIN note_names s ON s.id=r.source
        WHERE h.book=?1 AND h.archived=0 ORDER BY r.source,r.pos";
    let indexed: i64 = source.query_row(
        "SELECT count(*) FROM sqlite_schema
         WHERE type='table' AND name IN ('wiki_refs','note_names')",
        [],
        |r| r.get(0),
    )?;
    match indexed {
        // A legacy snapshot without either table can only have an empty
        // WikiLink topology. All authoritative selected revisions have already
        // passed the markup and historical-link checks, and other relation
        // tables have already been checked for unsupported state.
        0 if parsed == 0 => return Ok(()),
        2 => (),
        _ => return Err("snapshot is missing the WikiLink index".into()),
    }
    verify_wiki_names(source, staged, scope)?;
    let book_active: bool =
        staged.query_row("SELECT archived=0 FROM heads WHERE id=?1", [scope], |r| {
            r.get(0)
        })?;
    let mut original = source.prepare(EDGES)?;
    let mut fresh = staged.prepare(EDGES)?;
    let mut actual = original.query([scope])?;
    let mut expected = fresh.query([scope])?;
    let mut validated = 0;
    type WikiEdge = (String, i64, String, Option<String>, Option<String>);
    fn edge(row: &rusqlite::Row<'_>) -> rusqlite::Result<WikiEdge> {
        Ok((
            row.get(0)?,
            row.get(1)?,
            row.get(2)?,
            row.get(3)?,
            row.get(5)?,
        ))
    }
    while let Some(row) = expected.next()? {
        if !book_active || row.get::<_, i64>(4)? != 1 {
            return Err("notebook restore found a missing, inactive or ambiguous same-notebook WikiLink target".into());
        }
        let snapshot = actual
            .next()?
            .ok_or("snapshot WikiLink index does not match the notebook")?;
        if snapshot.get::<_, i64>(4)? != 1
            || snapshot.get::<_, Option<bool>>(6)? != Some(true)
            || edge(snapshot)? != edge(row)?
        {
            return Err("snapshot WikiLink index does not match the notebook".into());
        }
        validated += 1;
    }
    if validated != parsed || actual.next()?.is_some() {
        return Err("snapshot WikiLink index does not match the notebook".into());
    }
    Ok(())
}

fn verify_wiki_names(source: &Connection, staged: &Connection, scope: &str) -> Result<()> {
    const ERROR: &str = "snapshot WikiLink name index does not match the notebook";
    // The public resolver uses note_names.book, not heads.book. A stale or
    // forged outside row aliasing itself into scope can create inbound edges
    // even when every selected note's own outgoing edges look correct.
    if source
        .prepare(
            "SELECT 1 FROM note_names n LEFT JOIN heads h ON h.id=n.id
         WHERE n.book=?1 AND h.book IS NOT ?1 LIMIT 1",
        )?
        .exists([scope])?
    {
        return Err(ERROR.into());
    }
    // Now compare every row whose real head belongs to the selected notebook.
    // The stage only contains active, correctly titled Markdown heads. Values
    // can therefore be checked in order without collecting namespace contents
    // or streaming names of unrelated, healthy notebooks to the caller.
    let mut old = source.prepare(
        "SELECT n.id,n.book,n.name FROM heads h JOIN note_names n ON n.id=h.id
         WHERE h.book=?1 ORDER BY n.id",
    )?;
    let mut new =
        staged.prepare("SELECT id,book,name FROM note_names WHERE book=?1 ORDER BY id")?;
    let mut source_rows = old.query([scope])?;
    let mut staged_rows = new.query([scope])?;
    while let Some(expected) = staged_rows.next()? {
        let actual = source_rows.next()?.ok_or(ERROR)?;
        for column in 0..3 {
            if expected.get_ref(column)? != actual.get_ref(column)? {
                return Err(ERROR.into());
            }
        }
    }
    if source_rows.next()?.is_some() {
        return Err(ERROR.into());
    }
    Ok(())
}

fn reject_unsupported_state(source: &Connection) -> Result<()> {
    // This first version only handles a content library. Relationship tables
    // can contain references not directly keyed by book, so fail even if the
    // nonempty table appears related to another book. New nonempty tables are
    // rejected until classified; copying must never silently drop state.
    let mut stmt = source.prepare("SELECT name,type FROM pragma_table_list WHERE schema='main'")?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let name = row.get_ref(0)?.as_str()?;
        let kind = row.get_ref(1)?.as_str()?;
        match (kind, name) {
            (
                "table",
                "sqlite_schema" | "heads" | "versions" | "blobs" | "events" | "note_names"
                | "wiki_refs",
            ) => continue,
            ("virtual", "search_index" | "passages") => continue,
            ("shadow", n) if n.starts_with("search_index_") || n.starts_with("passages_") => {
                continue;
            }
            ("table", _) => {
                let quoted = name.replace('"', "\"\"");
                if !source
                    .prepare(&format!("SELECT 1 FROM \"{quoted}\" LIMIT 1"))?
                    .exists([])?
                {
                    continue;
                }
            }
            _ => (),
        }
        return Err(
            "snapshot contains relationships or state unsupported by notebook restore".into(),
        );
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stale_wiki_index_does_not_change_links_or_commit_a_partial_destination() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let path = tmp.path().join("source.sqlite");
        let source = open(&path)?;
        let book = Uuid::new_v4();
        let note = Uuid::new_v4();
        let target = Uuid::new_v4();
        for (id, title, content) in [
            (book, "Notebook", Content::Book),
            (
                note,
                "Source",
                Content::Note {
                    text: "[[Target|alias]]".into(),
                },
            ),
            (
                target,
                "Target",
                Content::Note {
                    text: "plain".into(),
                },
            ),
        ] {
            save(
                &source,
                Uuid::new_v4(),
                &Document {
                    id,
                    book,
                    rev: 1,
                    title: title.into(),
                    archived: false,
                    content,
                },
            )?;
        }
        assert_eq!(
            references_for(&source, note)?[0]["target"],
            target.to_string()
        );
        source.execute(
            "UPDATE wiki_refs SET target='unexpected' WHERE source=?",
            [note.to_string()],
        )?;
        check_workspace(&path, true)?;
        let mut dest = open(tmp.path().join("destination.sqlite"))?;
        let error = transplant_plain_notebook(&source, &mut dest, book).unwrap_err();
        assert_eq!(
            error.to_string(),
            "snapshot WikiLink index does not match the notebook"
        );
        assert!(!dest.prepare("SELECT 1 FROM versions")?.exists([])?);
        let stale: String = source.query_row(
            "SELECT target FROM wiki_refs WHERE source=?",
            [note.to_string()],
            |r| r.get(0),
        )?;
        assert_eq!(stale, "unexpected");
        Ok(())
    }
}
