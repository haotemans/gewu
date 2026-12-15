//! Explicit exchange of precise PDF locations after notes and originals are present.
//! Never follow a path from Markdown or send a hidden, edited-out quotation.
use super::*;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct Target {
    source: Uuid,
    citation: PdfCitation,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LinkSet {
    book: Uuid,
    note: Uuid,
    hash: String,
    entries: BTreeMap<Uuid, Target>,
}

fn check(
    db: &Connection,
    note: &Document,
    link: Uuid,
    target: &Target,
    verified: &mut BTreeSet<String>,
) -> Result<()> {
    let Content::Note { text } = &note.content else {
        return Err("expected note".into());
    };
    let source = target.source;
    let pdf = document(db, source, None)?;
    if pdf.book != note.book || pdf.archived {
        return Err("source is archived or in another notebook".into());
    }
    let excerpt = target.citation.markdown_excerpt(&format!("{source}.pdf"))?;
    if !text.contains(&format!("{excerpt}\n<!-- gewu:{link} -->")) {
        return Err("citation excerpt missing or edited".into());
    }
    let Content::File { digest } = &pdf.content else {
        return Err("PDF required".into());
    };
    if target.citation.source_digest() != digest {
        return Err("source changed".into());
    }
    // markdown_excerpt validated the geometry. Only hash each distinct file once per transaction.
    if verified.contains(digest) {
        return Ok(());
    }
    let data = read::bytes(db, &pdf)?;
    if !data.starts_with(b"%PDF-") {
        return Err("expected PDF".into());
    }
    verified.insert(digest.clone());
    Ok(())
}

fn collect(
    db: &Connection,
    id: Uuid,
    verified: &mut BTreeSet<String>,
) -> Result<(Document, LinkSet)> {
    let note = document(db, id, None)?;
    active_book(db, note.book)?;
    if note.archived {
        return Err("archived note".into());
    }
    let Content::Note { text } = &note.content else {
        return Err("expected note".into());
    };
    let mut entries = BTreeMap::new();
    let mut stmt = db.prepare("SELECT id,source,citation FROM links WHERE note=?")?;
    let mut rows = stmt.query([id.to_string()])?;
    while let Some(row) = rows.next()? {
        let raw = row.get::<_, String>(0)?;
        if !text.contains(&format!("<!-- gewu:{raw} -->")) {
            continue;
        }
        let link = raw.parse()?;
        let target = Target {
            source: row.get::<_, String>(1)?.parse()?,
            citation: serde_json::from_str(&row.get::<_, String>(2)?)?,
        };
        check(db, &note, link, &target, verified)?;
        entries.insert(link, target);
    }
    let batch = LinkSet {
        note: id,
        book: note.book,
        hash: digest(text.as_bytes()),
        entries,
    };
    Ok((note, batch))
}

impl Engine {
    pub fn exchange_links(&mut self, incoming: LinkSet) -> Result<LinkSet> {
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let mut verified = BTreeSet::new();
        let (note, local) = collect(&tx, incoming.note, &mut verified)?;
        if local.book != incoming.book || local.hash != incoming.hash {
            return Err("synchronize note body first".into());
        }
        let mut added = vec![];
        for (id, target) in incoming.entries {
            if let Some(existing) = local.entries.get(&id) {
                if existing != &target {
                    return Err("conflicting citation ID".into());
                }
                continue;
            }
            check(&tx, &note, id, &target, &mut verified)?;
            tx.execute(
                "INSERT INTO links(id,note,source,citation) VALUES(?,?,?,?)",
                params![
                    id.to_string(),
                    note.id.to_string(),
                    target.source.to_string(),
                    serde_json::to_string(&target.citation)?
                ],
            )?;
            added.push(id);
        }
        if !added.is_empty() {
            let result = json!({"op":"sync_links","note":note.id,"links":added});
            tx.execute(
                "INSERT INTO events(request,hash,actor,result) VALUES(?,?,'sync',?)",
                params![Uuid::new_v4().to_string(), local.hash, result.to_string()],
            )?;
        }
        tx.commit()?;
        Ok(local)
    }

    #[cfg(feature = "sync")]
    pub async fn sync_links(&mut self, note: Uuid, server: &str, token: &str) -> Result<Value> {
        let (client, url) = crate::sync::connect(server, token)?;
        let local = {
            let tx = self.db.transaction()?;
            let (_, local) = collect(&tx, note, &mut BTreeSet::new())?;
            tx.commit()?;
            local
        };
        let value = crate::sync::post(&client, &url, "v1/links", token, json!(local)).await?;
        let remote: LinkSet = serde_json::from_value(value)?;
        if remote.note != note || remote.book != local.book || remote.hash != local.hash {
            return Err("unexpected citation scope".into());
        }
        let uploaded = local
            .entries
            .keys()
            .filter(|k| !remote.entries.contains_key(k))
            .count();
        let downloaded = remote
            .entries
            .keys()
            .filter(|k| !local.entries.contains_key(k))
            .count();
        self.exchange_links(remote)?;
        Ok(json!({"note":note,"uploaded":uploaded,"downloaded":downloaded}))
    }
}
