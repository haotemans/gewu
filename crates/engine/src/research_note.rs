//! Local handoff of a completed review to an explicitly approved Markdown note.
use super::*;
use std::fmt::Write;

/// This identifier depends on the job, not the approval request ID. A new
/// request cannot publish a second copy of the same reviewed response.
fn note_id(chat: Uuid) -> Uuid {
    let mut hasher = Sha256::new();
    hasher.update(b"gewu/research-note/v1");
    hasher.update(chat.as_bytes());
    let mut bytes = [0; 16];
    bytes.copy_from_slice(&hasher.finalize()[..16]);
    uuid::Builder::from_custom_bytes(bytes).into_uuid()
}

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ResearchReviewCursor {
    book: Uuid,
    created: i64,
    chat: Uuid,
}

impl Engine {
    /// Console/desktop selection aid, intentionally not an HTTP Query variant.
    /// The full approval preview still checks evidence and all current revisions.
    pub fn research_review_candidates(
        &self,
        book: Uuid,
        after: Option<ResearchReviewCursor>,
    ) -> Result<Value> {
        if after.is_some_and(|a| a.book != book) {
            return Err("research review cursor is outside notebook".into());
        }
        let tx = self.db.unchecked_transaction()?;
        active_book(&tx, book)?;
        let (items, next) = {
            // Bound JSON and source checks to the materialized key page;
            // selecting/sorting the keys doesn't read whole notes or extracts.
            let mut notes = tx.prepare_cached(
                "WITH head_page AS MATERIALIZED (
                   SELECT h.id,j.created FROM heads h JOIN jobs j ON j.id=h.id AND j.state='done'
                   WHERE h.book=?1 AND h.rev=1 AND NOT h.archived AND j.created IS NOT NULL
                     AND (?2 IS NULL OR j.created < ?2 OR (j.created=?2 AND h.id > ?3))
                   ORDER BY j.created DESC,h.id LIMIT 33
                 )
                 SELECT p.id,(
                   SELECT substr(json_extract(v.data,'$.content.prompt'),1,80)
                   FROM jobs j JOIN versions v ON v.id=j.id AND v.rev=1
                   JOIN conversations c ON c.id=j.id
                   JOIN heads seed ON seed.id=c.source AND seed.book=?1 AND NOT seed.archived
                   JOIN events e ON e.request=j.id AND e.hash='ai' AND e.actor='tutor'
                   WHERE j.id=p.id AND json_extract(v.data,'$.content.kind')='chat'
                     AND json_extract(j.body,'$.task.role')='dialogue'
                     AND json_type(j.body,'$.task.review')='true'
                     AND json_extract(j.body,'$.revision')=seed.rev
                     AND coalesce(json_extract(c.context,'$.global'),0)=0
                     AND json_extract(c.context,'$.parent') IS NULL
                     AND coalesce(json_array_length(c.context,'$.memories'),0)=0
                     AND json_array_length(c.context,'$.sources') BETWEEN 1 AND 16
                     AND NOT EXISTS(
                       SELECT 1 FROM json_each(c.context,'$.sources') s
                       LEFT JOIN heads src ON src.id=json_extract(s.value,'$.id')
                         AND src.book=?1 AND src.rev=json_extract(s.value,'$.rev')
                         AND NOT src.archived
                       WHERE src.id IS NULL
                     )
                     AND 'done'=(SELECT state FROM agent_steps WHERE job=j.id
                                 AND step='reviewer' ORDER BY attempt DESC LIMIT 1)
                 ),p.created FROM head_page p ORDER BY p.created DESC,p.id",
            )?;
            let mut rows = notes.query(params![
                book.to_string(),
                after.map(|a| a.created),
                after.map(|a| a.chat.to_string()),
            ])?;
            let mut exists = tx.prepare_cached("SELECT 1 FROM heads WHERE id=?")?;
            let mut candidates = Vec::new();
            let mut last = None;
            for _ in 0..32 {
                let Some(row) = rows.next()? else { break };
                let chat: Uuid = row.get_ref(0)?.as_str()?.parse()?;
                // Advance over *examined* rows even when none can be shown.
                last = Some(ResearchReviewCursor {
                    book,
                    chat,
                    created: row.get(2)?,
                });
                if let Some(prompt) = row.get::<_, Option<String>>(1)?
                    && !exists.exists([note_id(chat).to_string()])?
                {
                    candidates.push(json!({"chat":chat,"prompt":prompt}));
                }
            }
            let next = if rows.next()?.is_some() { last } else { None };
            (candidates, next)
        };
        tx.commit()?;
        Ok(json!({"items":items,"next":next}))
    }
}

#[derive(Serialize)]
pub(super) struct Preview {
    book: Uuid,
    chat: Uuid,
    id: Uuid,
    title: String,
    markdown: String,
    sources: Value,
    evidence_digest: String,
}

impl Preview {
    pub(super) fn json(self) -> Result<Value> {
        Ok(json!({"digest":self.digest()?,"note":self}))
    }
    fn digest(&self) -> Result<String> {
        Ok(digest(&serde_json::to_vec(&(
            "gewu/research-note/approval/v1",
            self,
        ))?))
    }
}

pub(super) fn preview(db: &Connection, book: Uuid, chat: Uuid, title: String) -> Result<Preview> {
    active_book(db, book)?;
    write::validate_title(&title)?;
    let chat_head = document(db, chat, None)?;
    let Content::Chat { response, .. } = chat_head.content else {
        return Err("completed reviewed dialogue required".into());
    };
    if chat_head.book != book || chat_head.archived || chat_head.rev != 1 {
        return Err("reviewed dialogue changed or outside notebook".into());
    }
    if response.trim().is_empty() || response.len() > 128 * 1024 {
        return Err("reviewed response outside publication limits".into());
    }
    // AI commit creates revision 1 from the reviewer output, records the
    // event and completes the job atomically. Completion clears intermediate
    // output for privacy; read the final Chat, not a second saved copy.
    let (source_id, revision, raw, evidence_digest) = db
        .query_row(
            "SELECT c.source,json_extract(j.body,'$.revision'),c.context,
           json_extract(j.body,'$.task.digest')
         FROM jobs j JOIN conversations c ON c.id=j.id
         JOIN events e ON e.request=j.id AND e.hash='ai' AND e.actor='tutor'
         WHERE j.id=?1 AND j.state='done'
           AND json_extract(j.body,'$.request')=j.id
           AND json_extract(j.body,'$.source')=c.source
           AND json_extract(j.body,'$.task.role')='dialogue'
           AND json_type(j.body,'$.task.review')='true'
           AND json_extract(e.result,'$.id')=j.id
           AND 'done'=(SELECT state FROM agent_steps
                       WHERE job=j.id AND step='reviewer'
                       ORDER BY attempt DESC LIMIT 1)",
            [chat.to_string()],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                ))
            },
        )
        .optional()?
        .ok_or("completed reviewed dialogue required")?;
    let source = document(db, source_id.parse()?, None)?;
    if source.archived
        || source.book != book
        || source.rev != revision
        || !matches!(source.content, Content::Note { .. })
    {
        return Err("reviewed dialogue source changed".into());
    }
    let context: Context = serde_json::from_str(&raw)?;
    // Only source-grounded single-notebook reviews are publishable in this
    // slice. Don't silently carry memories or conversation history into notes.
    if context.global
        || context.parent.is_some()
        || !context.memories.is_empty()
        || !(1..=16).contains(&context.sources.len())
    {
        return Err(
            "select 1–16 sources from this notebook without memory or dialogue history".into(),
        );
    }
    let evidence = gewu_context::assemble(
        db,
        book,
        &context,
        library::settings(db, Some(book))?.context_chars,
    )?;
    if digest(&serde_json::to_vec(&evidence)?) != evidence_digest {
        return Err("reviewed evidence changed; a new review is required".into());
    }
    let id = note_id(chat);
    if db
        .prepare_cached("SELECT 1 FROM heads WHERE id=?")?
        .exists([id.to_string()])?
    {
        return Err("research note already published or identifier unavailable".into());
    }
    let mut markdown = response;
    markdown.push_str("\n\n## 送审资料\n\n以下为本次审阅所用的来源，不表示每项结论均已核实。\n\n");
    for (n, source) in context.sources.iter().enumerate() {
        writeln!(
            markdown,
            "- [{}] `{}` · 版本 `{}` · 片段 `{}`",
            n + 1,
            source.id,
            source.rev,
            source.part,
        )?;
    }
    Ok(Preview {
        book,
        chat,
        id,
        title,
        markdown,
        sources: evidence["sources"].clone(),
        evidence_digest,
    })
}

pub(super) fn publish(
    db: &Connection,
    request: Uuid,
    book: Uuid,
    chat: Uuid,
    title: String,
    approved: &str,
) -> Result<Value> {
    // Engine::execute already holds an IMMEDIATE transaction. Commit the
    // exact preview and approval receipt atomically, not as separate actions.
    let draft = preview(db, book, chat, title)?;
    if approved != draft.digest()? {
        return Err("view and approve the exact current research note".into());
    }
    let mut receipt = write::apply(
        db,
        request,
        Change::Create {
            id: draft.id,
            book,
            title: draft.title,
            content: Content::Note {
                text: draft.markdown,
            },
        },
    )?;
    receipt["chat"] = json!(chat);
    receipt["approval_digest"] = json!(approved);
    receipt["evidence_digest"] = json!(draft.evidence_digest);
    // Keep provenance without duplicating excerpts into the event feed.
    receipt["sources"] = json!(
        draft
            .sources
            .as_array()
            .ok_or("missing evidence")?
            .iter()
            .map(|s| json!({"id":s["id"],"rev":s["rev"],"part":s["part"]}))
            .collect::<Vec<_>>()
    );
    Ok(receipt)
}
