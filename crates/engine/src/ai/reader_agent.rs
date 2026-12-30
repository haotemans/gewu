//! Narrow workbench view of approved reader reviews. The general job queue,
//! provider settings, serialized tasks and intermediate drafts stay private.
use super::*;

impl Job {
    pub(super) fn is_study_pack(&self) -> bool {
        matches!(
            self.task,
            Task::Dialogue {
                study_pack: true,
                ..
            }
        )
    }

    // The preview, its approval digest, and the dispatched payload share
    // this exact instruction. The ordinary dialogue protocol is unchanged.
    pub(super) fn dialogue_payload(&self, mut evidence: Value) -> Value {
        if let Task::Dialogue {
            context,
            study_pack: true,
            ..
        } = &self.task
        {
            let columns = study::model::columns(&context.sources, &evidence);
            if !columns.is_empty() {
                evidence["columns"] = json!(columns);
            }
            if let Some(sources) = evidence["sources"].as_array_mut() {
                for (i, row) in sources.iter_mut().enumerate() {
                    // The host binds the immutable IDs and revisions in the
                    // approval. Models need only an ordinal to cite an excerpt.
                    *row = json!({"n": i + 1, "title": row["title"], "text": row["text"]});
                }
            }
        }
        json!({"instruction":self.prompt,"evidence":evidence})
    }

    pub fn is_reader_agent(&self) -> bool {
        self.approval.is_some() && matches!(self.task, Task::Dialogue { review: true, .. })
    }
}

impl Engine {
    pub fn reader_agents(&self, book: Uuid, request: Option<Uuid>) -> Result<Value> {
        self.recover_jobs()?;
        let tx = self.db.unchecked_transaction()?;
        active_book(&tx, book)?;
        let mut rows = Vec::new();
        {
            let mut stmt = tx.prepare(
                "SELECT j.id,j.state,j.created,
                    CASE WHEN ?2 IS NULL THEN substr(json_extract(j.body,'$.prompt'),1,80)
                         ELSE json_extract(j.body,'$.prompt') END,
                    json_extract(j.body,'$.task.study_pack'), json_extract(j.body,'$.approval.expires'),
                    json_extract(j.body,'$.task.structured')
                 FROM jobs j JOIN heads src ON src.id=json_extract(j.body,'$.source')
                 WHERE src.book=?1 AND (?2 IS NULL OR j.id=?2)
                   AND json_type(j.body,'$.approval')='object'
                   AND json_extract(j.body,'$.task.role')='dialogue'
                   AND json_type(j.body,'$.task.review')='true'
                   AND (j.state!='done' OR EXISTS (
                     SELECT 1 FROM heads chat WHERE chat.id=j.id AND chat.book=?1 AND NOT chat.archived
                   ))
                 ORDER BY j.rowid DESC LIMIT 12",
            )?;
            let mut result =
                stmt.query(params![book.to_string(), request.map(|id| id.to_string())])?;
            while let Some(row) = result.next()? {
                let id: Uuid = row.get_ref(0)?.as_str()?.parse()?;
                let mut item = json!({"id":id,"state":row.get::<_,String>(1)?,
                    "created":row.get::<_,i64>(2)?,"prompt":row.get::<_,String>(3)?});
                if row.get::<_, Option<bool>>(4)? == Some(true) {
                    item["study_pack"] = json!(true);
                }
                if request.is_some() {
                    item["steps"] = gewu_agent::steps::trace(&tx, id)?;
                    item["expires"] = json!(row.get::<_, Option<i64>>(5)?);
                    if row.get::<_, Option<bool>>(6)? == Some(true) {
                        item["structured"] = json!(true);
                    }
                }
                rows.push(item);
            }
        }
        tx.commit()?;
        if request.is_some() {
            return rows.pop().ok_or_else(|| "review unavailable".into());
        }
        Ok(Value::Array(rows))
    }

    pub fn cancel_reader_agent(&mut self, book: Uuid, request: Uuid) -> Result<Value> {
        let run = self.reader_agents(book, Some(request))?;
        if !matches!(run["state"].as_str(), Some("queued" | "running")) {
            return Err("review not running".into());
        }
        self.cancel_job(request)?;
        self.reader_agents(book, Some(request))
    }
}
