//! A personal Markdown note, explicitly composed by the reader. The preview
//! is read-only. Creation/append, provenance and the replay receipt commit
//! together via the existing request journal.
use super::*;

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NoteTarget {
    id: Uuid,
    rev: i64,
}

/// A note may replace the prose of a numbered study point. Its evidence,
/// parent and the learning activity always come from the original pack.
#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub(super) enum PointRevision {
    Personal {
        point: usize,
        label: String,
        detail: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        source: Option<usize>,
    },
    Metric {
        point: usize,
        column: String,
    },
}

/// One numbered checklist row in the personal note. Task and point numbers
/// are one-based. The completion bit is never supplied by the editor.
#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct TaskRevision {
    pub item: usize,
    pub task: String,
    pub points: Vec<usize>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct PackSnapshot {
    pub id: Uuid,
    pub revision: i64,
    #[serde(default)]
    pub answers: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub metric: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub supplement: Vec<usize>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub revisions: Vec<PointRevision>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub task_revisions: Vec<TaskRevision>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ReadingNote {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pack: Option<Box<PackSnapshot>>,
    book: Uuid,
    source: Option<Selection>,
    target: Option<NoteTarget>,
    title: String,
    memo: String,
    include_quote: bool,
    guide: Option<Uuid>,
    #[serde(default)]
    points: Vec<usize>,
    #[serde(default)]
    tasks: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    checked: Vec<usize>,
}

#[derive(Serialize, Deserialize)]
struct Pin {
    id: Uuid,
    rev: i64,
    part: usize,
    part_digest: String,
    start: usize,
    end: usize,
}

struct Prepared {
    title: String,
    markdown: String,
    pin: Option<Pin>,
    pins: Vec<Pin>,
    target: Option<(NoteTarget, String)>,
    approval: String,
}

// Only the user's own memo supplies Markdown. Preserve quoted text literally,
// including wiki syntax, images, link targets and citation-looking comments.
pub(super) fn literal(text: &str) -> String {
    let mut plain = String::new();
    for ch in text.chars() {
        // Escaping ordinary parentheses creates math delimiters in
        // TextView. Link brackets are already escaped independently.
        if r#"\`*_[]<>{}#!|$~"#.contains(ch) {
            plain.push('\\');
        }
        plain.push(ch);
    }
    plain
}

const ANCHOR: &str = "[返回原文](#gewu-reading-";
fn anchor(request: Uuid) -> String {
    format!("{ANCHOR}{request})")
}

fn pack_link(request: Uuid) -> String {
    format!("[打开交互学习包](#gewu-study-{request})")
}

fn pin_excerpt(db: &Connection, book: Uuid, source: &Selection) -> Result<(Document, Pin)> {
    let (doc, text) = guide::excerpt(db, book, source)?;
    let body = gewu_context::passage(db, &doc, source.part)?;
    let start = body.find(text).ok_or("excerpt changed")?;
    Ok((
        doc,
        Pin {
            id: source.id,
            rev: source.rev,
            part: source.part,
            part_digest: digest(body.as_bytes()),
            start,
            end: start + text.len(),
        },
    ))
}

fn prepare(db: &Connection, request: Uuid, plan: &ReadingNote) -> Result<Prepared> {
    active_book(db, plan.book)?;
    if plan.memo.chars().count() > 32000
        || plan.memo.contains('\0')
        || plan.points.len() > 6
        || plan.checked.len() > plan.points.len()
        || (!plan.tasks && !plan.checked.is_empty())
        || (plan.tasks && plan.points.is_empty())
        || plan.checked.windows(2).any(|item| item[0] >= item[1])
        || plan.checked.iter().any(|i| !plan.points.contains(i))
    {
        return Err("invalid reading note".into());
    }
    let mut sections = Vec::new();
    if !plan.memo.trim().is_empty() {
        sections.push(plan.memo.clone());
    }
    let mut pin = None;
    let mut pins = vec![];
    if let Some(pack) = &plan.pack {
        if plan.source.is_some()
            || plan.guide.is_some()
            || plan.include_quote
            || !plan.points.is_empty()
        {
            return Err("choose a study pack or an excerpt".into());
        }
        let (text, sources) =
            study::snapshot(db, plan.book, pack, plan.target.as_ref().map(|t| t.id))?;
        sections.push(pack_link(request));
        sections.push(text);
        let mut links = String::from("### 资料来源\n");
        for (i, source) in sources {
            let (doc, pin) = pin_excerpt(db, plan.book, &source)?;
            let label = if matches!(doc.content, Content::File { .. }) {
                format!(" · {}", literal(&guide::part_name(db, &doc, &source)?))
            } else {
                String::new()
            };
            pins.push(pin);
            let kind = if pack.supplement.contains(&i) {
                "我的补充 · "
            } else {
                ""
            };
            links.push_str(&format!(
                "\n- {kind}来源 {i}　{}{label} · 版本 {}　{ANCHOR}{request}-{})",
                literal(&doc.title),
                doc.rev,
                pins.len()
            ));
        }
        sections.push(links);
    } else if let Some(source) = &plan.source {
        let (doc, verified) = pin_excerpt(db, plan.book, source)?;
        let text = source.quote.as_deref().ok_or("missing excerpt")?;
        pin = Some(verified);
        if plan.include_quote {
            sections.push(
                text.lines()
                    .map(|line| format!("> {}", literal(line)))
                    .collect::<Vec<_>>()
                    .join("\n"),
            );
        }
        if let Some(id) = plan.guide {
            sections.push(guide::note_points(
                db,
                plan.book,
                id,
                source,
                &plan.points,
                plan.tasks,
                &plan.checked,
            )?);
        } else if !plan.points.is_empty() {
            return Err("missing reading guide".into());
        }
        if sections.is_empty() {
            return Err("write a note or choose an excerpt".into());
        }
        let part = match doc.content {
            Content::File { .. } => {
                let label = guide::part_name(db, &doc, source)?;
                format!(" · {}", literal(&label))
            }
            _ => String::new(),
        };
        sections.push(format!(
            "来源　{}{} · 版本 {}　{}",
            literal(&doc.title),
            part,
            doc.rev,
            anchor(request)
        ));
    } else if plan.include_quote
        || plan.guide.is_some()
        || !plan.points.is_empty()
        || sections.is_empty()
    {
        return Err("missing reading source or memo".into());
    }
    let (title, target) = match &plan.target {
        None => {
            write::validate_title(&plan.title)?;
            (plan.title.clone(), None)
        }
        Some(target) => {
            let doc = document(db, target.id, None)?;
            if doc.book != plan.book
                || doc.archived
                || doc.rev != target.rev
                || plan.source.as_ref().is_some_and(|s| s.id == doc.id)
                || pins.iter().any(|p| p.id == doc.id)
            {
                return Err("target note changed".into());
            }
            let Content::Note { text } = doc.content else {
                return Err("expected Markdown note".into());
            };
            (
                doc.title,
                Some((
                    NoteTarget {
                        id: target.id,
                        rev: target.rev,
                    },
                    text,
                )),
            )
        }
    };
    let markdown = sections.join("\n\n");
    let approval = if pins.is_empty() {
        digest(&serde_json::to_vec(&(
            request, plan, &title, &markdown, &pin,
        ))?)
    } else {
        digest(&serde_json::to_vec(&(
            request, plan, &title, &markdown, &pins,
        ))?)
    };
    Ok(Prepared {
        title,
        markdown,
        target,
        pin,
        pins,
        approval,
    })
}

pub(super) fn preview(db: &Connection, request: Uuid, plan: ReadingNote) -> Result<Value> {
    let tx = db.unchecked_transaction()?;
    let p = prepare(&tx, request, &plan)?;
    tx.commit()?;
    Ok(json!({"title":p.title,"markdown":p.markdown,"approval_digest":p.approval}))
}

pub(super) fn save(
    db: &Connection,
    request: Uuid,
    plan: ReadingNote,
    approval: String,
) -> Result<Value> {
    let p = prepare(db, request, &plan)?;
    if p.approval != approval {
        return Err("preview this reading note again".into());
    }
    let change = if let Some((target, mut text)) = p.target {
        if !text.is_empty() {
            text.push_str("\n\n");
        }
        text.push_str(&p.markdown);
        Change::Edit {
            id: target.id,
            rev: target.rev,
            text,
        }
    } else {
        Change::Create {
            id: request,
            book: plan.book,
            title: p.title,
            content: Content::Note { text: p.markdown },
        }
    };
    let mut result = write::apply(db, request, change)?;
    result["pin"] = json!(p.pin);
    if let Some(pack) = plan.pack {
        result["pack"] = json!(pack.id);
        result["pins"] = json!(p.pins);
    }
    Ok(result)
}

/// Sidebar metadata only. Match the current Markdown against this note's own
/// receipts in one snapshot. Never resolve passages or load Office files here.
/// Clicking a reference still verifies the source version and digest in resolve.
pub(super) fn links(db: &Connection, book: Uuid, note: Uuid, rev: i64) -> Result<Value> {
    let tx = db.unchecked_transaction()?;
    active_book(&tx, book)?;
    let d = document(&tx, note, None)?;
    let Content::Note { text } = d.content else {
        return Err("expected note".into());
    };
    if d.book != book || d.archived || d.rev != rev {
        return Err("note changed".into());
    }
    let mut positions = std::collections::HashMap::new();
    for (pos, _) in text.match_indices(ANCHOR) {
        let start = pos + ANCHOR.len();
        if let Some(n) = text[start..].bytes().take(40).position(|b| b == b')')
            && (36..=39).contains(&n)
        {
            positions.entry(&text[start..start + n]).or_insert(pos);
        }
    }
    let mut result = Vec::new();
    if !positions.is_empty() {
        // versions is keyed by (id, rev), events has a unique request index.
        // A pasted link from a different note cannot introduce a new source.
        let mut stmt = tx.prepare(
            "SELECT e.request,json_extract(e.result,'$.pin'),json_extract(e.result,'$.pins'),json_extract(e.result,'$.pack')
             FROM versions v JOIN events e ON e.request=v.request
             WHERE v.id=?1 AND e.actor='reading_note'
               AND json_extract(e.result,'$.id')=?1 AND json_extract(e.result,'$.book')=?2",
        )?;
        let mut rows = stmt.query(params![note.to_string(), book.to_string()])?;
        while let Some(row) = rows.next()? {
            let request: String = row.get(0)?;
            if let Some(raw) = row.get::<_, Option<String>>(2)? {
                let pins: Vec<Pin> = serde_json::from_str(&raw)?;
                let pack = row.get::<_, String>(3)?;
                let linked = text.contains(&pack_link(request.parse()?));
                for (i, pin) in pins.iter().enumerate() {
                    let token = format!("{request}-{}", i + 1);
                    if let Some(&pos) = positions.get(token.as_str()) {
                        let mut value =
                            json!({"request":token,"id":pin.id,"rev":pin.rev,"part":pin.part});
                        if linked {
                            value["pack"] = json!(pack);
                        }
                        result.push((pos, value));
                    }
                }
            }
            if let Some(&pos) = positions.get(request.as_str())
                && let Some(raw) = row.get::<_, Option<String>>(1)?
            {
                let pin: Pin = serde_json::from_str(&raw)?;
                result.push((
                    pos,
                    json!({
                        "request":request, "id":pin.id, "rev":pin.rev, "part":pin.part,
                    }),
                ));
            }
        }
    }
    tx.commit()?;
    result.sort_unstable_by_key(|(pos, _)| *pos);
    Ok(Value::Array(
        result.into_iter().map(|(_, link)| link).collect(),
    ))
}

pub(super) fn resolve(
    db: &Connection,
    book: Uuid,
    note: Uuid,
    request: Uuid,
    index: Option<usize>,
) -> Result<Value> {
    let tx = db.unchecked_transaction()?;
    active_book(&tx, book)?;
    let d = document(&tx, note, None)?;
    let Content::Note { text } = d.content else {
        return Err("expected note".into());
    };
    let link = index.map_or_else(|| anchor(request), |i| format!("{ANCHOR}{request}-{i})"));
    if d.book != book || d.archived || !text.contains(&link) {
        return Err("unavailable note or link".into());
    }
    let result: String = tx.query_row(
        "SELECT result FROM events WHERE request=? AND actor='reading_note' AND json_extract(result,'$.id')=? AND json_extract(result,'$.book')=?",
        params![request.to_string(),note.to_string(),book.to_string()], |r| r.get(0))?;
    let mut receipt: Value = serde_json::from_str(&result)?;
    let pin: Pin = serde_json::from_value(match index {
        Some(i) => receipt["pins"]
            .get_mut(i.checked_sub(1).ok_or("unknown pin")?)
            .ok_or("unknown pin")?
            .take(),
        None => receipt["pin"].take(),
    })?;
    let source = document(&tx, pin.id, None)?;
    if source.book != book || source.archived || source.rev != pin.rev {
        return Err("reading source changed".into());
    }
    let body = gewu_context::passage(&tx, &source, pin.part)?;
    if digest(body.as_bytes()) != pin.part_digest {
        return Err("reading index changed".into());
    }
    let quote = body
        .get(pin.start..pin.end)
        .ok_or("invalid reading range")?;
    tx.commit()?;
    Ok(json!({"id":pin.id,"rev":pin.rev,"part":pin.part,"quote":quote}))
}

pub(super) fn pack(db: &Connection, book: Uuid, note: Uuid, request: Uuid) -> Result<Value> {
    let tx = db.unchecked_transaction()?;
    active_book(&tx, book)?;
    let d = document(&tx, note, None)?;
    if d.book != book
        || d.archived
        || !matches!(d.content,Content::Note{text} if text.contains(&pack_link(request)))
    {
        return Err("unavailable study link".into());
    }
    let id=tx.query_row(
        "SELECT json_extract(e.result,'$.pack') FROM events e JOIN versions v ON v.request=e.request
         WHERE e.request=?1 AND e.actor='reading_note' AND v.id=?2
            AND json_extract(e.result,'$.id')=?2 AND json_extract(e.result,'$.book')=?3",
        params![request.to_string(),note.to_string(),book.to_string()],|r|r.get::<_,String>(0))?;
    tx.commit()?;
    Ok(json!({"id":id}))
}
