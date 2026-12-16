//! Workspace preferences and version-pinned annotations. Paths never enter HTTP commands.
use super::*;

#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub struct Settings {
    pub context_chars: usize,
    pub daily_reviews: usize,
    pub autosave_ms: u64,
}
impl Default for Settings {
    fn default() -> Self {
        Self {
            context_chars: 12000,
            daily_reviews: 20,
            autosave_ms: 1500,
        }
    }
}
pub(super) fn settings(db: &Connection, book: Option<Uuid>) -> Result<Settings> {
    let key = book.map(|b| b.to_string()).unwrap_or_default();
    Ok(db.query_row("SELECT config FROM settings WHERE scope IN ('',?1) ORDER BY length(scope) DESC LIMIT 1",[key],|r|r.get::<_,String>(0)).optional()?.map(|s|serde_json::from_str(&s)).transpose()?.unwrap_or_default())
}
pub(super) fn configure(db: &Connection, book: Option<Uuid>, config: Settings) -> Result<Value> {
    if let Some(b) = book {
        active_book(db, b)?;
    }
    if !(500..=120000).contains(&config.context_chars)
        || !(1..=500).contains(&config.daily_reviews)
        || !(250..=60000).contains(&config.autosave_ms)
    {
        return Err("invalid settings".into());
    }
    db.execute(
        "INSERT OR REPLACE INTO settings VALUES(?,?)",
        params![
            book.map(|b| b.to_string()).unwrap_or_default(),
            serde_json::to_string(&config)?
        ],
    )?;
    Ok(json!({"book":book,"settings":config}))
}

// A goal is a notebook preference, not an AI memory. The namespaced key cannot
// be supplied to Configure (UUID or global only), or mask inherited settings.
#[derive(Default, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct LearningGoal {
    pub(super) revision: Option<Uuid>,
    pub(super) goal: Option<String>,
}

pub(super) fn learning_goal(db: &Connection, book: Uuid) -> Result<LearningGoal> {
    active_book(db, book)?;
    let raw = db
        .query_row(
            "SELECT config FROM settings WHERE scope=?",
            [format!("learning-goal:{book}")],
            |r| r.get::<_, String>(0),
        )
        .optional()?;
    match raw {
        None => Ok(LearningGoal::default()),
        Some(raw) => {
            let stored: LearningGoal = serde_json::from_str(&raw)?;
            if stored.revision.is_none() {
                return Err("missing learning goal revision".into());
            }
            Ok(stored)
        }
    }
}

pub(super) fn change_goal(
    db: &Connection,
    key: Uuid,
    book: Uuid,
    goal: Option<String>,
    expected: Option<Uuid>,
) -> Result<Value> {
    apply_course_plan(db, key, book, goal, expected, None)
}

fn apply_course_plan(
    db: &Connection,
    key: Uuid,
    book: Uuid,
    goal: Option<String>,
    expected: Option<Uuid>,
    restored_from: Option<Uuid>,
) -> Result<Value> {
    // Engine::run already holds an IMMEDIATE transaction for check + write + receipt.
    let current = learning_goal(db, book)?;
    if current.revision != expected {
        return Err("stale learning goal".into());
    }
    if restored_from.is_some()
        && current.goal == goal
        && !crate::learning_adjustment::has_adjustment(db, book, &current)?
    {
        return Err("course plan already selected".into());
    }
    let evidence = if let Some(topic) = &goal {
        let plan = adaptive::learning_path(db, book, topic)?;
        let steps = plan["steps"].as_array().ok_or("missing learning steps")?;
        if steps.iter().any(|step| step["reason"] == "check_source") {
            return Err("stale learning source".into());
        }
        let next = &plan["next"];
        let evidence = steps.iter().find(|step| step["topic"] == next["topic"]);
        // Compact historical context; no question/answer bodies or note text.
        // The actionable plan is always recalculated, not copied on restore.
        Some(json!({
            "ready": plan["ready"],
            "step_count": steps.len(),
            "next": next,
            "evidence": evidence.and_then(|step| step.get("evidence")),
            "unresolved_event": evidence.and_then(|step| step.get("unresolved_event")),
        }))
    } else {
        if current.goal.is_none() {
            return Err("no learning goal to clear".into());
        }
        None
    };
    let reason = if restored_from.is_some() {
        "restore"
    } else if goal.is_some() {
        "set"
    } else {
        "clear"
    };
    record_course_plan(
        db,
        key,
        book,
        current,
        CourseRevision {
            goal,
            reason,
            restored_from,
            basis: evidence,
        },
    )
}

pub(super) struct CourseRevision {
    pub(super) goal: Option<String>,
    pub(super) reason: &'static str,
    pub(super) restored_from: Option<Uuid>,
    pub(super) basis: Option<Value>,
}

/// All callers use Engine::run's IMMEDIATE transaction and check the active
/// revision before writing. The journal receipt never contains evidence.
pub(super) fn record_course_plan(
    db: &Connection,
    key: Uuid,
    book: Uuid,
    current: LearningGoal,
    change: CourseRevision,
) -> Result<Value> {
    // Retain the revision on clear: stale writers cannot resurrect it.
    let state = LearningGoal {
        revision: Some(key),
        goal: change.goal,
    };
    let scope = format!("learning-goal:{book}");
    db.execute(
        "INSERT INTO settings(scope,config) VALUES(?,?) ON CONFLICT(scope) DO UPDATE SET config=excluded.config",
        params![scope, serde_json::to_string(&state)?],
    )?;
    db.execute(
        "INSERT INTO preference_changes(scope,name,request) VALUES(?,'',?)",
        params![scope, key.to_string()],
    )?;
    let version_scope = format!("learning-plan-version:{book}:{key}");
    let version = json!({
        "previous":current, "goal":state.goal, "reason":change.reason,
        "restored_from":change.restored_from, "basis":change.basis,
    });
    db.execute(
        "INSERT INTO settings(scope,config) VALUES(?,?)",
        params![version_scope, version.to_string()],
    )?;
    db.execute(
        "INSERT INTO preference_changes(scope,name,request) VALUES(?,'',?)",
        params![version_scope, key.to_string()],
    )?;
    // Change-feed secret boundary: the event receipt has IDs only. Full
    // private snapshots can carry the namespaced preferences and history.
    Ok(json!({"book":book,"revision":key}))
}

// Ignore legacy receipts with no immutable version. The event journal gives
// a stable local cursor without publishing any topic names or study evidence.
const PLAN_SCOPE: &str = "p.scope=?1 AND p.name='' AND e.actor='user'
    AND json_extract(e.result,'$.book')=?2 AND json_extract(e.result,'$.revision')=e.request";
pub(super) fn plan_history(db: &Connection, book: Uuid, before: Option<i64>) -> Result<Value> {
    active_book(db, book)?;
    let mut stmt = db.prepare(&format!(
        "SELECT e.seq,e.created,e.request,v.config
         FROM preference_changes p JOIN events e ON e.request=p.request
         JOIN settings v ON v.scope=?3||e.request
         WHERE {PLAN_SCOPE} AND (?4 IS NULL OR e.seq<?4) ORDER BY e.seq DESC LIMIT 21"
    ))?;
    let mut rows = stmt.query(params![
        format!("learning-goal:{book}"),
        book.to_string(),
        format!("learning-plan-version:{book}:"),
        before
    ])?;
    let mut items = Vec::new();
    let mut cursor = None;
    let mut seq = 0;
    while let Some(row) = rows.next()? {
        if items.len() == 20 {
            cursor = Some(seq);
            break;
        }
        seq = row.get::<_, i64>(0)?;
        let revision: Uuid = row.get::<_, String>(2)?.parse()?;
        let mut item: Value = serde_json::from_str(&row.get::<_, String>(3)?)?;
        item["revision"] = json!(revision);
        item["created"] = json!(row.get::<_, i64>(1)?);
        items.push(item);
    }
    Ok(json!({"book":book,"items":items,"before":cursor}))
}

pub(super) fn restore_plan(
    db: &Connection,
    key: Uuid,
    book: Uuid,
    expected: Uuid,
    revision: Uuid,
) -> Result<Value> {
    active_book(db, book)?;
    if expected == revision {
        return Err("course plan already selected".into());
    }
    // The history must belong to this notebook. A cleared selection is an
    // explicit JSON null, unlike an old receipt with no plan data.
    let state: String = db
        .query_row(
            &format!(
                "SELECT v.config FROM preference_changes p JOIN events e ON e.request=p.request
                      JOIN settings v ON v.scope=?4||e.request
                      WHERE {PLAN_SCOPE} AND e.request=?3"
            ),
            params![
                format!("learning-goal:{book}"),
                book.to_string(),
                revision.to_string(),
                format!("learning-plan-version:{book}:")
            ],
            |row| row.get(0),
        )
        .optional()?
        .ok_or("learning plan revision unavailable")?;
    let version: Value = serde_json::from_str(&state)?;
    let goal: Option<String> =
        serde_json::from_value(version.get("goal").ok_or("missing course goal")?.clone())?;
    apply_course_plan(db, key, book, goal, Some(expected), Some(revision))
}

pub(super) fn annotate(
    db: &Connection,
    key: Uuid,
    id: Uuid,
    rev: i64,
    part: usize,
    quote: String,
    comment: String,
) -> Result<Value> {
    let d = document(db, id, None)?;
    active_book(db, d.book)?;
    if d.archived
        || rev != d.rev
        || quote.trim().is_empty()
        || comment.trim().is_empty()
        || !gewu_context::passage(db, &d, part)?.contains(&quote)
    {
        return Err("invalid annotation or stale selection".into());
    }
    db.execute(
        "INSERT INTO annotations VALUES(?,?,?,?,?,?)",
        params![key.to_string(), id.to_string(), rev, part, quote, comment],
    )?;
    Ok(json!({"annotation":key,"id":id,"rev":rev}))
}
pub(super) fn annotations(db: &Connection, id: Uuid) -> Result<Value> {
    let d = document(db, id, None)?;
    // Re-extraction can change a file's indexed parts without changing d.rev.
    // Check the original part (not another matching part) without fetching its
    // entire body across SQLite for every annotation.
    let mut s = db.prepare(
        "SELECT a.id,a.rev,a.part,a.quote,a.comment,COALESCE(instr(e.body,a.quote),0)>0
         FROM annotations a LEFT JOIN extracted e
             ON e.doc=a.doc AND e.part=a.part AND a.rev=?2 AND ?3
         WHERE a.doc=?1 ORDER BY a.rowid",
    )?;
    let rows = s.query_map(
        params![
            id.to_string(),
            d.rev,
            matches!(d.content, Content::File { .. })
        ],
        |r| {
            let rev: i64 = r.get(1)?;
            let part: usize = r.get(2)?;
            let quote: String = r.get(3)?;
            let retained = rev == d.rev
                && !quote.trim().is_empty()
                && match &d.content {
                    Content::Note { text } => part == 0 && text.contains(&quote),
                    Content::File { .. } => r.get(5)?,
                    _ => false,
                };
            Ok(json!({
                "id": r.get::<_, String>(0)?,
                "rev": rev,
                "stale": !retained,
                "part": part,
                "quote": quote,
                "comment": r.get::<_, String>(4)?,
            }))
        },
    )?;
    Ok(Value::Array(rows.collect::<rusqlite::Result<_>>()?))
}

impl Engine {
    /// Extraction runs outside the write lock. The original revision is rechecked at publish.
    pub fn extract(&mut self, id: Uuid, ocr: Option<&str>) -> Result<Value> {
        let d = document(&self.db, id, None)?;
        let bytes = read::bytes(&self.db, &d)?;
        let parts = gewu_research::extract(&d.title, &bytes, ocr)?;
        if parts.is_empty() {
            return Err("no readable sections".into());
        }
        let tx = self
            .db
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let current = document(&tx, id, None)?;
        active_book(&tx, current.book)?;
        if current.rev != d.rev || current.archived {
            return Err("source changed".into());
        }
        let key = id.to_string();
        tx.execute("DELETE FROM vectors WHERE doc=?", [&key])?;
        tx.execute("DELETE FROM extracted WHERE doc=?", [&key])?;
        for (i, p) in parts.iter().enumerate() {
            tx.execute(
                "INSERT INTO extracted VALUES(?,?,?,?,?)",
                params![key, i, p.label, p.text, p.metadata.to_string()],
            )?;
        }
        let result = json!({"op":"extract","id":id,"parts":parts.len(),"rev":d.rev});
        tx.execute(
            "INSERT INTO events(request,hash,actor,result) VALUES(?,'index','user',?)",
            params![Uuid::new_v4().to_string(), result.to_string()],
        )?;
        tx.commit()?;
        Ok(result)
    }
}
pub(super) fn parts(db: &Connection, id: Uuid, offset: usize) -> Result<Value> {
    let mut s=db.prepare("SELECT part,label,body,metadata FROM extracted WHERE doc=? AND part>=? ORDER BY part LIMIT 25")?;
    let mut rows = s.query(params![id.to_string(), offset])?;
    let mut out = vec![];
    while let Some(r) = rows.next()? {
        out.push(json!({"part":r.get::<_,usize>(0)?,"label":r.get::<_,String>(1)?,"text":r.get::<_,String>(2)?,"metadata":serde_json::from_str::<Value>(&r.get::<_,String>(3)?)?}));
    }
    Ok(Value::Array(out))
}

impl Engine {
    pub fn vault_base(&self, id: Uuid) -> Result<Option<String>> {
        Ok(self
            .db
            .query_row(
                "SELECT digest FROM vault_base WHERE id=?",
                [id.to_string()],
                |r| r.get(0),
            )
            .optional()?)
    }
    pub fn vault_mark(&self, id: Uuid, hash: &str) -> Result<()> {
        self.db.execute(
            "INSERT OR REPLACE INTO vault_base VALUES(?,?)",
            params![id.to_string(), hash],
        )?;
        Ok(())
    }
}
