//! Optional, device-local reading layout. Never writes to the workspace journal.
use super::*;
use rusqlite::{OpenFlags, TransactionBehavior};
use std::{fs, path::PathBuf, time::Duration};

const APP_ID: i64 = 0x4745_574c; // GEWL, separate from the workspace database
const MAX_GENERATION: i64 = (1_i64 << 53) - 1;

#[derive(Debug, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
pub enum LayoutRequest {
    Get {
        window: String,
        book: Option<Uuid>,
    },
    Save {
        window: String,
        book: Uuid,
        expected: i64,
        layout: Option<ReadingLayout>,
    },
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ReadingLayout {
    note: Option<Uuid>,
    pdf: Option<PdfView>,
    split: f64,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct PdfView {
    id: Uuid,
    rev: i64,
    page: u32,
    whole_page: bool,
}

#[derive(Debug, Serialize)]
pub struct LayoutSnapshot {
    book: Option<Uuid>,
    generation: i64,
    layout: Option<ReadingLayout>,
}

/// Partition profiles by canonical path to prevent two local copies of the
/// same library from sharing navigation state. The path itself is not stored.
pub fn profile_path(workspace: &Path) -> Result<PathBuf> {
    fn env_path(key: &str) -> Option<PathBuf> {
        std::env::var_os(key)
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
    }
    let base = if cfg!(windows) {
        env_path("LOCALAPPDATA")
    } else if cfg!(target_os = "macos") {
        env_path("HOME").map(|p| p.join("Library/Application Support"))
    } else {
        env_path("XDG_STATE_HOME").or_else(|| env_path("HOME").map(|p| p.join(".local/state")))
    }
    .ok_or("no local profile directory")?;
    let path = workspace.canonicalize()?;
    let key = format!("{:x}", Sha256::digest(path.as_os_str().as_encoded_bytes()));
    Ok(base
        .join("GEWU")
        .join("profiles")
        .join(format!("{key}.layout.sqlite")))
}

fn open_profile(path: &Path, write: bool) -> Result<Option<Connection>> {
    let mut db = match Connection::open_with_flags(
        path,
        if write {
            OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_CREATE
        } else {
            OpenFlags::SQLITE_OPEN_READ_ONLY
        },
    ) {
        Ok(db) => db,
        Err(_) if !write && !path.try_exists()? => return Ok(None),
        Err(err) => return Err(err.into()),
    };
    db.busy_timeout(Duration::from_secs(3))?;
    let check = |conn: &Connection, initialize: bool| -> Result<()> {
        let app: i64 = conn.pragma_query_value(None, "application_id", |r| r.get(0))?;
        let ver: i64 = conn.pragma_query_value(None, "user_version", |r| r.get(0))?;
        if app == APP_ID && ver == 1 {
            return Ok(());
        }
        if initialize
            && app == 0
            && ver == 0
            && conn.query_row("SELECT count(*) FROM sqlite_schema", [], |r| {
                r.get::<_, i64>(0)
            })? == 0
        {
            conn.execute_batch("CREATE TABLE reading_layout(
                book TEXT NOT NULL, window TEXT NOT NULL, generation INTEGER NOT NULL, layout TEXT NOT NULL,
                PRIMARY KEY(book,window)) WITHOUT ROWID;
                CREATE TABLE reading_last(window TEXT PRIMARY KEY, book TEXT NOT NULL) WITHOUT ROWID;")?;
            conn.pragma_update(None, "application_id", APP_ID)?;
            conn.pragma_update(None, "user_version", 1)?;
            return Ok(());
        }
        Err("unsupported local layout profile".into())
    };
    if write {
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        check(&tx, true)?;
        tx.commit()?;
    } else {
        check(&db, false)?;
    }
    Ok(Some(db))
}

fn saved(db: &Connection, book: Uuid, window: &str) -> Result<(i64, Option<ReadingLayout>)> {
    let row: Option<(i64, String)> = db
        .query_row(
            "SELECT generation,layout FROM reading_layout WHERE book=? AND window=?",
            params![book.to_string(), window],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    match row {
        None => Ok((0, None)),
        Some((generation, body)) => Ok((generation, serde_json::from_str(&body)?)),
    }
}

fn active(db: &Connection, id: Uuid) -> Result<Option<Document>> {
    match gewu_storage::document(db, id, None) {
        Ok(d) => Ok((!d.archived).then_some(d)),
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

fn is_book(db: &Connection, id: Uuid) -> Result<bool> {
    Ok(active(db, id)?.is_some_and(|d| d.book == id && matches!(d.content, Content::Book)))
}

fn usable(db: &Connection, book: Uuid, layout: &ReadingLayout) -> Result<(bool, bool)> {
    if !(0.4..=0.85).contains(&layout.split) {
        return Err("invalid split ratio".into());
    }
    let note = match layout.note {
        Some(id) => active(db, id)?
            .is_some_and(|d| d.book == book && matches!(d.content, Content::Note { .. })),
        None => false,
    };
    let pdf = match &layout.pdf {
        Some(p) if p.rev > 0 && p.page <= 1_000_000 => active(db, p.id)?.is_some_and(|d| {
            d.book == book && d.rev == p.rev && matches!(d.content, Content::File { .. })
        }),
        _ => false,
    };
    Ok((note, pdf))
}

impl Engine {
    pub fn reading_layout(&self, path: &Path, action: LayoutRequest) -> Result<LayoutSnapshot> {
        let window = match &action {
            LayoutRequest::Get { window, .. } | LayoutRequest::Save { window, .. } => window,
        };
        if window.is_empty()
            || window.len() > 64
            || !window
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        {
            return Err("invalid local window ID".into());
        }
        let domain = self.db.unchecked_transaction()?;
        let result = match &action {
            LayoutRequest::Get { book, .. } => {
                let db = open_profile(path, false)?;
                let read = db
                    .as_ref()
                    .map(Connection::unchecked_transaction)
                    .transpose()?;
                let selected = match (*book, &read) {
                    (Some(id), _) => Some(id),
                    (None, Some(db)) => {
                        let value: Option<String> = db
                            .query_row(
                                "SELECT book FROM reading_last WHERE window=?",
                                [window],
                                |r| r.get(0),
                            )
                            .optional()?;
                        value.map(|s| Uuid::parse_str(&s)).transpose()?
                    }
                    _ => None,
                };
                let valid = selected
                    .map(|id| is_book(&domain, id))
                    .transpose()?
                    .unwrap_or(false);
                let (mut generation, mut layout) = (0, None);
                if let (Some(book), Some(db), true) = (selected, &read, valid) {
                    (generation, layout) = saved(db, book, window)?;
                    if let Some(l) = layout.as_mut() {
                        let (note, pdf) = usable(&domain, book, l)?;
                        if !note {
                            l.note = None;
                        }
                        if !pdf {
                            l.pdf = None;
                        }
                        if !note && !pdf {
                            layout = None;
                        }
                    }
                }
                LayoutSnapshot {
                    book: selected.filter(|_| valid),
                    generation,
                    layout,
                }
            }
            LayoutRequest::Save {
                book,
                expected,
                layout,
                ..
            } => {
                if !(0..MAX_GENERATION).contains(expected) || !is_book(&domain, *book)? {
                    return Err("invalid layout scope or generation".into());
                }
                if let Some(l) = layout {
                    let (note, pdf) = usable(&domain, *book, l)?;
                    if (!note && !pdf) || (l.note.is_some() && !note) || (l.pdf.is_some() && !pdf) {
                        return Err("layout contains unavailable or foreign documents".into());
                    }
                }
                fs::create_dir_all(path.parent().ok_or("missing profile directory")?)?;
                let mut db = open_profile(path, true)?.ok_or("local profile unavailable")?;
                let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
                let (prev, _) = saved(&tx, *book, window)?;
                if prev != *expected {
                    return Err("layout generation conflict".into());
                }
                let generation = prev + 1;
                tx.execute("INSERT INTO reading_layout VALUES(?,?,?,?)
                    ON CONFLICT(book,window) DO UPDATE SET generation=excluded.generation,layout=excluded.layout",
                    params![book.to_string(),window,generation,serde_json::to_string(layout)?])?;
                tx.execute("INSERT INTO reading_last VALUES(?,?) ON CONFLICT(window) DO UPDATE SET book=excluded.book",
                    params![window,book.to_string()])?;
                tx.commit()?;
                LayoutSnapshot {
                    book: Some(*book),
                    generation,
                    layout: layout.clone(),
                }
            }
        };
        Ok(result)
    }
}
