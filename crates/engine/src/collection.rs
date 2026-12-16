//! Append-only exchange of explicitly selected attachment or chat collections.
//! A digest mismatch for a shared ID becomes a second local record, never a replacement.
use super::*;
use base64::{Engine as _, engine::general_purpose::STANDARD};
#[cfg(feature = "sync")]
use std::collections::BTreeMap;
const CHUNK: usize = 512 * 1024;
const MAX: usize = 256 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    Files,
    Chats,
}
impl Kind {
    fn tag(self) -> &'static str {
        match self {
            Self::Files => "file",
            Self::Chats => "chat",
        }
    }
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Entry {
    origin: Uuid,
    local: Uuid,
    title: String,
    hash: String,
    size: usize,
}
impl Entry {
    #[cfg(feature = "sync")]
    fn key(&self) -> (Uuid, String) {
        (self.origin, self.hash.clone())
    }
    fn check(&self) -> Result<()> {
        if self.size > MAX
            || self.hash.len() != 64
            || !self.hash.bytes().all(|b| b.is_ascii_hexdigit())
            || self.title.len() > 512
            || self.title.trim().is_empty()
        {
            return Err("invalid collection entry".into());
        }
        Ok(())
    }
}
#[derive(Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
pub enum Transfer {
    List {
        book: Uuid,
        kind: Kind,
        after: Option<Uuid>,
    },
    Read {
        book: Uuid,
        kind: Kind,
        entry: Entry,
        offset: usize,
    },
    Write {
        book: Uuid,
        kind: Kind,
        entry: Entry,
        offset: usize,
        data: String,
    },
}
fn page(db: &Connection, book: Uuid, kind: Kind, after: Option<Uuid>) -> Result<Vec<Entry>> {
    active_book(db, book)?;
    let mut s = db.prepare(
        "SELECT v.data,coalesce(r.origin,h.id),length(b.bytes)
 FROM heads h JOIN versions v ON h.id=v.id AND v.rev=h.rev
 LEFT JOIN replica_ids r ON r.local=h.id
 LEFT JOIN blobs b ON b.digest=json_extract(v.data,'$.content.digest')
 WHERE h.book=? AND h.archived=0 AND h.id>? AND json_extract(v.data,'$.content.kind')=?
 ORDER BY h.id LIMIT 100",
    )?;
    let mut rows = s.query(params![
        book.to_string(),
        after.map(|v| v.to_string()).unwrap_or_default(),
        kind.tag()
    ])?;
    let mut entries = Vec::new();
    while let Some(row) = rows.next()? {
        let d: Document = serde_json::from_str(&row.get::<_, String>(0)?)?;
        let (hash, size) = match d.content {
            Content::File { digest } => (digest, row.get::<_, usize>(2)?),
            Content::Chat { .. } => {
                let raw = serde_json::to_vec(&d.content)?;
                (digest(&raw), raw.len())
            }
            _ => return Err("unexpected collection type".into()),
        };
        entries.push(Entry {
            origin: row.get::<_, String>(1)?.parse()?,
            local: d.id,
            title: d.title,
            hash,
            size,
        });
    }
    Ok(entries)
}
fn part(db: &Connection, book: Uuid, kind: Kind, entry: &Entry, offset: usize) -> Result<Vec<u8>> {
    entry.check()?;
    active_book(db, book)?;
    let d = document(db, entry.local, None)?;
    if d.book != book || d.archived || offset > entry.size {
        return Err("source changed".into());
    }
    let raw = match (&d.content, kind) {
        (Content::File { digest: hash }, Kind::Files) if hash == &entry.hash => db.query_row(
            "SELECT coalesce(substr(bytes,?,?),x'') FROM blobs WHERE digest=? AND length(bytes)=?",
            params![offset + 1, CHUNK, hash, entry.size],
            |r| r.get::<_, Vec<u8>>(0),
        )?,
        (Content::Chat { .. }, Kind::Chats) => {
            let data = serde_json::to_vec(&d.content)?;
            if data.len() != entry.size || digest(&data) != entry.hash {
                return Err("invalid chat".into());
            }
            data[offset..data.len().min(offset + CHUNK)].to_vec()
        }
        _ => return Err("collection changed".into()),
    };
    Ok(raw)
}
fn receive(
    db: &mut Connection,
    book: Uuid,
    kind: Kind,
    entry: &Entry,
    offset: usize,
    data: &[u8],
) -> Result<Value> {
    entry.check()?;
    if offset > entry.size
        || !offset.is_multiple_of(CHUNK)
        || data.len() != (entry.size - offset).min(CHUNK)
        || offset > 0 && data.is_empty()
    {
        return Err("invalid range".into());
    }
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    active_book(&tx, book)?;
    // Connection-private staging never enters a workspace snapshot. Bound all pending data.
    // Expire whole transfers, never just the oldest chunks of an active upload.
    tx.execute_batch("CREATE TEMP TABLE IF NOT EXISTS parts(handle TEXT,pos INTEGER,data BLOB,at INTEGER,PRIMARY KEY(handle,pos));
 DELETE FROM parts WHERE handle IN (SELECT handle FROM parts GROUP BY handle HAVING max(at)<unixepoch()-900);")?;
    let handle = format!("{book}:{}:{}:{}", kind.tag(), entry.origin, entry.hash);
    // Preserve the old deterministic fork UUID, but scope staging by size as well.
    let stage = format!("{handle}:{}", entry.size);
    let replay = tx
        .query_row(
            "SELECT data=? FROM parts WHERE handle=? AND pos=?",
            params![data, stage, offset],
            |row| row.get::<_, bool>(0),
        )
        .optional()?;
    if replay == Some(true) {
        // v1 clients always replay from zero after a disconnect. Advertise a
        // verified skip only on that first chunk. Old clients can ignore it.
        let mut response = json!({"next":offset + data.len()});
        if offset == 0 {
            let mut stmt = tx.prepare("SELECT data FROM parts WHERE handle=? ORDER BY pos")?;
            let mut rows = stmt.query([&stage])?;
            let mut hash = Sha256::new();
            let mut end = 0;
            while let Some(row) = rows.next()? {
                let bytes = row.get::<_, Vec<u8>>(0)?;
                end += bytes.len();
                hash.update(bytes);
            }
            if end > CHUNK {
                response["resume"] = json!({"offset":end,"sha256":format!("{:x}",hash.finalize())});
            }
        }
        tx.execute(
            "UPDATE parts SET at=unixepoch() WHERE handle=? AND pos=?",
            params![stage, offset],
        )?;
        tx.commit()?;
        return Ok(response);
    }
    if replay == Some(false) {
        // A bad staged prefix can be repaired by replaying from zero.
        tx.execute(
            "DELETE FROM parts WHERE handle=? AND pos>=?",
            params![stage, offset],
        )?;
    }
    let used = tx.query_row("SELECT coalesce(sum(length(data)),0) FROM parts", [], |r| {
        r.get::<_, usize>(0)
    })?;
    if used + data.len() > MAX {
        return Err("staging limit reached".into());
    }
    let next = tx.query_row(
        "SELECT coalesce(max(pos+length(data)),0) FROM parts WHERE handle=?",
        [&stage],
        |r| r.get::<_, usize>(0),
    )?;
    if next != offset {
        return Err("non-contiguous upload".into());
    }
    tx.execute(
        "INSERT INTO parts VALUES(?,?,?,unixepoch())",
        params![stage, offset, data],
    )?;
    if offset + data.len() < entry.size {
        tx.commit()?;
        return Ok(json!({"next":offset+data.len()}));
    }
    let mut bytes = Vec::with_capacity(entry.size);
    {
        let mut stmt = tx.prepare("SELECT data FROM parts WHERE handle=? ORDER BY pos")?;
        let mut rows = stmt.query([&stage])?;
        while let Some(row) = rows.next()? {
            bytes.extend(row.get::<_, Vec<u8>>(0)?)
        }
    }
    if digest(&bytes) != entry.hash {
        return Err("corrupt transfer".into());
    }
    tx.execute("DELETE FROM parts WHERE handle=?", [&stage])?;
    let content = match kind {
        Kind::Files => Content::File {
            digest: entry.hash.clone(),
        },
        Kind::Chats => {
            let c: Content = serde_json::from_slice(&bytes)?;
            if !matches!(c, Content::Chat { .. }) || serde_json::to_vec(&c)? != bytes {
                return Err("invalid chat record".into());
            }
            c
        }
    };
    let mut id = entry.origin;
    let mut title = entry.title.clone();
    let mut fork = false;
    loop {
        let exists: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM heads WHERE id=?)",
            [id.to_string()],
            |r| r.get(0),
        )?;
        if !exists {
            break;
        }
        let d = document(&tx, id, None)?;
        if d.book != book || d.archived {
            return Err("destination moved or archived".into());
        }
        if serde_json::to_value(&d.content)? == serde_json::to_value(&content)? {
            tx.commit()?;
            return Ok(json!({"id":id,"state":"unchanged"}));
        }
        if fork {
            return Err("conflicting replica ID".into());
        }
        let hash = Sha256::digest(handle.as_bytes());
        let mut short = [0; 16];
        short.copy_from_slice(&hash[..16]);
        id = Uuid::from_bytes(short);
        title = format!(
            "{} · {}",
            entry.title.chars().take(120).collect::<String>(),
            &entry.hash[..8]
        );
        fork = true;
    }
    if kind == Kind::Files {
        tx.execute(
            "INSERT OR IGNORE INTO blobs VALUES(?,?)",
            params![entry.hash, bytes],
        )?;
    }
    let key = Uuid::new_v4();
    let mut result = write::apply(
        &tx,
        key,
        Change::Create {
            id,
            book,
            title,
            content,
        },
    )?;
    if fork {
        tx.execute(
            "INSERT INTO replica_ids VALUES(?,?)",
            params![id.to_string(), entry.origin.to_string()],
        )?;
    }
    result["fork"] = json!(fork);
    result["op"] = json!("import");
    tx.execute(
        "INSERT INTO events(request,hash,actor,result) VALUES(?,?,'sync',?)",
        params![key.to_string(), entry.hash, result.to_string()],
    )?;
    tx.commit()?;
    Ok(result)
}
impl Engine {
    pub fn transfer(&mut self, request: Transfer) -> Result<Value> {
        match request {
            Transfer::List { book, kind, after } => Ok(json!(page(&self.db, book, kind, after)?)),
            Transfer::Read {
                book,
                kind,
                entry,
                offset,
            } => Ok(json!(
                STANDARD.encode(part(&self.db, book, kind, &entry, offset)?)
            )),
            Transfer::Write {
                book,
                kind,
                entry,
                offset,
                data,
            } => receive(
                &mut self.db,
                book,
                kind,
                &entry,
                offset,
                &STANDARD.decode(data)?,
            ),
        }
    }
}
// A server hint is not a receipt. Only skip complete chunks when their
// digest agrees with this local version. Otherwise replay normally.
#[cfg(feature = "sync")]
fn verified_resume(
    response: &Value,
    size: usize,
    mut read: impl FnMut(usize) -> Result<Vec<u8>>,
) -> Result<usize> {
    let hint = &response["resume"];
    let Some(end) = hint["offset"]
        .as_u64()
        .and_then(|n| usize::try_from(n).ok())
        .filter(|n| *n > CHUNK && *n < size && n.is_multiple_of(CHUNK))
    else {
        return Ok(CHUNK);
    };
    let mut hash = Sha256::new();
    for pos in (0..end).step_by(CHUNK) {
        hash.update(read(pos)?);
    }
    Ok(if hint["sha256"] == format!("{:x}", hash.finalize()) {
        end
    } else {
        CHUNK
    })
}

#[cfg(feature = "sync")]
impl Engine {
    pub async fn sync_collection(
        &mut self,
        book: Uuid,
        kind: Kind,
        server: &str,
        token: &str,
    ) -> Result<Value> {
        let (client, url) = crate::sync::connect(server, token)?;
        let send =
            |op: Transfer| crate::sync::post(&client, &url, "v1/collection", token, json!(op));
        let mut local = BTreeMap::new();
        let mut remote = BTreeMap::new();
        for (pull, map) in [(false, &mut local), (true, &mut remote)] {
            let mut after = None;
            loop {
                let entries: Vec<Entry> = if pull {
                    serde_json::from_value(send(Transfer::List { book, kind, after }).await?)?
                } else {
                    page(&self.db, book, kind, after)?
                };
                let count = entries.len();
                if count > 100 {
                    return Err("invalid manifest page".into());
                }
                for entry in entries {
                    entry.check()?;
                    if Some(entry.local) <= after {
                        return Err("manifest not ordered".into());
                    }
                    after = Some(entry.local);
                    map.insert(entry.key(), entry);
                }
                if count < 100 {
                    break;
                }
            }
        }
        let mut resumed_bytes = 0u64;
        let mut uploaded = 0;
        let mut downloaded = 0;
        for (key, entry) in &local {
            if remote.contains_key(key) {
                continue;
            }
            let mut offset = 0;
            loop {
                let data = part(&self.db, book, kind, entry, offset)?;
                let ack = send(Transfer::Write {
                    book,
                    kind,
                    entry: entry.clone(),
                    offset,
                    data: STANDARD.encode(data),
                })
                .await?;
                if offset + CHUNK >= entry.size {
                    if !(ack["op"] == "import" || ack["state"] == "unchanged")
                        || ack["id"]
                            .as_str()
                            .and_then(|id| Uuid::parse_str(id).ok())
                            .is_none()
                    {
                        return Err("missing collection receipt".into());
                    }
                    break;
                }
                if ack["next"].as_u64() != Some((offset + CHUNK) as u64) {
                    return Err("invalid collection offset".into());
                }
                if offset == 0 {
                    offset = verified_resume(&ack, entry.size, |pos| {
                        part(&self.db, book, kind, entry, pos)
                    })?;
                    resumed_bytes += (offset - CHUNK) as u64;
                } else {
                    offset += CHUNK;
                }
            }
            uploaded += 1;
        }
        for (key, entry) in &remote {
            if local.contains_key(key) {
                continue;
            }
            for offset in (0..entry.size.max(1)).step_by(CHUNK) {
                let data = send(Transfer::Read {
                    book,
                    kind,
                    entry: entry.clone(),
                    offset,
                })
                .await?;
                let raw = STANDARD.decode(data.as_str().ok_or("expected base64")?)?;
                receive(&mut self.db, book, kind, entry, offset, &raw)?;
            }
            downloaded += 1;
        }
        Ok(
            json!({"book":book,"kind":kind,"uploaded":uploaded,"downloaded":downloaded,"resumed_bytes":resumed_bytes}),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(feature = "sync")]
    #[test]
    fn verify_before_skipping_staged_bytes() -> Result<()> {
        let end = CHUNK * 2;
        let size = end + 1;
        let read = |offset: usize| Ok(vec![(offset / CHUNK) as u8; CHUNK]);
        let sha = digest(&[read(0)?, read(CHUNK)?].concat());
        let ack = json!({"next": CHUNK, "resume":{"offset":end,"sha256":sha}});
        assert_eq!(verified_resume(&ack, size, read)?, end);
        assert_eq!(verified_resume(&ack, size, |_| Ok(vec![0; CHUNK]))?, CHUNK);
        for invalid in [
            json!({"next":CHUNK}), // old host
            json!({"resume":{"offset":end+1}}),
            json!({"resume":{"offset":end-1}}),
            json!({"resume":{"offset":u64::MAX}}),
        ] {
            assert_eq!(
                verified_resume(&invalid, size, |_| panic!("must not read"))?,
                CHUNK
            );
        }
        Ok(())
    }

    #[test]
    fn replay_repairs_bad_prefix_and_expires_entire_checkpoint() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let mut e = Engine::open(tmp.path().join("upload.sqlite"))?;
        let book = Uuid::new_v4();
        e.run(Request {
            request: Uuid::new_v4(),
            command: Command::Apply {
                change: Change::Create {
                    id: book,
                    book,
                    title: "A".into(),
                    content: Content::Book,
                },
            },
        })?;
        let bytes = vec![1; CHUNK * 2 + 1];
        let id = Uuid::new_v4();
        let entry = Entry {
            origin: id,
            local: id,
            title: "file".into(),
            hash: digest(&bytes),
            size: bytes.len(),
        };
        let write = |e: &mut Engine, offset, data: &[u8]| {
            receive(&mut e.db, book, Kind::Files, &entry, offset, data)
        };
        let first = &bytes[..CHUNK];
        write(&mut e, 0, first)?;
        write(&mut e, CHUNK, &vec![0; CHUNK])?;
        e.db.execute("UPDATE parts SET at=0 WHERE pos=0", [])?;
        // A live transfer cannot lose its older first chunk.
        assert_eq!(write(&mut e, 0, first)?["resume"]["offset"], CHUNK * 2);
        e.db.execute("UPDATE parts SET at=0", [])?;
        assert_eq!(write(&mut e, 0, first)?, json!({"next":CHUNK}));
        assert!(write(&mut e, CHUNK * 2, &[1]).is_err());
        write(&mut e, CHUNK, &vec![0; CHUNK])?;
        assert!(write(&mut e, CHUNK * 2, &[1]).is_err());
        assert!(e.export(id).is_err());
        // A legacy client ignoring resume hints must still be able to repair
        // the incorrect staged chunk, finish and receive the original file.
        write(&mut e, 0, first)?;
        write(&mut e, CHUNK, first)?;
        write(&mut e, CHUNK * 2, &[1])?;
        assert_eq!(e.export(id)?, bytes);
        Ok(())
    }

    #[test]
    fn corrupt_or_partial_file_is_not_published() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let mut e = Engine::open(tmp.path().join("a.sqlite"))?;
        let book = Uuid::new_v4();
        e.run(Request {
            request: Uuid::new_v4(),
            command: Command::Apply {
                change: Change::Create {
                    id: book,
                    book,
                    title: "A".into(),
                    content: Content::Book,
                },
            },
        })?;
        let bytes = vec![1; CHUNK + 1];
        let id = Uuid::new_v4();
        let entry = Entry {
            origin: id,
            local: id,
            title: "file".into(),
            hash: digest(&bytes),
            size: bytes.len(),
        };
        let mut write =
            |offset, data: &[u8]| receive(&mut e.db, book, Kind::Files, &entry, offset, data);
        assert!(write(CHUNK, &[1]).is_err());
        write(0, &bytes[..CHUNK])?;
        assert!(write(CHUNK, &[2]).is_err());
        assert!(e.export(id).is_err());
        receive(&mut e.db, book, Kind::Files, &entry, CHUNK, &[1])?;
        assert_eq!(e.export(id)?, bytes);
        assert!(part(&e.db, book, Kind::Chats, &entry, 0).is_err());
        Ok(())
    }
}
