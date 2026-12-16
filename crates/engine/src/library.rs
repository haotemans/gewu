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
    // Engine::execute already holds an IMMEDIATE transaction for check + write + receipt.
    let current = learning_goal(db, book)?;
    if current.revision != expected {
        return Err("stale learning goal".into());
    }
    if let Some(topic) = &goal {
        let plan = adaptive::learning_path(db, book, topic)?;
        if plan["steps"]
            .as_array()
            .ok_or("missing learning steps")?
            .iter()
            .any(|step| step["reason"] == "check_source")
        {
            return Err("stale learning source".into());
        }
    } else if current.goal.is_none() {
        return Err("no learning goal to clear".into());
    }
    // Retain the revision on clear: a stale first writer must not resurrect a deleted goal.
    let state = LearningGoal {
        revision: Some(key),
        goal,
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
    Ok(json!({"book":book,"revision":key}))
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
