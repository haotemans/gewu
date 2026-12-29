use super::*;
pub(crate) fn bytes(db: &Connection, d: &Document) -> Result<Vec<u8>> {
    let Content::File { digest: hash } = &d.content else {
        return Err("file required".into());
    };
    let bytes: Vec<u8> = db.query_row("SELECT bytes FROM blobs WHERE digest=?", [hash], |r| {
        r.get(0)
    })?;
    if digest(&bytes) != *hash {
        return Err("damaged original".into());
    }
    Ok(bytes)
}
#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
pub enum Query {
    ReadingNotePreview {
        request: Uuid,
        plan: ReadingNote,
    },
    ReadingNotePack {
        book: Uuid,
        note: Uuid,
        request: Uuid,
    },
    ReadingNoteSource {
        index: Option<usize>,
        book: Uuid,
        note: Uuid,
        request: Uuid,
    },
    ReadingNoteLinks {
        book: Uuid,
        note: Uuid,
        rev: i64,
    },
    StudySources {
        book: Uuid,
        documents: Vec<StudyDocument>,
        #[serde(default)]
        focus: String,
        limit: Option<usize>,
    },
    StudyPack {
        book: Uuid,
        id: Uuid,
    },
    ReadingGuide {
        book: Uuid,
        id: Uuid,
    },
    ResearchNotePreview {
        book: Uuid,
        chat: Uuid,
        title: String,
    },
    Drafts {
        book: Uuid,
    },
    Mastery {
        book: Option<Uuid>,
    },
    Graph {
        book: Uuid,
    },
    PassageHits {
        book: Uuid,
        text: String,
        after: Option<(Uuid, usize)>,
    },
    CheckPassage {
        book: Uuid,
        source: Selection,
        start: usize,
        part_sha256: String,
    },
    LiteratureDuplicates {
        book: Uuid,
        after: Option<(Uuid, usize)>,
    },
    Literature {
        book: Option<Uuid>,
        #[serde(default)]
        text: String,
        #[serde(default)]
        offset: usize,
    },
    Activity {
        id: Uuid,
        #[serde(default)]
        reveal: bool,
    },
    LearningAdjustmentPreview {
        book: Uuid,
    },
    LearningGoal {
        book: Uuid,
    },
    LearningPlanHistory {
        book: Uuid,
        before: Option<i64>,
    },
    LearningPath {
        book: Uuid,
        goal: String,
    },
    Schedule {
        book: Option<Uuid>,
    },
    Plot {
        coefficients: Vec<f64>,
        min: f64,
        max: f64,
        steps: usize,
    },
    MathExperiment {
        coefficients: Vec<f64>,
        experiment: adaptive::MathExperiment,
    },
    Context {
        book: Uuid,
        context: Context,
    },
    Memories {
        book: Uuid,
        after: Option<String>,
    },
    Memory {
        book: Uuid,
        name: String,
    },
    Thread {
        id: Uuid,
    },
    Rank {
        book: Option<Uuid>,
        text: String,
        model: String,
        vector: Vec<f64>,
    },
    Settings {
        book: Option<Uuid>,
    },
    Annotations {
        id: Uuid,
    },
    Parts {
        id: Uuid,
        #[serde(default)]
        offset: usize,
    },
    Get {
        id: Uuid,
        version: Option<i64>,
    },
    References {
        id: Uuid,
    },
    History {
        id: Uuid,
        before: Option<i64>,
    },
    Search {
        book: Option<Uuid>,
        #[serde(default)]
        text: String,
        #[serde(default)]
        archived: bool,
        after: Option<Uuid>,
    },
    Plan {
        book: Option<Uuid>,
    },
    Progress {
        book: Option<Uuid>,
    },
    ReviewContinuation {
        book: Uuid,
        after: Option<Uuid>,
    },
    Timeline {
        #[serde(default)]
        after: i64,
    },
    Proposals {
        book: Uuid,
    },
    Links {
        id: Uuid,
    },
    Resolve {
        link: Uuid,
    },
}
impl Engine {
    pub fn find_note(&self, id: Uuid) -> Result<Option<Document>> {
        match document(&self.db, id, None) {
            Ok(d) if matches!(d.content, Content::Note { .. }) => Ok(Some(d)),
            Ok(_) => Err("expected note".into()),
            Err(e)
                if matches!(
                    e.downcast_ref::<rusqlite::Error>(),
                    Some(rusqlite::Error::QueryReturnedNoRows)
                ) =>
            {
                Ok(None)
            }
            Err(e) => Err(e),
        }
    }
    pub fn reindex(&mut self) -> Result<()> {
        gewu_storage::reindex(&mut self.db)
    }
    pub fn export(&self, id: Uuid) -> Result<Vec<u8>> {
        let d = document(&self.db, id, None)?;
        if let Content::Note { text } = d.content {
            return Ok(text.into_bytes());
        }
        bytes(&self.db, &d)
    }
    pub fn query(&self, q: Query) -> Result<Value> {
        use Query::*;
        let db = &self.db;
        Ok(match q {
            ResearchNotePreview { book, chat, title } => {
                let tx = db.unchecked_transaction()?;
                let preview = research_note::preview(&tx, book, chat, title)?.json()?;
                tx.commit()?;
                preview
            }
            ReadingNotePreview { request, plan } => reading_note::preview(db, request, plan)?,
            ReadingNotePack {
                book,
                note,
                request,
            } => reading_note::pack(db, book, note, request)?,
            ReadingNoteSource {
                book,
                note,
                request,
                index,
            } => reading_note::resolve(db, book, note, request, index)?,
            ReadingNoteLinks { book, note, rev } => reading_note::links(db, book, note, rev)?,
            StudySources {
                book,
                documents,
                focus,
                limit,
            } => study::sources(db, book, documents, focus, limit.unwrap_or(64))?,
            StudyPack { book, id } => study::read(db, book, id)?,
            ReadingGuide { book, id } => guide::read(db, book, id)?,
            Drafts { book } => adaptive::drafts(db, book)?,
            Mastery { book } => adaptive::mastery(db, book)?,
            Graph { book } => {
                active_book(db, book)?;
                gewu_storage::views::graph(db, book)?
            }
            PassageHits { book, text, after } => {
                active_book(db, book)?;
                gewu_storage::views::passage_hits(db, book, &text, after)?
            }
            CheckPassage {
                book,
                source,
                start,
                part_sha256,
            } => {
                active_book(db, book)?;
                gewu_storage::views::check_passage(
                    db,
                    book,
                    (source.id, source.rev, source.part),
                    start,
                    source.quote.as_deref().ok_or("missing quote")?,
                    &part_sha256,
                )?
            }
            LiteratureDuplicates { book, after } => {
                active_book(db, book)?;
                gewu_storage::views::literature_duplicates(db, book, after)?
            }
            Literature { book, text, offset } => {
                gewu_storage::views::literature(db, book, text, offset)?
            }
            Activity { id, reveal } => {
                guide::check_activity(db, id)?;
                adaptive::preview(db, id, reveal)?
            }
            LearningAdjustmentPreview { book } => {
                let tx = db.unchecked_transaction()?;
                let result = learning_adjustment::preview(&tx, book)?;
                tx.commit()?;
                result
            }
            LearningGoal { book } => {
                let tx = db.unchecked_transaction()?;
                let goal = library::learning_goal(&tx, book)?;
                tx.commit()?;
                json!({"book":book, "revision":goal.revision, "goal":goal.goal})
            }
            LearningPlanHistory { book, before } => {
                let tx = db.unchecked_transaction()?;
                let history = library::plan_history(&tx, book, before)?;
                tx.commit()?;
                history
            }
            LearningPath { book, goal } => {
                let tx = db.unchecked_transaction()?;
                active_book(&tx, book)?;
                let path = learning_adjustment::current_path(&tx, book, &goal)?;
                tx.commit()?;
                path
            }
            Schedule { book } => {
                adaptive::schedule(db, book, library::settings(db, book)?.daily_reviews)?
            }
            Plot {
                coefficients,
                min,
                max,
                steps,
            } => adaptive::plot(coefficients, min, max, steps)?,
            MathExperiment {
                coefficients,
                experiment,
            } => experiment.run(&coefficients)?,
            Context { book, context } => {
                let tx = db.unchecked_transaction()?;
                active_book(&tx, book)?;
                let evidence = gewu_context::assemble(
                    &tx,
                    book,
                    &context,
                    library::settings(&tx, Some(book))?.context_chars,
                )?;
                tx.commit()?;
                json!({"digest":digest(&serde_json::to_vec(&evidence)?),"evidence":evidence})
            }
            Memories { book, after } => memory::list(db, book, after)?,
            Memory { book, name } => memory::inspect(db, book, &name)?,
            Thread { id } => gewu_context::thread(db, id)?,
            Rank {
                book,
                text,
                model,
                vector,
            } => gewu_context::rank(db, book, text, model, vector)?,
            Settings { book } => json!(library::settings(db, book)?),
            Annotations { id } => library::annotations(db, id)?,
            Parts { id, offset } => library::parts(db, id, offset)?,
            References { id } => gewu_storage::references_for(db, id)?,
            History { id, before } => gewu_storage::history(db, id, before)?,
            Get { id, version } => {
                let d = document(db, id, version)?;
                let mut item = json!(d);
                if matches!(d.content, Content::Chat { .. }) && study::exists(db, d.book, id)? {
                    item["study_pack"] = json!(true);
                }
                if matches!(d.content, Content::Chat { .. }) && guide::is_guide(db, id)? {
                    item["reading_guide"] = json!(true);
                }
                item
            }
            Search {
                book,
                text,
                archived,
                after,
            } => gewu_storage::views::search(db, book, text, archived, after)?,
            Plan { book } => gewu_studio::plan(db, book)?,
            Progress { book } => gewu_studio::progress(db, book)?,
            ReviewContinuation { book, after } => {
                gewu_studio::review_continuation(db, book, after)?
            }
            Timeline { after } => gewu_storage::views::timeline(db, after)?,
            Proposals { book } => gewu_storage::views::proposals(db, book)?,
            Links { id } => gewu_storage::views::links(db, id)?,
            Resolve { link } => {
                let (src, citation) = db.query_row(
                    "SELECT l.source,l.citation FROM links l JOIN heads h ON h.id=l.note
                    JOIN heads s ON s.id=l.source AND h.book=s.book JOIN heads b ON b.id=h.book
                    WHERE l.id=? AND NOT h.archived AND NOT s.archived AND NOT b.archived AND instr(h.body,'<!-- gewu:'||l.id||' -->')",
                    [link.to_string()],
                    |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
                )?;
                let c: PdfCitation = serde_json::from_str(&citation)?;
                let data = bytes(db, &document(db, src.parse()?, None)?)?;
                json!(c.resolve(&data)?)
            }
        })
    }
}

impl Engine {
    /// High-water mark in this workspace's durable command journal.
    pub fn event_cursor(&self) -> Result<i64> {
        Ok(self
            .db
            .query_row("SELECT coalesce(max(seq),0) FROM events", [], |r| r.get(0))?)
    }

    /// The first SELECT pins the WAL snapshot. Anything committed later will
    /// have a greater cursor, including changes made during the initial load.
    pub fn workspace_snapshot(
        &self,
        book: Option<Uuid>,
        archived: bool,
        opened: Option<Uuid>,
    ) -> Result<Value> {
        let tx = self.db.unchecked_transaction()?;
        let cursor = self.event_cursor()?.to_string();
        let books = gewu_storage::views::headers(&tx, None, false)?;
        let active = book.filter(|id| {
            books
                .as_array()
                .is_some_and(|items| items.iter().any(|b| b["id"] == id.to_string()))
        });
        let items = if active.is_none() && !archived {
            Value::Null
        } else {
            gewu_storage::views::headers(&tx, active, archived)?
        };
        let drafts = if let Some(id) = active {
            self.query(Query::Drafts { book: id })?
        } else {
            json!([])
        };
        let settings = library::settings(&tx, active)?;
        let plan = adaptive::schedule(&tx, active, settings.daily_reviews)?;
        let progress = self.query(Query::Progress { book: active })?;
        let links = opened
            .map(|id| self.query(Query::Links { id }))
            .transpose()?;
        let document = opened
            .map(|id| self.query(Query::Get { id, version: None }))
            .transpose()?;
        tx.commit()?;
        Ok(
            json!({"cursor":cursor,"books":books,"items":items,"drafts":drafts,
                   "plan":plan,"progress":progress,"document":document,"links":links,"autosaveMs":settings.autosave_ms}),
        )
    }
}
