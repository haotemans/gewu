use super::*;
use Change::*;

fn note(d: &Document) -> Result<&str> {
    match &d.content {
        Content::Note { text } => Ok(text),
        _ => Err("expected Markdown note".into()),
    }
}
fn validate(db: &Connection, d: &Document) -> Result<()> {
    if d.title.trim().is_empty() || d.title.len() > 512 || d.title.chars().any(char::is_control) {
        return Err("invalid title".into());
    }
    match &d.content {
        Content::Book if d.id != d.book => return Err("notebook ID must equal book".into()),
        Content::Book => return Ok(()),
        Content::File { digest } => {
            let exists: bool = db.query_row(
                "SELECT EXISTS(SELECT 1 FROM blobs WHERE digest=?)",
                [digest],
                |r| r.get(0),
            )?;
            if !exists {
                return Err("missing original file".into());
            }
        }
        Content::Quiz {
            question,
            choices,
            answer,
            explanation,
            source,
            source_rev,
        } => {
            let src = document(db, *source, Some(*source_rev))?;
            if src.book != d.book
                || src.archived
                || !matches!(src.content, Content::Note { .. })
                || question.trim().is_empty()
                || explanation.trim().is_empty()
                || !(2..=12).contains(&choices.len())
                || *answer >= choices.len()
                || choices.iter().any(|c| c.trim().is_empty())
                || choices
                    .iter()
                    .map(|s| s.trim())
                    .collect::<std::collections::HashSet<_>>()
                    .len()
                    != choices.len()
            {
                return Err("invalid question or source".into());
            }
        }
        _ => {}
    }
    active_book(db, d.book)
}
pub(crate) fn index(d: &Document) -> String {
    match &d.content {
        Content::Note { text } => text.clone(),
        Content::Chat { prompt, response } => format!("{prompt}\n{response}"),
        Content::Quiz {
            question,
            explanation,
            ..
        } => format!("{question}\n{explanation}"),
        _ => String::new(),
    }
}
pub(super) fn apply(db: &Connection, request: Uuid, c: Change) -> Result<Value> {
    let id = c.id();
    let d = if let Create {
        book,
        title,
        content,
        ..
    } = c
    {
        Document {
            id,
            book,
            rev: 1,
            title,
            content,
            archived: false,
        }
    } else {
        let mut d = document(db, id, None)?;
        let rev = match &c {
            Edit { rev, .. }
            | Move { rev, .. }
            | Rename { rev, .. }
            | Restore { rev, .. }
            | Archive { rev, .. }
            | Cite { rev, .. } => *rev,
            _ => unreachable!(),
        };
        if d.rev != rev {
            return Err("stale revision".into());
        }
        if !matches!(d.content, Content::Book) {
            active_book(db, d.book)?
        }
        if d.archived
            && !matches!(
                c,
                Archive {
                    archived: false,
                    ..
                } | Restore { .. }
            )
        {
            return Err("archived".into());
        }
        match c {
            Edit { text, .. } => {
                note(&d)?;
                d.content = Content::Note { text }
            }
            Move { book, .. } => {
                if matches!(d.content, Content::Book | Content::Quiz { .. }) {
                    return Err("cannot move notebook or graded content".into());
                }
                d.book = book
            }
            Rename { title, .. } => d.title = title,
            Archive { archived, .. } => d.archived = archived,
            Restore { version, .. } => {
                let old = document(db, id, Some(version))?;
                d = Document { rev, ..old }
            }
            Cite {
                source, selection, ..
            } => {
                let pdf = document(db, source, None)?;
                if pdf.book != d.book || pdf.archived {
                    return Err("source unavailable".into());
                }
                let bytes = super::read::bytes(db, &pdf)?;
                if !bytes.starts_with(b"%PDF-") {
                    return Err("PDF required".into());
                }
                let citation = PdfCitation::from_selection(&bytes, selection)?;
                let excerpt = citation.markdown_excerpt(&format!("{source}.pdf"))?;
                let text = format!("{}\n\n{excerpt}\n<!-- gewu:{request} -->\n", note(&d)?);
                d.content = Content::Note { text };
                db.execute(
                    "INSERT INTO links VALUES(?,?,?,?)",
                    params![
                        request.to_string(),
                        id.to_string(),
                        source.to_string(),
                        serde_json::to_string(&citation)?
                    ],
                )?;
            }
            Create { .. } => unreachable!(),
        }
        d.rev += 1;
        d
    };
    validate(db, &d)?;
    db.execute(
        "INSERT INTO versions VALUES(?,?,?,?)",
        params![
            id.to_string(),
            d.rev,
            serde_json::to_string(&d)?,
            request.to_string()
        ],
    )?;
    db.execute("INSERT INTO heads(id,book,rev,archived,title,body) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET book=excluded.book,rev=excluded.rev,archived=excluded.archived,title=excluded.title,body=excluded.body",params![id.to_string(),d.book.to_string(),d.rev,d.archived,d.title,index(&d)])?;
    Ok(json!({"id":id,"rev":d.rev,"book":d.book}))
}

fn scope(db: &Connection, book: Uuid, change: &Change) -> Result<()> {
    active_book(db, book)?;
    let allowed = match change {
        Create {
            book: b,
            content: Content::Note { .. } | Content::Quiz { .. } | Content::Chat { .. },
            ..
        } => book == *b,
        Rename { id, .. } | Edit { id, .. } | Archive { id, .. } | Move { id, .. } => {
            let d = document(db, *id, None)?;
            d.book == book && d.id != book
        }
        _ => false,
    };
    if !allowed {
        return Err("agent action outside scope".into());
    }
    Ok(())
}
pub(super) fn propose(
    db: &Connection,
    key: Uuid,
    book: Uuid,
    action: Change,
    reason: String,
    base: Option<i64>,
) -> Result<Value> {
    scope(db, book, &action)?;
    if reason.trim().is_empty() {
        return Err("reason required".into());
    }
    // Validate generated content before exposing it in the review queue.
    if let Create {
        id,
        book,
        title,
        content,
    } = &action
    {
        validate(
            db,
            &Document {
                id: *id,
                book: *book,
                rev: 1,
                title: title.clone(),
                content: content.clone(),
                archived: false,
            },
        )?;
    }
    let mode = db
        .query_row(
            "SELECT mode FROM policies WHERE book=?",
            [book.to_string()],
            |r| r.get::<_, String>(0),
        )
        .optional()?
        .map(|v| serde_json::from_str(&v))
        .transpose()?
        .unwrap_or(Policy::Manual);
    let low = matches!(
        action,
        Create {
            content: Content::Note { .. } | Content::Quiz { .. },
            ..
        }
    );
    let target_ok = match action {
        Move { book: dest, .. } => {
            dest == book
                || db
                    .query_row(
                        "SELECT mode FROM policies WHERE book=?",
                        [dest.to_string()],
                        |r| r.get::<_, String>(0),
                    )
                    .optional()?
                    .as_deref()
                    == Some("\"autonomous\"")
        }
        _ => true,
    };
    let auto = target_ok && (mode == Policy::Autonomous || (mode == Policy::Assisted && low));
    let result = if auto {
        Some(apply(db, key, action.clone())?)
    } else {
        None
    };
    let state = if auto { "applied" } else { "pending" };
    db.execute(
        "INSERT INTO proposals VALUES(?,?,?,?,?,?)",
        params![
            key.to_string(),
            book.to_string(),
            serde_json::to_string(&action)?,
            reason,
            state,
            base
        ],
    )?;
    Ok(json!({"proposal":key,"state":state,"result":result}))
}
fn settle(db: &Connection, proposal: Uuid, rev: i64) -> Result<()> {
    let id = proposal.to_string();
    let original = db
        .query_row(
            "SELECT original FROM verdicts WHERE proposal=?",
            [&id],
            |r| r.get::<_, String>(0),
        )
        .optional()?
        .unwrap_or_else(|| id.clone());
    if id != original
        && db.execute(
            "UPDATE proposals SET state='resolved' WHERE id=? AND state='pending'",
            [&original],
        )? != 1
    {
        return Err("original conflict already closed".into());
    }
    db.execute("UPDATE proposals SET state='superseded' WHERE state='pending' AND id IN (SELECT proposal FROM verdicts WHERE original=?) AND id!=?",params![original,id])?;
    db.execute(
        "UPDATE conflicts SET resolved=? WHERE proposal=?",
        params![rev, original],
    )?;
    Ok(())
}
pub fn dispatch(db: &Connection, key: Uuid, cmd: Command) -> Result<(&'static str, Value)> {
    use Command::*;
    let result = match cmd {
        Apply { change } => apply(db, key, change)?,
        Policy { book, mode } => {
            active_book(db, book)?;
            db.execute("INSERT INTO policies VALUES(?,?) ON CONFLICT(book) DO UPDATE SET mode=excluded.mode",params![book.to_string(),serde_json::to_string(&mode)?])?;
            json!({"book":book,"mode":mode})
        }
        Propose {
            book,
            change,
            reason,
        } => return Ok(("agent", propose(db, key, book, change, reason, None)?)),
        Resolve { proposal, text } => {
            let action: String = db.query_row(
                "SELECT action FROM proposals WHERE id=? AND state='pending' AND base IS NOT NULL",
                [proposal.to_string()],
                |r| r.get(0),
            )?;
            let Edit { id, rev, .. } = serde_json::from_str(&action)? else {
                return Err("expected merge proposal".into());
            };
            let result = apply(db, key, Edit { id, rev, text })?;
            settle(db, proposal, rev + 1)?;
            db.execute(
                "UPDATE proposals SET state='resolved' WHERE id=?",
                [proposal.to_string()],
            )?;
            json!({"proposal":proposal,"state":"resolved","result":result})
        }
        Review { proposal, approve } => {
            let (book, action) = db.query_row(
                "SELECT book,action FROM proposals WHERE id=? AND state='pending'",
                [proposal.to_string()],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
            )?;
            let result = if approve {
                let change = serde_json::from_str(&action)?;
                scope(db, book.parse()?, &change)?;
                let applied = apply(db, key, change)?;
                if let Some(rev) = applied["rev"].as_i64() {
                    settle(db, proposal, rev)?
                }
                Some(applied)
            } else {
                None
            };
            let state = if approve { "approved" } else { "rejected" };
            db.execute(
                "UPDATE proposals SET state=? WHERE id=?",
                params![state, proposal.to_string()],
            )?;
            json!({"proposal":proposal,"state":state,"result":result})
        }
        Merge { id, base, text } => {
            let d = document(db, id, None)?;
            let old = document(db, id, Some(base))?;
            if d.book != old.book || d.archived {
                return Err("scope changed".into());
            }
            let rev = d.rev;
            match diffy::merge(note(&old)?, note(&d)?, &text) {
                Ok(text) => apply(db, key, Edit { id, rev, text })?,
                Err(_) => {
                    // An unresolved incoming version must never bypass review, even in autonomous mode.
                    active_book(db, d.book)?;
                    let incoming = Edit { id, rev, text };
                    db.execute(
                        "INSERT INTO proposals VALUES(?,?,?,'overlapping edits','pending',?)",
                        params![
                            key.to_string(),
                            d.book.to_string(),
                            serde_json::to_string(&incoming)?,
                            base
                        ],
                    )?;
                    json!({"proposal":key,"state":"pending","base":base,"current":rev})
                }
            }
        }
        Answer { quiz, choice } => {
            let d = document(db, quiz, None)?;
            active_book(db, d.book)?;
            let Content::Quiz {
                choices,
                answer,
                explanation,
                source,
                source_rev,
                ..
            } = d.content
            else {
                return Err("quiz required".into());
            };
            if d.archived || choice >= choices.len() {
                return Err("invalid submission".into());
            }
            let correct = answer == choice;
            db.execute(
                "INSERT INTO answers VALUES(?,?,?,?,?)",
                params![
                    key.to_string(),
                    quiz.to_string(),
                    choice,
                    correct,
                    d.book.to_string()
                ],
            )?;
            db.execute(
                "INSERT INTO attempts(book,id,earned,possible) VALUES(?,?,?,1)",
                params![d.book.to_string(), key.to_string(), correct],
            )?;
            json!({"quiz":quiz,"correct":correct,"answer":answer,"explanation":explanation,"source":source,"source_rev":source_rev,"next":if correct{"advance"}else{"review"}})
        }
    };
    Ok(("user", result))
}
