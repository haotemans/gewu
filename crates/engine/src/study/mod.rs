//! A study pack is a reviewed, version-pinned projection of the selected
//! excerpts. Text from a provider never names a document, an activity, a URL
//! or an action. It can only refer to numbered entries in the approved list.
use super::*;
use guide::bounded;
use std::collections::HashSet;

mod chart;
mod extract;
#[cfg(feature = "ai")]
pub(crate) mod model;
mod notes;
mod review;
mod sources;
use chart::Chart;
pub(crate) use notes::snapshot;
#[cfg(feature = "ai")]
pub(crate) use review::requested_tasks;
pub(crate) use review::{drafts, requested as requested_choices};
pub use sources::StudyDocument;
pub(crate) use sources::sources;

#[derive(Serialize, Deserialize, Debug)]
#[serde(rename_all = "snake_case")]
enum Layout {
    Map,
    Steps,
}

#[derive(Serialize, Deserialize, Debug)]
#[serde(deny_unknown_fields)]
struct Point {
    #[serde(default)]
    parent: usize,
    label: String,
    detail: String,
    source: usize,
    #[serde(default)]
    quote: String,
}

#[derive(Serialize, Deserialize, Debug)]
#[serde(deny_unknown_fields)]
struct TaskItem {
    task: String,
    point: usize,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Quiz {
    point: usize,
    prompt: String,
    choices: Vec<String>,
    answer: usize,
    explanation: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Generated {
    title: String,
    summary: String,
    layout: Layout,
    points: Vec<Point>,
    checklist: Vec<TaskItem>,
    chart: Option<Value>,
    questions: Vec<Quiz>,
}

#[derive(Serialize, Deserialize)]
struct Question {
    id: Uuid,
    point: usize,
    prompt: String,
    choices: Vec<String>,
}

#[derive(Serialize, Deserialize)]
struct Pack {
    local: bool,
    title: String,
    summary: String,
    layout: Layout,
    points: Vec<Point>,
    checklist: Vec<TaskItem>,
    chart: Option<Chart>,
    chart_omitted: bool,
    questions: Vec<Question>,
}

fn single_line(s: &str, max: usize) -> bool {
    bounded(s, max) && !s.chars().any(char::is_control)
}

fn at<T>(items: &[T], number: usize) -> Result<&T> {
    number
        .checked_sub(1)
        .and_then(|i| items.get(i))
        .ok_or_else(|| "invalid study reference".into())
}

fn cited<'a>(sources: &'a [Selection], number: usize, quote: &str) -> Result<&'a str> {
    let text = at(sources, number)?
        .quote
        .as_deref()
        .ok_or("missing excerpt")?;
    if !bounded(quote, 400) || !text.contains(quote) {
        return Err("quotation absent from its selected source".into());
    }
    Ok(text)
}

impl Generated {
    fn validate(&self, sources: &[Selection], local: bool) -> Result<()> {
        if !single_line(&self.title, 90)
            || !bounded(&self.summary, 1400)
            || !(1..=10).contains(&self.points.len())
            || !(1..=12).contains(&self.checklist.len())
            || self.questions.len() > 5
            || (!local && self.questions.is_empty())
        {
            return Err("invalid study pack".into());
        }
        let mut seen = HashSet::new();
        for (index, point) in self.points.iter().enumerate() {
            // A one-based parent must be earlier in the array. Zero means
            // the topic, so cyclic or self-referencing maps are impossible.
            if point.parent > index
                || !single_line(&point.label, 60)
                || !bounded(&point.detail, 600)
                || !seen.insert(point.label.trim())
            {
                return Err("invalid study point".into());
            }
            cited(sources, point.source, &point.quote)?;
        }
        seen.clear();
        for item in &self.checklist {
            at(&self.points, item.point)?;
            if !single_line(&item.task, 240) || !seen.insert(item.task.trim()) {
                return Err("invalid study checklist".into());
            }
        }
        seen.clear();
        for q in &self.questions {
            at(&self.points, q.point)?;
            let mut choices = HashSet::new();
            if !bounded(&q.prompt, 500)
                || !seen.insert(q.prompt.trim())
                || !(2..=5).contains(&q.choices.len())
                || q.answer >= q.choices.len()
                || q.choices
                    .iter()
                    .any(|s| !bounded(s, 240) || !choices.insert(s.trim()))
                || !bounded(&q.explanation, 900)
            {
                return Err("invalid study question".into());
            }
        }
        Ok(())
    }
}

struct Origin<'a> {
    id: Uuid,
    book: Uuid,
    sources: &'a [Selection],
    evidence_digest: String,
    prompt: String,
    local: bool,
}

// The reader, the quiz review queue and all provenance commit in the same
// transaction. Keep the canonical chat readable for older clients.
fn save(db: &Connection, origin: Origin<'_>, input: Generated) -> Result<Value> {
    let Origin {
        id,
        book,
        sources,
        evidence_digest,
        prompt,
        local,
    } = origin;
    input.validate(sources, local)?;
    let requested = input.chart.is_some();
    let chart = input.chart.and_then(|v| Chart::checked(v, sources));
    let mut activities = vec![];
    let mut questions = vec![];
    let choice_count = requested_choices(&prompt);
    for q in input.questions {
        let point = at(&input.points, q.point)?;
        let clip = at(sources, point.source)?;
        let key = Uuid::new_v4();
        questions.push(Question {
            id: key,
            point: q.point,
            prompt: q.prompt.clone(),
            choices: q.choices.clone(),
        });
        activities.push((
            key,
            choice_count.is_some_and(|n| n != q.choices.len()),
            adaptive::Activity {
                source: clip.id,
                rev: clip.rev,
                requires: None,
                topic: point.label.clone(),
                prompt: q.prompt,
                explanation: q.explanation,
                exercise: adaptive::Exercise::Multiple {
                    choices: q.choices,
                    answers: vec![q.answer],
                },
            },
        ));
    }
    let pack = Pack {
        local,
        title: input.title,
        summary: input.summary,
        layout: input.layout,
        points: input.points,
        checklist: input.checklist,
        questions,
        chart_omitted: requested && chart.is_none(),
        chart,
    };
    let mut result = write::apply(
        db,
        id,
        Change::Create {
            id,
            book,
            title: format!("学习包 · {}", pack.title),
            content: Content::Chat {
                prompt,
                response: notes::overview(&pack, &[], false),
            },
        },
    )?;
    db.execute(
        "INSERT INTO study_packs(id,book,data,evidence_digest) VALUES(?,?,?,?)",
        params![
            id.to_string(),
            book.to_string(),
            serde_json::to_string(&pack)?,
            evidence_digest
        ],
    )?;
    for (key, count_mismatch, a) in activities {
        if local {
            adaptive::create(db, key, a)?;
        } else if count_mismatch {
            adaptive::draft(db, key, a)?;
        } else {
            guide::publish_exercise(db, key, book, a)?;
        }
        db.execute(
            "INSERT INTO study_questions(id,pack) VALUES(?,?)",
            params![key.to_string(), id.to_string()],
        )?;
    }
    result["study_pack"] = json!(true);
    Ok(result)
}

// This operation is always local and must be chosen explicitly. It neither
// retries a failed provider request nor labels extracts as model output.
pub(super) fn local(
    db: &Connection,
    id: Uuid,
    book: Uuid,
    sources: Vec<Selection>,
) -> Result<Value> {
    if !(1..=64).contains(&sources.len()) {
        return Err("choose study excerpts".into());
    }
    for s in &sources {
        guide::excerpt(db, book, s)?;
    }
    let context = Context {
        sources,
        ..Default::default()
    };
    let evidence = gewu_context::assemble(
        db,
        book,
        &context,
        library::settings(db, Some(book))?.context_chars,
    )?;
    let hash = digest(&serde_json::to_vec(&evidence)?);
    db.execute(
        "INSERT INTO conversations VALUES(?,NULL,?,?,?)",
        params![
            id.to_string(),
            context.sources[0].id.to_string(),
            serde_json::to_string(&context)?,
            evidence.to_string().chars().count()
        ],
    )?;
    let content = extract::generate(&context.sources, &evidence)?;
    save(
        db,
        Origin {
            id,
            book,
            sources: &context.sources,
            evidence_digest: hash,
            prompt: "按所选原文生成本地学习包".into(),
            local: true,
        },
        content,
    )
}

struct Loaded {
    pack: Pack,
    sources: Vec<Selection>,
    evidence: Value,
    checked: Vec<usize>,
    revision: i64,
}

pub(super) fn exists(db: &Connection, book: Uuid, id: Uuid) -> Result<bool> {
    Ok(db
        .prepare_cached("SELECT 1 FROM study_packs WHERE id=? AND book=?")?
        .exists(params![id.to_string(), book.to_string()])?)
}

// A fresh extraction can change passages without changing the file revision.
// Check the exact approved text on every reopen, grade and note publication.
// A lower *future* model budget must not prevent reading an existing result.
fn load(db: &Connection, book: Uuid, id: Uuid) -> Result<Loaded> {
    active_book(db, book)?;
    let (data,hash,context,checked,revision)=db.query_row(
        "SELECT p.data,p.evidence_digest,c.context,p.checked,p.revision FROM study_packs p
         JOIN conversations c ON c.id=p.id JOIN heads h ON h.id=p.id AND h.book=p.book AND NOT h.archived
         JOIN events e ON e.request=p.id AND e.actor='study_pack'
         WHERE p.id=? AND p.book=?",params![id.to_string(),book.to_string()],|r|
        Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?,r.get::<_,String>(3)?,r.get::<_,i64>(4)?)))?;
    let context: Context = serde_json::from_str(&context)?;
    if context.global
        || context.parent.is_some()
        || !context.memories.is_empty()
        || !(1..=64).contains(&context.sources.len())
        || context.sources.iter().any(|s| s.quote.is_none())
    {
        return Err("invalid study context".into());
    }
    let evidence = gewu_context::assemble(db, book, &context, 120_000)?;
    if digest(&serde_json::to_vec(&evidence)?) != hash {
        return Err("study sources changed".into());
    }
    Ok(Loaded {
        pack: serde_json::from_str(&data)?,
        sources: context.sources,
        evidence,
        checked: serde_json::from_str(&checked)?,
        revision,
    })
}

pub(super) fn check_activity(db: &Connection, id: Uuid) -> Result<()> {
    if let Some((key,book))=db.query_row(
        "SELECT q.pack,p.book FROM study_questions q JOIN study_packs p ON p.id=q.pack WHERE q.id=?",
        [id.to_string()], |r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?))).optional()? {
        load(db,book.parse()?,key.parse()?)?;
    }
    Ok(())
}

pub(super) fn update(
    db: &Connection,
    book: Uuid,
    id: Uuid,
    revision: i64,
    checked: Vec<usize>,
) -> Result<Value> {
    let loaded = load(db, book, id)?;
    if revision != loaded.revision
        || checked.windows(2).any(|a| a[0] >= a[1])
        || checked.iter().any(|&i| i >= loaded.pack.checklist.len())
    {
        return Err("invalid or outdated checklist".into());
    }
    if db.execute(
        "UPDATE study_packs SET checked=?,revision=revision+1 WHERE id=? AND book=? AND revision=?",
        params![
            serde_json::to_string(&checked)?,
            id.to_string(),
            book.to_string(),
            revision
        ],
    )? != 1
    {
        return Err("study pack changed".into());
    }
    Ok(json!({"id":id,"book":book,"revision":revision+1,"checked":checked}))
}

fn state(db: &Connection, book: Uuid, id: Uuid) -> Result<&'static str> {
    let status: Option<String> = db
        .query_row(
            "SELECT state FROM activity_drafts WHERE id=? AND book=?",
            params![id.to_string(), book.to_string()],
            |r| r.get(0),
        )
        .optional()?;
    Ok(match status.as_deref() {
        Some("pending") => "pending",
        Some("rejected") => "rejected",
        _ => "ready",
    })
}

// Never include the key for an unanswered question. A prior submitted
// answer may be resumed after a restart using its own local journal entry.
fn last_answer(db: &Connection, id: Uuid) -> Result<Option<Value>> {
    let row = db
        .query_row(
            "SELECT r.body,e.result FROM responses r JOIN events e ON e.request=r.id
        WHERE r.activity=? ORDER BY r.rowid DESC LIMIT 1",
            [id.to_string()],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
        )
        .optional()?;
    let Some((body, result)) = row else {
        return Ok(None);
    };
    let answer: Value = serde_json::from_str(&result)?;
    let picked: Value = serde_json::from_str(&body)?;
    let mut last = json!({"picked":picked,"correct":answer["correct"],"answer":answer["answer"],"explanation":answer["explanation"]});
    if answer["explanation_edited"] == true {
        last["explanation_edited"] = json!(true);
    }
    Ok(Some(last))
}

pub(super) fn read(db: &Connection, book: Uuid, id: Uuid) -> Result<Value> {
    let tx = db.unchecked_transaction()?;
    let loaded = load(&tx, book, id)?;
    let mut view = json!(loaded.pack);
    view["id"] = json!(id);
    view["book"] = json!(book);
    if !loaded.pack.local
        && let Some((model, prompt, seconds, structured)) = tx
            .query_row(
                "SELECT json_extract(j.body, '$.model'), json_extract(j.body, '$.prompt'),
                   (SELECT MAX(s.ended) FROM agent_steps s WHERE s.job=j.id) - j.created,
                   json_extract(j.body, '$.task.structured')
                 FROM jobs j WHERE j.id=? AND j.state='done'",
                [id.to_string()],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, Option<i64>>(2)?,
                        r.get::<_, Option<bool>>(3)?,
                    ))
                },
            )
            .optional()?
    {
        // Do not expose endpoints, raw drafts or the rest of the job.
        view["model"] = json!(model);
        // Derive the count on read so old packs stay editable and an
        // ignored instruction never silently truncates the model's list.
        if let Some(n) = review::requested_tasks(&prompt)
            && n != loaded.pack.checklist.len()
        {
            view["requested_tasks"] = json!(n);
        }
        view["prompt"] = json!(prompt);
        if structured == Some(true) {
            view["structured"] = json!(true);
        }
        // Checkpoints can be absent after a restore. Do not invent a duration.
        if let Some(seconds) = seconds.filter(|&v| v >= 0) {
            view["elapsed_seconds"] = json!(seconds);
        }
    }
    view["revision"] = json!(loaded.revision);
    view["checked"] = json!(loaded.checked);
    let mut sources = json!(loaded.sources);
    for (i, s) in loaded.sources.iter().enumerate() {
        sources[i]["title"] = loaded.evidence["sources"][i]["title"].clone();
        if !s.quote.as_deref().is_some_and(|v| !v.is_empty()) {
            return Err("missing study passage".into());
        }
    }
    view["sources"] = sources;
    if let Some(chart) = &loaded.pack.chart {
        view["chart"]["bounds"] = json!(chart.bounds());
    }
    let metrics = loaded.metrics();
    if !metrics.is_empty() {
        view["metrics"] = json!(metrics);
        for (i, metric) in metrics.iter().enumerate() {
            view["metrics"][i]["chart"]["bounds"] = json!(metric.chart.bounds());
        }
    }
    for (i, q) in loaded.pack.questions.iter().enumerate() {
        let status = state(&tx, book, q.id)?;
        view["questions"][i]["state"] = json!(status);
        if status == "ready"
            && let Some(last) = last_answer(&tx, q.id)?
        {
            view["questions"][i]["last"] = last;
        }
    }
    tx.commit()?;
    Ok(view)
}
