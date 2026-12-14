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
    Get {
        id: Uuid,
        version: Option<i64>,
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
    pub fn reindex(&mut self) -> Result<()> {
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute_batch(
            "DELETE FROM search_index;
            INSERT INTO search_index(rowid,id,title,body) SELECT rowid,id,title,body FROM heads;",
        )?;
        tx.commit()?;
        Ok(())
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
            Get { id, version } => json!(document(db, id, version)?),
            Search {
                book,
                text,
                archived,
                after,
            } => {
                let mut sql=String::from("SELECT id,book,rev,title FROM heads WHERE (?1 IS NULL OR book=?1)
                AND (archived OR EXISTS(SELECT 1 FROM heads parent WHERE parent.id=heads.book AND parent.archived))=?2
                AND id>?4 ");
                let needle = if text.chars().count() >= 3 && !text.contains('\0') {
                    sql.push_str(
                        "AND id IN (SELECT id FROM search_index WHERE search_index MATCH ?3) ",
                    );
                    format!("\"{}\"", text.replace('"', "\"\""))
                } else {
                    sql.push_str(
                        "AND (instr(lower(title),lower(?3)) OR instr(lower(body),lower(?3))) ",
                    );
                    text
                };
                sql.push_str("ORDER BY id LIMIT 100");
                let mut stmt = db.prepare(&sql)?;
                let rows=stmt.query_map(params![book.map(|x|x.to_string()),archived,needle,after.map(|x|x.to_string()).unwrap_or_default()],|r|Ok(json!({"id":r.get::<_,String>(0)?,"book":r.get::<_,String>(1)?,"rev":r.get::<_,i64>(2)?,"title":r.get::<_,String>(3)?})))?;
                json!(rows.collect::<rusqlite::Result<Vec<_>>>()?)
            }
            Plan { book } => {
                // Preserve the evidence for each recommendation. Historical answers
                // remain immutable when a user revises their underlying note.
                let mut stmt=db.prepare("
                    WITH quiz AS (
                        SELECT h.id,h.book,
                          json_extract(v.data,'$.content.source') source,
                          json_extract(v.data,'$.content.source_rev') source_rev
                        FROM heads h JOIN versions v ON v.id=h.id AND v.rev=h.rev
                        JOIN heads b ON b.id=h.book
                        WHERE h.archived=0 AND b.archived=0 AND (?1 IS NULL OR h.book=?1)
                        AND json_extract(v.data,'$.content.kind')='quiz'
                    )
                    SELECT q.id,q.book,q.source,q.source_rev,a.correct,
                       CASE WHEN n.archived OR n.book!=q.book OR n.rev!=q.source_rev THEN 'check_source'
                         WHEN a.correct=0 THEN 'review' WHEN a.correct IS NULL THEN 'practice'
                         ELSE 'advance' END AS step
                    FROM quiz q JOIN heads n ON n.id=q.source
                    LEFT JOIN answers a ON a.rowid=(SELECT max(rowid) FROM answers WHERE quiz=q.id)
                    ORDER BY CASE step WHEN 'check_source' THEN 0 WHEN 'review' THEN 1
                       WHEN 'practice' THEN 2 ELSE 3 END,q.id LIMIT 100")?;
                let rows = stmt.query_map([book.map(|b| b.to_string())], |r| {
                    Ok(json!({
                        "quiz":r.get::<_,String>(0)?,"book":r.get::<_,String>(1)?,
                        "source":r.get::<_,String>(2)?,"source_rev":r.get::<_,i64>(3)?,
                        "last_correct":r.get::<_,Option<bool>>(4)?,"step":r.get::<_,String>(5)?
                    }))
                })?;
                json!(rows.collect::<rusqlite::Result<Vec<_>>>()?)
            }
            Progress { book } => {
                let (count,earned,possible)=db.query_row("SELECT count(*),coalesce(sum(earned),0),coalesce(sum(possible),0) FROM attempts WHERE ?1 IS NULL OR book=?1",[book.map(|x|x.to_string())],|r|Ok((r.get::<_,i64>(0)?,r.get::<_,i64>(1)?,r.get::<_,i64>(2)?)))?;
                let mut stmt=db.prepare("SELECT quiz FROM answers WHERE (?1 IS NULL OR book=?1) GROUP BY quiz HAVING max(CASE WHEN correct=1 THEN rowid ELSE 0 END)<max(rowid) ORDER BY max(rowid) DESC")?;
                let review = stmt
                    .query_map([book.map(|x| x.to_string())], |r| r.get::<_, String>(0))?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                json!({"attempts":count,"earned":earned,"possible":possible,"review":review})
            }
            Timeline { after } => {
                let mut stmt=db.prepare("SELECT seq,request,created,actor,json(result) FROM events WHERE seq>? ORDER BY seq LIMIT 100")?;
                let mut rows = stmt.query([after])?;
                let mut out = vec![];
                while let Some(r) = rows.next()? {
                    out.push(json!({"seq":r.get::<_,i64>(0)?,"request":r.get::<_,String>(1)?,"created":r.get::<_,i64>(2)?,"actor":r.get::<_,String>(3)?,"result":serde_json::from_str::<Value>(&r.get::<_,String>(4)?)?}))
                }
                json!(out)
            }
            Proposals { book } => {
                let mut stmt=db.prepare("SELECT id,action,reason,state,base FROM proposals WHERE book=? ORDER BY rowid DESC")?;
                let mut rows = stmt.query([book.to_string()])?;
                let mut out = vec![];
                while let Some(r) = rows.next()? {
                    out.push(json!({"proposal":r.get::<_,String>(0)?,"change":serde_json::from_str::<Value>(&r.get::<_,String>(1)?)?,"reason":r.get::<_,String>(2)?,"state":r.get::<_,String>(3)?,"base":r.get::<_,Option<i64>>(4)?}))
                }
                json!(out)
            }
            Links { id } => {
                let mut stmt=db.prepare("SELECT l.id,l.note,l.source FROM links l JOIN heads h ON l.note=h.id WHERE (l.note=?1 OR l.source=?1) AND instr(h.body,'<!-- gewu:'||l.id||' -->')")?;
                let rows=stmt.query_map([id.to_string()],|r|Ok(json!({"link":r.get::<_,String>(0)?,"note":r.get::<_,String>(1)?,"source":r.get::<_,String>(2)?})))?;
                json!(rows.collect::<rusqlite::Result<Vec<_>>>()?)
            }
            Resolve { link } => {
                let (src, citation) = db.query_row(
                    "SELECT l.source,l.citation FROM links l JOIN heads h ON h.id=l.note
                    WHERE l.id=? AND instr(h.body,'<!-- gewu:'||l.id||' -->')",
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
