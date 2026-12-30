//! Bind single turns to exact wire bytes. Reviews have their own consent protocol.
//! The digest is an integrity check, not a credential. Only the host retains pending jobs.
use super::*;
use std::time::{SystemTime, UNIX_EPOCH};

pub(super) const ANSWER: &str = "Answer the user using the selected context. Cite document id and part. Flag unsupported claims.";
pub(super) const PRACTICE: &str = r#"Use the selected note and topic performance to design the next exercise. Return JSON only with prompt, explanation, exercise. Valid exercise examples: {"kind":"fill","accepted":["4"]}, {"kind":"multiple","choices":["A","B"],"answers":[0]}, {"kind":"flashcard","back":"..."} or {"kind":"polynomial","coefficients":[0,0,1],"x":3,"tolerance":0.01}. Use zero-based answers and ascending polynomial coefficients."#;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct OutboundApproval {
    expires: u64,
    digest: String,
}

fn now() -> Result<u64> {
    Ok(SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs())
}

impl OutboundApproval {
    pub fn current(&self) -> bool {
        now().is_ok_and(|t| t < self.expires)
    }
}

pub(super) fn practice_payload(
    db: &Connection,
    book: Uuid,
    text: &str,
    prompt: &str,
    topic: &str,
) -> Result<Value> {
    let stats = adaptive::mastery(db, Some(book))?;
    let progress = stats
        .as_array()
        .and_then(|rows| rows.iter().find(|row| row["topic"] == topic));
    Ok(json!({"note":text,"instruction":prompt,"topic":topic,"progress":progress}))
}

// This policy applies before issuing a preview and before every individual
// invocation, including unpreviewed CLI jobs and downstream review stages.
fn preflight(
    db: &Connection,
    job: &Job,
    book: Uuid,
    chat: &Chat,
) -> Result<gewu_chat::CheckedRequest> {
    if matches!(job.task, Task::Dialogue { .. }) {
        // assemble() separately enforces the user's excerpt budget. A pack
        // also carries up to 64 source descriptors, the schema, bounded tool
        // results and two drafts. The provider's byte cap still applies.
        let envelope = if job.is_study_pack() { 48 * 1024 } else { 4096 };
        let max_chars = library::settings(db, Some(book))?
            .context_chars
            .saturating_add(envelope);
        let payload_chars: usize = chat
            .messages
            .iter()
            .filter(|m| matches!(m.role, Role::User))
            .map(|m| m.content.chars().count())
            .sum();
        if payload_chars > max_chars {
            return Err("reduce context or raise character limit".into());
        }
    }
    chat.checked_request_for(job.effective_endpoint())
        .map_err(|error| format!("provider: {error:?}").into())
}

fn fingerprint(
    job: &Job,
    book: Uuid,
    expires: u64,
    request: &gewu_chat::CheckedRequest,
) -> Result<String> {
    let binding = json!({
        "v":2,"request":job.request,"book":book,"source":job.source,"revision":job.revision,
        "task":job.task,"expires":expires,"provider":job.provider,
        "endpoint":job.effective_endpoint(),"body_sha256":digest(request.bytes()),
        "max_request_bytes":request.limit(),
    });
    Ok(digest(&serde_json::to_vec(&binding)?))
}

// Approval covers only the displayed inputs, four fixed roles and the
// propagation of their results inside this graph. Intermediate model output
// does not exist at preview time. It is checked against the journal on use.
fn agent_scope(db: &Connection, job: &Job, book: Uuid, expires: u64) -> Result<(Value, String)> {
    let Task::Dialogue {
        context,
        digest: expected,
        review: true,
        study_pack,
        structured,
    } = &job.task
    else {
        return Err("expected a review".into());
    };
    if (*structured && !*study_pack)
        || context.global
        || context.parent.is_some()
        || !context.memories.is_empty()
        || !(1..=if *study_pack { 64 } else { 16 }).contains(&context.sources.len())
        || job.model.trim().is_empty()
        || job.prompt.trim().is_empty()
        || job.prompt.chars().count() > 2000
        || context.sources[0].id != job.source
        || context.sources[0].rev != job.revision
    {
        return Err("choose a question and excerpts from one notebook".into());
    }
    for selection in &context.sources {
        guide::excerpt(db, book, selection)?;
    }
    let evidence = checked(db, book, context, expected)?;
    let payload = job.dialogue_payload(evidence);
    let mut protocol = vec![];
    let mut preview = Value::Null;
    for (role, instruction) in orchestrator::protocol(*study_pack) {
        let chat = chat_request(job, instruction, &payload);
        let request = preflight(db, job, book, &chat)?;
        protocol.push((role, fingerprint(job, book, expires, &request)?));
        if role == "planner" {
            preview = json!({"request":job.request,"expires":expires,"provider":job.provider,
                "endpoint":job.effective_endpoint(),"model":job.model,"payload":payload,
                "request_bytes":request.bytes().len(),"max_request_bytes":request.limit(),
                "max_calls":4, "max_tools":4});
        }
        if let Some(format) = chat.response_format {
            preview["response_format"] = json!(format);
            if let Some(n) = study::requested_choices(&job.prompt) {
                preview["requested_choices"] = json!(n);
            }
        }
    }
    if *study_pack {
        preview["study_roles"] = json!(study::model::ROLES);
        if let Some(n) = study::requested_tasks(&job.prompt) {
            preview["requested_tasks"] = json!(n);
        }
    }
    let scope = digest(&serde_json::to_vec(&("gewu.reader.review.v1", protocol))?);
    Ok((preview, scope))
}

pub(super) fn check_agent(db: &Connection, job: &Job, book: Uuid) -> Result<()> {
    let approval = job.approval.as_ref().ok_or("no review approval")?;
    if !approval.current() || approval.digest != agent_scope(db, job, book, approval.expires)?.1 {
        return Err("review approval expired or changed; preview again".into());
    }
    Ok(())
}

impl Engine {
    pub fn preview_agent(&self, job: &mut Job) -> Result<Value> {
        self.review_preview(job, false)
    }

    /// The operator can opt in to a longer window for slow CPU inference.
    /// This always creates a fresh preview. Never renew an active approval.
    pub fn preview_slow_local_study(&self, job: &mut Job) -> Result<Value> {
        self.review_preview(job, true)
    }

    fn review_preview(&self, job: &mut Job, slow_local: bool) -> Result<Value> {
        if job.allow_cloud || job.approval.is_some() {
            return Err("expected an unapproved request".into());
        }
        let local_study =
            job.is_study_pack() && gewu_chat::is_loopback_http(job.effective_endpoint());
        if slow_local && !local_study {
            return Err("extended preview requires a loopback study model".into());
        }
        let book = document(&self.db, job.source, None)?.book;
        let minutes = if slow_local { 15 } else { 5 };
        let expires = now()? + minutes * 60;
        let (mut preview, digest) = agent_scope(&self.db, job, book, expires)?;
        if local_study {
            preview["local_study_minutes"] = json!(minutes);
        }
        job.approval = Some(OutboundApproval { expires, digest });
        Ok(preview)
    }

    /// Preview is local-only: no job row, credential lookup or network connection.
    pub fn preview_outbound(&self, job: &mut Job) -> Result<Value> {
        if job.allow_cloud
            || job.approval.is_some()
            || job.model.trim().is_empty()
            || job.prompt.trim().is_empty()
        {
            return Err("expected an unapproved request".into());
        }
        let d = document(&self.db, job.source, None)?;
        active_book(&self.db, d.book)?;
        if d.archived || d.rev != job.revision {
            return Err("source changed".into());
        }
        let (instruction, payload) = match (&job.task, &d.content) {
            (Task::Guide { source }, _) => (
                guide::model::INSTRUCTION,
                guide::model::payload(&self.db, d.book, job, source)?,
            ),
            (
                Task::Dialogue {
                    context,
                    digest,
                    review: false,
                    study_pack: false,
                    structured: false,
                },
                Content::Note { .. } | Content::File { .. },
            ) if matches!(d.content, Content::Note { .. }) || job.file_question_source(&d) => {
                let evidence = checked(&self.db, d.book, context, digest)?;
                (
                    ANSWER,
                    json!({"instruction":job.prompt,"evidence":evidence}),
                )
            }
            (Task::Practice { topic, .. }, Content::Note { text }) => (
                PRACTICE,
                practice_payload(&self.db, d.book, text, &job.prompt, topic)?,
            ),
            _ => return Err("not a single-turn preview".into()),
        };
        let chat = chat_request(job, instruction, &payload);
        let request = preflight(&self.db, job, d.book, &chat)?;
        let expires = now()? + 300;
        let digest = fingerprint(job, d.book, expires, &request)?;
        job.approval = Some(OutboundApproval { expires, digest });
        Ok(
            json!({"request":job.request,"expires":expires,"provider":job.provider,
            "endpoint":job.effective_endpoint(),"model":job.model,"payload":payload,
            "request_bytes":request.bytes().len(),"max_request_bytes":request.limit()}),
        )
    }
}

// Recheck at the last synchronous boundary before starting each upstream call.
// A later edit cannot retract an HTTP request which is already in flight.
pub(super) async fn dispatch<F, Fut>(
    db: &Connection,
    job: &Job,
    lease: &str,
    book: Uuid,
    instruction: &str,
    payload: &Value,
    send: &F,
) -> Result<String>
where
    F: Fn(Chat) -> Fut,
    Fut: std::future::Future<Output = Result<String>>,
{
    gewu_agent::renew(db, job.request, lease)?;
    if let Task::Guide { source } = &job.task
        && (job.approval.is_none() || &guide::model::payload(db, book, job, source)? != payload)
    {
        return Err("reading source changed; preview again".into());
    }
    if matches!(&job.task, Task::Dialogue { .. } | Task::Practice { .. }) {
        let source = document(db, job.source, None)?;
        if source.archived || source.book != book || source.rev != job.revision {
            return Err("source changed".into());
        }
        active_book(db, book)?;
        match &job.task {
            Task::Dialogue {
                context, digest, ..
            } => {
                checked(db, book, context, digest)?;
            }
            Task::Practice { topic, .. } if job.approval.is_some() => {
                let Content::Note { text } = &source.content else {
                    return Err("select a note".into());
                };
                if &practice_payload(db, book, text, &job.prompt, topic)? != payload {
                    return Err("practice scores changed; preview again".into());
                }
            }
            _ => {}
        }
    }
    let chat = chat_request(job, instruction, payload);
    let request = preflight(db, job, book, &chat)?;
    if job.is_reader_agent() {
        check_agent(db, job, book)?;
        orchestrator::reserved(db, job.request, job.is_study_pack(), instruction, payload)?;
    } else if let Some(approval) = &job.approval
        && (!approval.current()
            || approval.digest != fingerprint(job, book, approval.expires, &request)?)
    {
        return Err("outbound approval expired or changed; preview again".into());
    }
    drop(request);
    send(chat).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    fn fixture() -> Result<(tempfile::TempDir, Engine, Uuid, Uuid)> {
        let temp = tempfile::tempdir()?;
        let mut e = Engine::open(temp.path().join("outbound"))?;
        let book = Uuid::new_v4();
        let source = Uuid::new_v4();
        for (id, content) in [
            (book, Content::Book),
            (source, Content::Note { text: "a=b".into() }),
        ] {
            e.run(Request {
                request: Uuid::new_v4(),
                command: Command::Apply {
                    change: Change::Create {
                        id,
                        book,
                        title: "自测".into(),
                        content,
                    },
                },
            })?;
        }
        Ok((temp, e, book, source))
    }

    fn dialogue(e: &Engine, book: Uuid, source: Uuid, review: bool) -> Result<Job> {
        let context = Context {
            sources: vec![Selection {
                id: source,
                rev: 1,
                part: 0,
                quote: None,
            }],
            ..Context::default()
        };
        let preview = e.query(Query::Context {
            book,
            context: context.clone(),
        })?;
        Ok(Job {
            request: Uuid::new_v4(),
            source,
            revision: 1,
            provider: Vendor::Openai,
            model: "fixture".into(),
            endpoint: None,
            prompt: "test".into(),
            allow_cloud: false,
            approval: None,
            task: Task::Dialogue {
                context,
                digest: preview["digest"].as_str().unwrap().into(),
                review,
                study_pack: false,
                structured: false,
            },
        })
    }

    #[tokio::test]
    async fn guide_is_one_shot_and_validates_the_index_during_commit() -> Result<()> {
        let (temp, mut e, book, note) = fixture()?;
        let file = Uuid::new_v4();
        e.import(
            Uuid::new_v4(),
            file,
            book,
            "notes.txt".into(),
            b"prefix one two",
        )?;
        e.extract(file, None)?;
        let mut job = dialogue(&e, book, note, false)?;
        job.source = file;
        job.task = Task::Guide {
            source: Selection {
                id: file,
                rev: 1,
                part: 0,
                quote: Some("one two".into()),
            },
        };
        job.allow_cloud = true;
        assert!(e.enqueue(&job).is_err());
        job.allow_cloud = false;
        let payload = e.preview_outbound(&mut job)?;
        assert_eq!(payload["payload"]["source"]["text"], "one two");
        job.allow_cloud = true;
        let id = job.request;
        e.enqueue(&job)?;
        let other = gewu_storage::open(temp.path().join("outbound"))?;
        let response = json!({
            "title":"test","summary":"one and two",
            "points":[{"label":"first","detail":"1","quote":"one"},{"label":"second","detail":"2","quote":"two"}],
            "quiz":{"prompt":"first?","choices":["one","two","three"],"answer":0,"explanation":"one"}
        }).to_string();
        let result = e
            .work_with(Some(id), |_| {
                other
                    .execute(
                        "UPDATE extracted SET body='changed' WHERE doc=?",
                        [file.to_string()],
                    )
                    .unwrap();
                std::future::ready(Ok(response.clone()))
            })
            .await;
        assert!(result.is_err());
        assert!(e.query(Query::Get { id, version: None }).is_err());
        assert_eq!(e.query(Query::Drafts { book })?, json!([]));
        assert!(e.reset_job(id).is_err());
        e.extract(file, None)?;
        e.run(Request {
            request: Uuid::new_v4(),
            command: Command::Policy {
                book,
                mode: Policy::Assisted,
            },
        })?;
        job.request = Uuid::new_v4();
        job.approval = None;
        job.allow_cloud = false;
        e.preview_outbound(&mut job)?;
        job.allow_cloud = true;
        e.enqueue(&job)?;
        e.work_with(Some(job.request), |_| {
            std::future::ready(Ok(response.clone()))
        })
        .await?;
        let view = e.query(Query::ReadingGuide {
            book,
            id: job.request,
        })?;
        assert_eq!(view["state"], "ready");
        assert_eq!(view["quiz"]["prompt"], "first?");
        Ok(())
    }

    #[tokio::test]
    async fn exact_request_or_zero_calls() -> Result<()> {
        let (_temp, mut e, book, source) = fixture()?;
        let calls = Cell::new(0);
        let fake = |_: Chat| {
            calls.set(calls.get() + 1);
            std::future::ready(Ok("should not be sent".into()))
        };
        for field in [
            "provider", "model", "prompt", "request", "expired", "digest",
        ] {
            let mut job = dialogue(&e, book, source, false)?;
            let preview = e.preview_outbound(&mut job)?;
            assert!(e.enqueue(&job).is_err());
            assert_eq!(
                preview["endpoint"],
                "https://api.openai.com/v1/chat/completions"
            );
            assert_eq!(preview["payload"]["evidence"]["sources"][0]["text"], "a=b");
            job.allow_cloud = true;
            match field {
                "provider" => job.provider = Vendor::Deepseek,
                "model" => job.model.push('2'),
                "prompt" => job.prompt.push('!'),
                "request" => job.request = Uuid::new_v4(),
                "expired" => job.approval.as_mut().unwrap().expires = 0,
                "digest" => job.approval.as_mut().unwrap().digest.clear(),
                _ => unreachable!(),
            }
            e.enqueue(&job)?;
            assert!(
                e.work_with(Some(job.request), fake).await.is_err(),
                "{field}"
            );
            assert!(e.reset_job(job.request).is_err());
            assert_eq!(calls.get(), 0, "{field}");
        }
        let mut job = dialogue(&e, book, source, false)?;
        job.provider = Vendor::Deepseek;
        let preview = e.preview_outbound(&mut job)?;
        assert_eq!(
            preview["endpoint"],
            "https://api.deepseek.com/chat/completions"
        );
        job.allow_cloud = true;
        e.enqueue(&job)?;
        e.work_with(Some(job.request), |chat| {
            let body = chat.body();
            let encoded = chat.checked_request().unwrap();
            assert_eq!(preview["request_bytes"], encoded.bytes().len());
            assert_eq!(preview["max_request_bytes"], encoded.limit());
            assert_eq!(body["model"], preview["model"]);
            assert_eq!(
                serde_json::from_str::<Value>(body["messages"][1]["content"].as_str().unwrap())
                    .unwrap(),
                preview["payload"]
            );
            calls.set(calls.get() + 1);
            std::future::ready(Ok("answer".to_string()))
        })
        .await?;
        assert!(e.enqueue(&job).is_err());
        assert!(e.work_with(Some(job.request), fake).await.is_err());
        assert_eq!(calls.get(), 1);
        Ok(())
    }

    #[tokio::test]
    async fn oversized_payload_never_approves_or_dispatches_even_for_legacy_jobs() -> Result<()> {
        let (_temp, mut e, book, source) = fixture()?;
        for (task, prompt, error) in [
            (None, "x".repeat(17_000), "character limit"),
            (
                Some(Task::Practice {
                    topic: "math".into(),
                    requires: None,
                }),
                "格".repeat(gewu_chat::MAX_REQUEST_BYTES / 3),
                "RequestTooLarge",
            ),
        ] {
            let mut job = dialogue(&e, book, source, false)?;
            if let Some(task) = task {
                job.task = task;
            }
            job.prompt = prompt;
            assert!(
                e.preview_outbound(&mut job)
                    .unwrap_err()
                    .to_string()
                    .contains(error)
            );
            assert!(job.approval.is_none());
            job.allow_cloud = true;
            e.enqueue(&job)?;
            let result = e
                .work_with(Some(job.request), |_| async {
                    panic!("oversize request reached provider")
                })
                .await;
            assert!(result.unwrap_err().to_string().contains(error));
        }
        Ok(())
    }

    #[tokio::test]
    async fn practice_rechecks_current_scores_after_confirmation() -> Result<()> {
        let (_temp, mut e, book, source) = fixture()?;
        let mut job = dialogue(&e, book, source, false)?;
        job.task = Task::Practice {
            topic: "math".into(),
            requires: None,
        };
        let preview = e.preview_outbound(&mut job)?;
        assert_eq!(preview["payload"]["progress"], Value::Null);
        job.allow_cloud = true;
        e.enqueue(&job)?;
        let id = Uuid::new_v4();
        e.run(Request {
            request: id,
            command: Command::CreateActivity {
                activity: adaptive::Activity {
                    source,
                    rev: 1,
                    topic: "math".into(),
                    requires: None,
                    prompt: "1+1".into(),
                    exercise: adaptive::Exercise::Fill {
                        accepted: vec!["2".into()],
                    },
                    explanation: "addition".into(),
                },
            },
        })?;
        e.run(Request {
            request: Uuid::new_v4(),
            command: Command::Submit {
                activity: id,
                reply: json!("2"),
            },
        })?;
        let result = e
            .work_with(Some(job.request), |_| async {
                panic!("stale practice sent")
            })
            .await;
        assert!(result.unwrap_err().to_string().contains("approval"));
        Ok(())
    }

    #[test]
    fn only_the_approved_study_reviewer_can_use_a_schema() -> Result<()> {
        let (_temp, mut e, book, source) = fixture()?;
        let mut job = dialogue(&e, book, source, true)?;
        let context = Context {
            sources: vec![Selection {
                id: source,
                rev: 1,
                part: 0,
                quote: Some("a=b".into()),
            }],
            ..Context::default()
        };
        let evidence = e.query(Query::Context {
            book,
            context: context.clone(),
        })?;
        job.prompt = "据课件提取两项待办，请出一道三选一".into();
        job.task = Task::Dialogue {
            context,
            digest: evidence["digest"].as_str().unwrap().into(),
            review: true,
            study_pack: false,
            structured: true,
        };
        assert!(e.preview_agent(&mut job).is_err());
        if let Task::Dialogue { study_pack, .. } = &mut job.task {
            *study_pack = true;
        }
        let shown = e.preview_agent(&mut job)?;
        assert_eq!(shown["requested_choices"], 3);
        assert_eq!(shown["requested_tasks"], 2);
        let format = &shown["response_format"];
        let props = &format["json_schema"]["schema"]["properties"];
        assert_eq!(props["checklist"]["minItems"], 2);
        assert_eq!(props["checklist"]["maxItems"], 2);
        assert_eq!(
            props["questions"]["items"]["properties"]["answer"]["maximum"],
            2
        );
        assert_eq!(
            props["questions"]["items"]["properties"]["choices"]["minItems"],
            3
        );
        assert_eq!(
            props["points"]["items"]["properties"]["source"]["maximum"],
            1
        );
        assert!(!format.to_string().contains("a=b"));
        for (name, instruction) in orchestrator::protocol(true) {
            let wire = chat_request(&job, instruction, &shown["payload"]).body();
            if name == "reviewer" {
                assert_eq!(&wire["response_format"], format);
            } else {
                assert!(wire.get("response_format").is_none());
            }
        }
        job.allow_cloud = true;
        if let Task::Dialogue { structured, .. } = &mut job.task {
            *structured = false;
        }
        assert!(e.enqueue(&job).is_err());
        if let Task::Dialogue { structured, .. } = &mut job.task {
            *structured = true;
        }
        e.enqueue(&job)?;
        Ok(())
    }

    #[tokio::test]
    async fn reader_review_binds_file_excerpts_and_publishes_only_after_an_explicit_preview()
    -> Result<()> {
        let (temp, mut engine, book, note) = fixture()?;
        let file = Uuid::new_v4();
        engine.import(
            Uuid::new_v4(),
            file,
            book,
            "lecture.txt".into(),
            b"private prefix: b=c",
        )?;
        engine.extract(file, None)?;
        let context = Context {
            sources: vec![
                Selection {
                    id: file,
                    rev: 1,
                    part: 0,
                    quote: Some("b=c".into()),
                },
                Selection {
                    id: note,
                    rev: 1,
                    part: 0,
                    quote: Some("a=b".into()),
                },
            ],
            ..Context::default()
        };
        let evidence = engine.query(Query::Context {
            book,
            context: context.clone(),
        })?;
        let mut job = dialogue(&engine, book, note, true)?;
        job.source = file;
        job.task = Task::Dialogue {
            context,
            digest: evidence["digest"].as_str().unwrap().into(),
            review: true,
            study_pack: false,
            structured: false,
        };
        assert!(engine.preview_outbound(&mut job).is_err());
        let plan = engine.preview_agent(&mut job)?;
        assert_eq!(plan["payload"]["evidence"]["sources"][0]["text"], "b=c");
        assert!(
            engine
                .reader_agents(book, None)?
                .as_array()
                .unwrap()
                .is_empty()
        );
        job.allow_cloud = true;
        let chat = job.request;
        let expires = job.approval.as_ref().unwrap().expires;
        job.approval.as_mut().unwrap().expires = 0;
        assert!(engine.enqueue(&job).is_err());
        job.approval.as_mut().unwrap().expires = expires;
        job.prompt.push('!');
        assert!(engine.enqueue(&job).is_err());
        job.prompt.pop();
        job.endpoint = Some("https://example.invalid/v1/chat/completions".into());
        assert!(engine.enqueue(&job).is_err());
        job.endpoint = None;
        job.model.push('X');
        assert!(engine.enqueue(&job).is_err());
        job.model.pop();
        engine.enqueue(&job)?;
        let calls = Cell::new(0);
        engine
            .work_with(Some(chat), |chat| {
                let role = &chat.messages[0].content;
                let payload = &chat.messages[1].content;
                assert!(!payload.contains("private prefix"));
                calls.set(calls.get() + 1);
                std::future::ready(Ok(if role.starts_with("Planner") {
                    r#"{"steps":["compare"],"tools":[]}"#.into()
                } else if role.starts_with("Reviewer") {
                    "a=c".into()
                } else {
                    "compare a=b and b=c".into()
                }))
            })
            .await?;
        assert_eq!(calls.get(), 4);
        drop(engine);
        let mut engine = Engine::open(temp.path().join("outbound"))?;
        assert_eq!(engine.reader_agents(book, Some(chat))?["state"], "done");
        let title = "两个等式".to_owned();
        let preview = engine.query(Query::ResearchNotePreview {
            book,
            chat,
            title: title.clone(),
        })?;
        let id: Uuid = serde_json::from_value(preview["note"]["id"].clone())?;
        assert!(engine.find_note(id)?.is_none());
        let approval_digest = preview["digest"].as_str().unwrap().to_owned();
        engine.run(Request {
            request: Uuid::new_v4(),
            command: Command::PublishResearchNote {
                book,
                chat,
                title,
                approval_digest,
            },
        })?;
        assert!(std::str::from_utf8(&engine.export(id)?)?.starts_with("a=c"));
        let sources = engine
            .published_research_sources(book, id, 1, true)?
            .to_string();
        assert!(
            sources.contains("a=b")
                && sources.contains("b=c")
                && !sources.contains("private prefix")
        );
        Ok(())
    }

    #[tokio::test]
    async fn review_dag_hands_off_to_explicit_research_publication_after_restart() -> Result<()> {
        let (temp, mut e, book, source) = fixture()?;
        let mut job = dialogue(&e, book, source, true)?;
        job.allow_cloud = true; // Injected sender only, not a provider connection.
        let chat = job.request;
        e.enqueue(&job)?;
        let calls = Cell::new(0);
        let answer = "依据原文，a=b。";
        e.work_with(Some(chat), |chat| {
            calls.set(calls.get() + 1);
            let role = &chat.messages[0].content;
            std::future::ready(Ok(if role.starts_with("Planner") {
                r#"{"steps":["verify"],"tools":[]}"#.into()
            } else if role.starts_with("Reviewer") {
                answer.into()
            } else {
                "a=b".into()
            }))
        })
        .await?;
        assert_eq!(calls.get(), 4);
        drop(e);

        let mut e = Engine::open(temp.path().join("outbound"))?;
        let title: String = "研究笔记".into();
        let preview = e.query(Query::ResearchNotePreview {
            book,
            chat,
            title: title.clone(),
        })?;
        assert_eq!(preview["note"]["sources"][0]["text"], "a=b");
        let id: Uuid = serde_json::from_value(preview["note"]["id"].clone())?;
        assert!(e.find_note(id)?.is_none());
        let receipt = e.run(Request {
            request: Uuid::new_v4(),
            command: Command::PublishResearchNote {
                book,
                chat,
                title,
                approval_digest: preview["digest"].as_str().unwrap().into(),
            },
        })?;
        assert_eq!(receipt["id"], json!(id));
        let text = e.export(id)?;
        assert!(std::str::from_utf8(&text)?.starts_with(answer));
        assert_eq!(
            text,
            preview["note"]["markdown"].as_str().unwrap().as_bytes()
        );
        Ok(())
    }

    #[tokio::test]
    async fn research_candidates_reach_older_unpublished_drafts_after_an_empty_page() -> Result<()>
    {
        let (_temp, mut e, book, source) = fixture()?;
        let other = Uuid::new_v4();
        e.run(Request {
            request: Uuid::new_v4(),
            command: Command::Apply {
                change: Change::Create {
                    id: other,
                    book: other,
                    title: "其他".into(),
                    content: Content::Book,
                },
            },
        })?;
        let title = String::from("研究笔记");
        for n in 0..36 {
            let mut job = dialogue(&e, book, source, true)?;
            let chat = Uuid::from_u128(100 + n);
            job.request = chat;
            job.allow_cloud = true;
            e.enqueue(&job)?;
            e.work_with(Some(chat), |chat| {
                std::future::ready(Ok(if chat.messages[0].content.starts_with("Planner") {
                    r#"{"steps":["verify"],"tools":[]}"#.into()
                } else {
                    "a=b".into()
                }))
            })
            .await?;
            // All ties: a time-only cursor would drop the remaining four.
            e.db.execute("UPDATE jobs SET created=100 WHERE id=?", [chat.to_string()])?;
            if n < 34 {
                let draft = e.query(Query::ResearchNotePreview {
                    book,
                    chat,
                    title: title.clone(),
                })?;
                e.run(Request {
                    request: Uuid::new_v4(),
                    command: Command::PublishResearchNote {
                        book,
                        chat,
                        title: title.clone(),
                        approval_digest: draft["digest"].as_str().unwrap().into(),
                    },
                })?;
            }
        }
        let first = e.research_review_candidates(book, None)?;
        assert_eq!(first["items"], json!([]));
        assert_eq!(first["next"]["chat"], json!(Uuid::from_u128(131)));
        let cursor = serde_json::from_value(first["next"].clone())?;
        assert!(e.research_review_candidates(other, Some(cursor)).is_err());
        // Moving past an archived anchor row requires no lookup on that row.
        e.run(Request {
            request: Uuid::new_v4(),
            command: Command::Apply {
                change: Change::Archive {
                    id: Uuid::from_u128(131),
                    rev: 1,
                    archived: true,
                },
            },
        })?;
        let next = e.research_review_candidates(book, Some(cursor))?;
        assert_eq!(
            next,
            json!({"items":[
            {"chat":Uuid::from_u128(134),"prompt":"test"},
            {"chat":Uuid::from_u128(135),"prompt":"test"}
        ],"next":null})
        );
        Ok(())
    }

    #[tokio::test]
    async fn edited_source_blocks_remaining_review_calls() -> Result<()> {
        let (temp, mut e, book, source) = fixture()?;
        let mut job = dialogue(&e, book, source, true)?;
        assert!(e.preview_outbound(&mut job).is_err());
        job.allow_cloud = true; // CLI explicitly opts into the existing multi-step review.
        e.enqueue(&job)?;
        let calls = Cell::new(0);
        let (temp, calls) = (&temp, &calls);
        let result = e
            .work_with(Some(job.request), |chat| async move {
                calls.set(calls.get() + 1);
                assert!(chat.messages[0].content.starts_with("Planner"));
                Engine::open(temp.path().join("outbound"))?.run(Request {
                    request: Uuid::new_v4(),
                    command: Command::Apply {
                        change: Change::Edit {
                            id: source,
                            rev: 1,
                            text: "a!=b".into(),
                        },
                    },
                })?;
                Ok(r#"{"steps":["verify"],"tools":[]}"#.into())
            })
            .await;
        assert!(result.is_err());
        assert_eq!(calls.get(), 1);
        Ok(())
    }
}
