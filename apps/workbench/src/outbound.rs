//! Pending previews belong to this local host session, never the shared database.
//! The browser can confirm a previously seen request but cannot replace its contents.
use super::*;
use gewu_engine::ai::Job;
use std::{
    collections::VecDeque,
    sync::{Arc, Mutex},
};

#[derive(Default, Clone)]
pub(super) struct Previews(
    Arc<Mutex<VecDeque<Job>>>,
    Arc<Mutex<Option<gewu_engine::ai::Illustration>>>,
);

impl Previews {
    pub(super) fn set_illustration(
        &self,
        pending: Option<gewu_engine::ai::Illustration>,
    ) -> Result<()> {
        *self.1.lock().map_err(|_| "preview unavailable")? = pending;
        Ok(())
    }

    pub(super) fn confirm_illustration(
        &self,
        input: Value,
    ) -> Result<gewu_engine::ai::Illustration> {
        let request: Uuid = serde_json::from_value(input["request"].clone())?;
        if input != json!({"op":"generate","request":request,"allow_cloud":true}) {
            return Err("confirm only the displayed diagram".into());
        }
        self.1
            .lock()
            .map_err(|_| "preview unavailable")?
            .take_if(|pending| pending.request == request)
            .ok_or_else(|| "unknown or already confirmed diagram".into())
    }

    pub(super) fn clear(&self) {
        if let Ok(mut queue) = self.0.lock() {
            queue.clear();
        }
    }

    pub(super) fn confirm(&self, body: Bytes, agent: bool) -> Result<Job> {
        let input: Value = serde_json::from_slice(&body)?;
        let request: Uuid = serde_json::from_value(input["request"].clone())?;
        if input != json!({"request":request,"allow_cloud":true}) {
            return Err("confirm the original preview only".into());
        }
        let mut queue = self.0.lock().map_err(|_| "preview queue unavailable")?;
        let mut job = queue
            .iter()
            .position(|p| p.request == request && p.is_reader_agent() == agent)
            .and_then(|index| queue.remove(index))
            .ok_or("unknown or already confirmed preview")?;
        if !job.approval.as_ref().is_some_and(|a| a.current()) {
            return Err("expired preview".into());
        }
        job.allow_cloud = true;
        Ok(job)
    }
}

pub(super) fn preview(app: &App, body: Bytes, agent: bool) -> Result<Value> {
    // Keep the settings read guard until queue insertion. Changing the
    // provider takes the write lock and clears all prior approvals.
    let status = app
        .ai_status
        .read()
        .map_err(|_| "model status unavailable")?;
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
    let study_pack = match input.get("study_pack") {
        None => false,
        Some(Value::Bool(enabled)) if agent => *enabled,
        _ => return Err("study packs require a reader review".into()),
    };
    // The schema is chosen by the engine. Clients can only enable the
    // standard study format, never forward provider options verbatim.
    if input.get("response_format").is_some() {
        return Err("custom formats are not supported".into());
    }
    let structured = match input.get("structured") {
        None => false,
        Some(Value::Bool(enabled)) if study_pack => *enabled,
        _ => return Err("expected a study format flag".into()),
    };
    let slow_local = match input.get("slow_local") {
        None => false,
        Some(Value::Bool(enabled)) if study_pack => *enabled,
        _ => return Err("expected a local study preview".into()),
    };
    if agent
        && (input.get("guide").is_some()
            || input.get("topic").is_some()
            || ctx.parent.is_some()
            || !ctx.memories.is_empty()
            || ctx.sources.len() > if study_pack { 64 } else { 16 }
            || ctx.sources.iter().any(|s| s.quote.is_none()))
    {
        return Err("choose only explicit reading excerpts".into());
    }
    let preview = e.query(Query::Context {
        book,
        context: ctx.clone(),
    })?;
    let (id, rev, task) = if agent {
        let source = &ctx.sources[0];
        (
            source.id,
            source.rev,
            json!({"role":"dialogue","context":ctx,"digest":preview["digest"],"review":true, "study_pack":study_pack, "structured":structured}),
        )
    } else if input.get("guide").is_some() {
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
    } else if let Some(topic) = input.get("topic").and_then(Value::as_str) {
        // Practice sends a whole note, never silently expand a preview of a quote.
        let source = e.find_note(ctx.sources[0].id)?.ok_or("expected note")?;
        let Content::Note { text } = &source.content else {
            return Err("expected note".into());
        };
        if source.book != book
            || ctx.sources.len() != 1
            || ctx.parent.is_some()
            || !ctx.memories.is_empty()
            || preview["evidence"]["sources"][0]["text"].as_str() != Some(text)
            || topic.trim().is_empty()
        {
            return Err("preview one complete note".into());
        }
        (
            source.id,
            source.rev,
            json!({"role":"practice","topic":topic}),
        )
    } else {
        let source = &ctx.sources[0];
        (
            source.id,
            source.rev,
            json!({"role":"dialogue","context":ctx,"digest":preview["digest"]}),
        )
    };
    let custom_endpoint =
        (status.endpoint != status.provider.endpoint()).then(|| status.endpoint.clone());
    let mut job: Job = serde_json::from_value(json!({
        "request":Uuid::new_v4(),"source":id,"revision":rev,
        "model":model,"provider":status.provider,"endpoint":custom_endpoint,
        "allow_cloud":false,"prompt":input["prompt"],"task":task
    }))?;
    let result = if agent {
        let mut shown = if slow_local {
            e.preview_slow_local_study(&mut job)?
        } else {
            e.preview_agent(&mut job)?
        };
        // A local model does not require a key. This flag is cached when
        // settings load, so preview never consults the credential store.
        shown["ready"] = json!(status.has_key);
        shown
    } else {
        e.preview_outbound(&mut job)?
    };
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

// Both ordinary questions and background reviews hold a blocking worker while
// waiting for the provider. Dropping only the browser request cannot stop it.
pub(super) fn run_queued(
    mut engine: Engine,
    request: Uuid,
    lifetime: DesktopLifetime,
) -> Result<Value> {
    let result = tokio::runtime::Handle::current()
        .block_on(lifetime.until_closed(engine.work(Some(request))));
    match result {
        Some(value) => value,
        None => {
            // Retire this one-shot approval. An upstream charge cannot be recalled.
            let _ = engine.cancel_job(request);
            Err("desktop closed during model request".into())
        }
    }
}

// Return once the approved request is durably enqueued. Reading, switching
// pages and stopping the job must work while a provider is still streaming.
pub(super) fn agent(app: &App, op: &str, body: Bytes) -> Result<Value> {
    let mut engine = Engine::open(&app.path)?;
    if op == "agent-start" {
        // Each review can run two simultaneous model streams. Bound live
        // jobs per host and reserve the slot before consuming the preview.
        static REVIEWS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
        let permit = REVIEWS.try_acquire()?;
        let job = app.previews.confirm(body, true)?;
        let queued = engine.enqueue(&job)?;
        let lifetime = app.lifetime.clone();
        tokio::task::spawn_blocking(move || {
            let _permit = permit;
            // work records a terminal state on error. Never log model content.
            let _ = run_queued(engine, job.request, lifetime);
        });
        return Ok(queued);
    }
    let input: Value = serde_json::from_slice(&body)?;
    let book: Uuid = serde_json::from_value(input["book"].clone())?;
    if op == "agent-list" && input == json!({"book":book}) {
        return engine.reader_agents(book, None);
    }
    let request: Uuid = serde_json::from_value(input["request"].clone())?;
    if input != json!({"book":book,"request":request}) {
        return Err("expected review identifier".into());
    }
    match op {
        "agent-status" => engine.reader_agents(book, Some(request)),
        "agent-cancel" => engine.cancel_reader_agent(book, request),
        _ => Err("unknown operation".into()),
    }
}
