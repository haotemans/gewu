//! Pending previews belong to this local host session, never the shared database.
//! The browser can confirm a previously seen request but cannot replace its contents.
use super::*;
use gewu_engine::ai::Job;
use std::{
    collections::VecDeque,
    sync::{Arc, Mutex},
};

#[derive(Default, Clone)]
pub(super) struct Previews(Arc<Mutex<VecDeque<Job>>>);

impl Previews {
    pub(super) fn clear(&self) {
        if let Ok(mut queue) = self.0.lock() {
            queue.clear();
        }
    }

    pub(super) fn confirm(&self, body: Bytes) -> Result<Job> {
        let input: Value = serde_json::from_slice(&body)?;
        let request: Uuid = serde_json::from_value(input["request"].clone())?;
        if input != json!({"request":request,"allow_cloud":true}) {
            return Err("confirm the original preview only".into());
        }
        let mut queue = self.0.lock().map_err(|_| "preview queue unavailable")?;
        let mut job = queue
            .iter()
            .position(|p| p.request == request)
            .and_then(|index| queue.remove(index))
            .ok_or("unknown or already confirmed preview")?;
        if !job.approval.as_ref().is_some_and(|a| a.current()) {
            return Err("expired preview".into());
        }
        job.allow_cloud = true;
        Ok(job)
    }
}

pub(super) fn preview(app: &App, body: Bytes) -> Result<Value> {
    let status = app
        .ai_status
        .read()
        .map_err(|_| "model status unavailable")?
        .clone();
    let model = status.model.trim().to_owned();
    if model.is_empty() {
        return Err("model disabled".into());
    }
    let input: Value = serde_json::from_slice(&body)?;
    let e = Engine::open(&app.path)?;
    let book: Uuid = serde_json::from_value(input["book"].clone())?;
    let ctx: gewu_engine::Context = serde_json::from_value(input["context"].clone())?;
    if ctx.global || ctx.sources.is_empty() {
        return Err("choose notebook sources".into());
    }
    let preview = e.query(Query::Context {
        book,
        context: ctx.clone(),
    })?;
    let (id, rev, task) = if input.get("guide").is_some() {
        if input["guide"] != true
            || input.get("topic").is_some()
            || ctx.sources.len() != 1
            || ctx.parent.is_some()
            || !ctx.memories.is_empty()
        {
            return Err("preview one reading selection".into());
        }
        let source = &ctx.sources[0];
        (
            source.id,
            source.rev,
            json!({"role":"guide","source":source}),
        )
    } else {
        let source = ctx
            .sources
            .iter()
            .find_map(|s| e.find_note(s.id).ok().flatten())
            .ok_or("select a Markdown note")?;
        if source.book != book {
            return Err("invalid notebook".into());
        }
        let task = if let Some(topic) = input.get("topic").and_then(Value::as_str) {
            // Practice sends a whole note, never silently expand a preview of a quote.
            let Content::Note { text } = &source.content else {
                return Err("expected note".into());
            };
            if ctx.sources.len() != 1
                || ctx.parent.is_some()
                || !ctx.memories.is_empty()
                || preview["evidence"]["sources"][0]["text"].as_str() != Some(text)
                || topic.trim().is_empty()
            {
                return Err("preview one complete note".into());
            }
            json!({"role":"practice","topic":topic})
        } else {
            json!({"role":"dialogue","context":ctx,"digest":preview["digest"]})
        };
        (source.id, source.rev, task)
    };
    let custom_endpoint = (!status.base_url.trim().is_empty()).then_some(status.endpoint);
    let mut job: Job = serde_json::from_value(json!({
        "request":Uuid::new_v4(),"source":id,"revision":rev,
        "model":model,"provider":status.provider,"endpoint":custom_endpoint,
        "allow_cloud":false,"prompt":input["prompt"],"task":task
    }))?;
    let result = e.preview_outbound(&mut job)?;
    let mut queue = app
        .previews
        .0
        .lock()
        .map_err(|_| "preview queue unavailable")?;
    queue.retain(|p| p.approval.as_ref().is_some_and(|a| a.current()));
    if queue.len() >= 16 {
        queue.pop_front();
    }
    queue.push_back(job);
    Ok(result)
}
