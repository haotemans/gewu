//! Metadata-only inventory of one notebook in an already verified snapshot.
use super::*;
use rusqlite::Statement;
use serde_json::json;
use std::collections::HashMap;

const MAX_VERSIONS: usize = 100_000;

#[derive(Default)]
struct Unresolved {
    outside_notebook: u64,
    missing: u64,
    invalid_or_inactive: u64,
}

impl Unresolved {
    // A matching record outside this scope is distinct from one that wasn't
    // backed up at all. Only count it; never disclose its identity.
    fn check(&mut self, target: Option<(bool, bool)>) {
        match target {
            Some((false, _)) => self.outside_notebook += 1,
            Some((true, true)) => (),
            Some((true, false)) => self.invalid_or_inactive += 1,
            None => self.missing += 1,
        }
    }

    fn json(&self) -> Value {
        json!({"outside_notebook": self.outside_notebook,
               "missing": self.missing, "invalid_or_inactive": self.invalid_or_inactive})
    }
}

pub fn notebook_restore_preview(db: &Connection, book: Uuid) -> Result<Value> {
    // Called only on a private, read-only connection to a verified snapshot.
    let scope = book.to_string();
    let valid_book: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM heads h JOIN versions v ON v.id=h.id AND v.rev=h.rev
         WHERE h.id=?1 AND h.book=?1 AND json_extract(v.data,'$.content.kind')='book')",
        [&scope],
        |row| row.get(0),
    )?;
    if !valid_book {
        return Err("notebook not found in snapshot".into());
    }

    let mut docs = Vec::new();
    let mut revisions = 0;
    let mut excluded_history = 0;
    let mut inventory = db.prepare(
        "WITH scoped AS MATERIALIZED (
           SELECT h.id,h.rev,h.archived,json_extract(head.data,'$.content.kind') AS kind
           FROM heads h JOIN versions head ON head.id=h.id AND head.rev=h.rev
           WHERE h.book=?1 AND h.id<>?1
         )
         SELECT s.id,s.rev,s.archived,s.kind,v.rev,json_extract(v.data,'$.book')=?1
         FROM scoped s JOIN versions v ON v.id=s.id ORDER BY s.id,v.rev",
    )?;
    let mut rows = inventory.query([&scope])?;
    let (mut id, mut kind, mut head, mut archived, mut versions) =
        (String::new(), String::new(), 0i64, false, Vec::<i64>::new());
    while let Some(row) = rows.next()? {
        if revisions + excluded_history == MAX_VERSIONS {
            return Err("notebook preview exceeds 100000 revision records".into());
        }
        let next = row.get_ref(0)?.as_str()?;
        if id != next {
            if !id.is_empty() {
                docs.push(json!({"id": id, "kind": kind, "head": head,
                                 "archived": archived, "revisions": versions}));
            }
            id = next.to_owned();
            head = row.get(1)?;
            archived = row.get(2)?;
            kind = row.get(3)?;
            versions.clear();
        }
        if row.get(5)? {
            versions.push(row.get(4)?);
            revisions += 1;
        } else {
            excluded_history += 1;
        }
    }
    if !id.is_empty() {
        docs.push(json!({"id": id, "kind": kind, "head": head,
                         "archived": archived, "revisions": versions}));
    }
    Ok(json!({
        "format": "gewu-notebook-restore-preview-v1",
        "scope": scope,
        "mode": "preview_only",
        "documents": docs,
        "revision_count": revisions,
        "excluded_history_count": excluded_history,
        "unresolved": dependencies(db, &scope)?,
        "limits": [
            "current_notebook_membership_only",
            "dependency_check_current_active_documents_only",
            "no_historical_link_or_pdf_geometry_validation",
            "no_studio_state_chat_evidence_or_workspace_settings_preview",
            "no_notebook_restore_or_merge"
        ]
    }))
}

fn dependencies(db: &Connection, book: &str) -> Result<Value> {
    // Each active note's name is local to the selected notebook. Recompute
    // from the verified heads; do not trust a potentially stale derived index.
    let mut note_names = HashMap::new();
    let mut notes = db.prepare(
        "SELECT h.id,h.title,h.body FROM heads h JOIN versions v ON v.id=h.id AND v.rev=h.rev
         WHERE h.book=?1 AND h.archived=0 AND json_extract(v.data,'$.content.kind')='note'",
    )?;
    let mut rows = notes.query([book])?;
    while let Some(row) = rows.next()? {
        *note_names
            .entry(gewu_knowledge::key(row.get_ref(1)?.as_str()?))
            .or_insert(0usize) += 1;
    }
    drop(rows);
    let mut wiki_missing = 0;
    let mut wiki_ambiguous = 0;
    let mut pdf = Unresolved::default();
    let mut pdf_target = pdf_target(db)?;
    let mut rows = notes.query([book])?;
    while let Some(row) = rows.next()? {
        let id = row.get_ref(0)?.as_str()?;
        let text = row.get_ref(2)?.as_str()?;
        for link in gewu_knowledge::references(text) {
            match note_names.get(&link.target).copied().unwrap_or_default() {
                0 => wiki_missing += 1,
                1 => (),
                _ => wiki_ambiguous += 1,
            }
        }
        for (start, prefix) in text.match_indices("<!-- gewu:") {
            let remainder = &text[start + prefix.len()..];
            let Some(marker) = remainder.get(..36) else {
                continue;
            };
            if remainder[36..].starts_with(" -->") && Uuid::parse_str(marker).is_ok() {
                pdf.check(match &mut pdf_target {
                    Some(stmt) => stmt
                        .query_row(params![id, marker, book], |r| Ok((r.get(0)?, r.get(1)?)))
                        .optional()?,
                    None => None,
                });
            }
        }
    }

    let mut quiz = Unresolved::default();
    let mut quiz_targets = db.prepare(
        "SELECT CASE WHEN pv.id IS NOT NULL THEN p.book=?1 AND json_extract(pv.data,'$.book')=?1 END,
                coalesce(p.archived=0 AND json_extract(pv.data,'$.content.kind')='note'
                AND json_extract(pv.data,'$.archived')=0,0)
         FROM heads h JOIN versions v ON v.id=h.id AND v.rev=h.rev
         LEFT JOIN heads p ON p.id=json_extract(v.data,'$.content.source')
         LEFT JOIN versions pv ON pv.id=p.id AND pv.rev=json_extract(v.data,'$.content.source_rev')
         WHERE h.book=?1 AND h.archived=0 AND json_extract(v.data,'$.content.kind')='quiz'",
    )?;
    let mut rows = quiz_targets.query([book])?;
    while let Some(row) = rows.next()? {
        let backed_up: Option<bool> = row.get(0)?;
        let usable = row.get(1)?;
        quiz.check(backed_up.map(|inside| (inside, usable)));
    }
    Ok(json!({"pdf_source": pdf.json(), "quiz_source": quiz.json(),
              "wiki_target": {"missing_in_notebook": wiki_missing,
                              "ambiguous_in_notebook": wiki_ambiguous}}))
}

fn pdf_target(db: &Connection) -> Result<Option<Statement<'_>>> {
    // Early workspace formats don't necessarily contain the citation table.
    if !db
        .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='links'")?
        .exists([])?
    {
        return Ok(None);
    }
    Ok(Some(db.prepare(
        "SELECT h.book=?3,
                coalesce(h.archived=0 AND json_extract(v.data,'$.content.kind')='file' AND
                  json_extract(v.data,'$.content.digest')=CASE WHEN json_valid(l.citation)
                    THEN json_extract(l.citation,'$.source_sha256') END,0)
         FROM links l JOIN heads h ON h.id=l.source
         JOIN versions v ON v.id=h.id AND v.rev=h.rev
         WHERE l.note=?1 AND l.id=?2",
    )?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn valid_notebook_at_revision_limit_succeeds_one_more_fails_closed() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let path = temp.path().join("workspace");
        let db = open(&path)?;
        let book = "fe2dc54b-f869-4830-b4b2-3502339254a1";
        let note = "fd3d9600-450c-41d9-8804-239e806fcb6f";
        let tx = db.unchecked_transaction()?;
        tx.execute(
            "INSERT INTO versions (id,rev,data,request)
             VALUES (?1,1,json_object('id',?1,'book',?1,'rev',1,'title','book',
             'archived',json('false'),'content',json_object('kind','book')),'book')",
            [book],
        )?;
        tx.execute(
            "INSERT INTO heads (id,book,rev,archived,title,body) VALUES (?1,?1,1,0,'book','')",
            [book],
        )?;
        tx.execute(
            "WITH RECURSIVE nums(n) AS (VALUES (1) UNION ALL SELECT n+1 FROM nums WHERE n<?3)
             INSERT INTO versions (id,rev,data,request)
             SELECT ?1,n,json_object('id',?1,'book',?2,'rev',n,'title','note',
             'archived',json('false'),'content',json_object('kind','note','text','')),printf('note-%d',n)
             FROM nums",
            params![note, book, (MAX_VERSIONS+1) as i64],
        )?;
        tx.execute(
            "INSERT INTO heads (id,book,rev,archived,title,body) VALUES (?1,?2,?3,0,'note','')",
            params![note, book, (MAX_VERSIONS + 1) as i64],
        )?;
        tx.commit()?;
        check_workspace(&path, true)?;
        let scope = book.parse()?;
        let error = notebook_restore_preview(&db, scope).unwrap_err();
        assert_eq!(
            error.to_string(),
            "notebook preview exceeds 100000 revision records"
        );

        let tx = db.unchecked_transaction()?;
        tx.execute(
            "UPDATE heads SET rev=?2 WHERE id=?1",
            params![note, MAX_VERSIONS as i64],
        )?;
        tx.execute(
            "DELETE FROM versions WHERE id=?1 AND rev>?2",
            params![note, MAX_VERSIONS as i64],
        )?;
        tx.commit()?;
        check_workspace(&path, true)?;
        let report = notebook_restore_preview(&db, scope)?;
        assert_eq!(report["revision_count"], MAX_VERSIONS);
        let versions = report["documents"][0]["revisions"].as_array().unwrap();
        assert_eq!(versions.len(), MAX_VERSIONS);
        assert_eq!(versions.last().unwrap(), MAX_VERSIONS);
        Ok(())
    }
}
