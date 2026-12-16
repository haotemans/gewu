//! Explicit opt-in question progress. The only text fields permitted on the
//! wire are canonical UUIDs. No free-text question, response or topic labels.
use super::*;
use gewu_storage::MAX_PARENTS;
use serde::{Deserialize, Serialize};

// Fits the existing 32 KiB body limit even at maximum parent fan-in.
const PAGE: usize = 16;

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Question {
    pub question: String,
    pub clock: i64,
    pub parents: Vec<String>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Event {
    pub score: Attempt,
    pub context: Option<Question>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Batch {
    pub book: String,
    pub after: Option<(i64, String)>,
    pub items: Vec<Event>,
}

fn canonical(id: &str) -> Result<()> {
    if Uuid::parse_str(id)?.to_string() != id {
        return Err("expected canonical UUID".into());
    }
    Ok(())
}

impl Event {
    #[cfg(feature = "sync")]
    fn key(&self) -> (i64, String) {
        (
            self.context.as_ref().map_or(0, |q| q.clock),
            self.score.id.clone(),
        )
    }

    fn validate(&self) -> Result<()> {
        canonical(&self.score.id)?;
        if self.score.possible == 0 || self.score.earned > self.score.possible {
            return Err("invalid score".into());
        }
        if let Some(q) = &self.context {
            canonical(&q.question)?;
            if q.clock < 1
                || q.parents.len() > MAX_PARENTS
                || q.parents.windows(2).any(|p| p[0] >= p[1])
                || self.score.possible != 1
            {
                return Err("invalid question event".into());
            }
            for id in &q.parents {
                canonical(id)?;
            }
        }
        Ok(())
    }
}

fn parents(db: &Connection, book: &str, id: &str) -> Result<Vec<String>> {
    Ok(db
        .prepare_cached("SELECT parent FROM progress_edges WHERE book=? AND id=? ORDER BY parent")?
        .query_map(params![book, id], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?)
}

impl History {
    // Scores without question metadata are the legacy generation zero.
    // Strictly increasing (clock,id) puts every dependency on an earlier page
    // or earlier in the same page, independently of UUID or arrival order.
    fn events(&self, book: &str, after: Option<&(i64, String)>) -> Result<Vec<Event>> {
        let (clock, id) = after.map_or((-1, ""), |(c, id)| (*c, id.as_str()));
        let mut stmt = self.0.prepare(
            "SELECT a.id,a.earned,a.possible,NULL,0 FROM attempts a
             WHERE ?2<=0 AND a.book=?1 AND a.id>?3 AND NOT EXISTS (
                 SELECT 1 FROM progress_questions q WHERE q.book=a.book AND q.id=a.id)
             UNION ALL
             SELECT q.id,a.earned,a.possible,q.question,q.clock
             FROM progress_questions q JOIN attempts a USING(book,id)
             WHERE q.book=?1 AND (q.clock,q.id)>(?2,?3)
             ORDER BY 5,1 LIMIT ?4",
        )?;
        let mut rows = stmt.query(params![book, clock, id, PAGE])?;
        let mut out = Vec::new();
        while let Some(row) = rows.next()? {
            let id: String = row.get(0)?;
            let context = match row.get::<_, Option<String>>(3)? {
                Some(question) => Some(Question {
                    question,
                    clock: row.get(4)?,
                    parents: parents(&self.0, book, &id)?,
                }),
                None => None,
            };
            let event = Event {
                score: Attempt {
                    id,
                    earned: row.get(1)?,
                    possible: row.get(2)?,
                },
                context,
            };
            // Validate even local databases before issuing any HTTP request.
            event.validate()?;
            out.push(event);
        }
        Ok(out)
    }

    fn merge_events(&mut self, book: &str, items: &[Event]) -> Result<()> {
        let tx = self
            .0
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        for item in items {
            item.validate()?;
            Self::insert_score(&tx, book, &item.score)?;
            let Some(ctx) = &item.context else { continue };
            let id = &item.score.id;
            let existing = tx
                .query_row(
                    "SELECT question,clock FROM progress_questions WHERE book=? AND id=?",
                    params![book, id],
                    |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)),
                )
                .optional()?;
            if let Some((question, clock)) = existing {
                if question != ctx.question
                    || clock != ctx.clock
                    || parents(&tx, book, id)? != ctx.parents
                {
                    return Err("conflicting question history".into());
                }
                continue;
            }
            let mut max_clock = 0i64;
            for parent in &ctx.parents {
                let clock: i64 = tx
                    .query_row(
                        "SELECT clock FROM progress_questions WHERE book=? AND question=? AND id=?",
                        params![book, ctx.question, parent],
                        |r| r.get(0),
                    )
                    .optional()?
                    .ok_or("missing or unrelated question dependency")?;
                max_clock = max_clock.max(clock);
            }
            if max_clock.checked_add(1) != Some(ctx.clock) {
                return Err("invalid logical clock".into());
            }
            tx.execute(
                "INSERT INTO progress_questions(book,id,question,clock) VALUES(?,?,?,?)",
                params![book, id, ctx.question, ctx.clock],
            )?;
            for parent in &ctx.parents {
                tx.execute(
                    "INSERT INTO progress_edges(book,id,parent) VALUES(?,?,?)",
                    params![book, id, parent],
                )?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    #[cfg(feature = "server")]
    pub fn exchange_questions(&mut self, batch: Batch) -> Result<Vec<Event>> {
        canonical(&batch.book)?;
        if batch.items.len() > PAGE || (batch.after.is_some() && !batch.items.is_empty()) {
            return Err("invalid batch".into());
        }
        if let Some((_, id)) = &batch.after {
            canonical(id)?;
        }
        if batch.items.is_empty() {
            self.events(&batch.book, batch.after.as_ref())
        } else {
            self.merge_events(&batch.book, &batch.items)?;
            Ok(vec![])
        }
    }

    #[cfg(feature = "sync")]
    pub(crate) async fn sync_questions(
        &mut self,
        book: Uuid,
        client: reqwest::Client,
        endpoint: reqwest::Url,
        token: &str,
    ) -> Result<()> {
        let book = book.to_string();
        let send = |items, after| {
            client
                .post(endpoint.clone())
                .bearer_auth(token)
                .json(&Batch {
                    book: book.clone(),
                    after,
                    items,
                })
        };
        let mut after = None;
        loop {
            let items = self.events(&book, after.as_ref())?;
            let Some(last) = items.last() else { break };
            after = Some(last.key());
            let response = send(items, None).send().await?;
            if response.status() != 200 {
                return Err(format!("question upload failed: {}", response.status()).into());
            }
        }
        after = None;
        loop {
            let response = send(vec![], after.clone()).send().await?;
            if response.status() != 200 {
                return Err(format!("question download failed: {}", response.status()).into());
            }
            let items: Vec<Event> = response.json().await?;
            if items.len() > PAGE
                || items.windows(2).any(|pair| pair[0].key() >= pair[1].key())
                || items
                    .first()
                    .is_some_and(|first| Some(first.key()) <= after)
            {
                return Err("invalid question page".into());
            }
            self.merge_events(&book, &items)?;
            if items.len() < PAGE {
                break;
            }
            after = items.last().map(Event::key);
        }
        Ok(())
    }
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reject_unrelated_dependencies_clock_rewrites_and_private_text() -> Result<()> {
        let book = Uuid::new_v4();
        let mut h = History::open(":memory:")?;
        let first = Uuid::new_v4();
        let question = Uuid::new_v4();
        h.record_question(book, question, first, false)?;
        let scope = book.to_string();
        let root = h.events(&scope, None)?.pop().unwrap();
        let mut next = root.clone();
        next.score.id = Uuid::new_v4().to_string();
        let fork = next.clone();
        let context = next.context.as_mut().unwrap();
        context.parents = vec![first.to_string()];
        context.clock = 2;
        for malformed in [
            Question {
                question: Uuid::new_v4().to_string(),
                ..context.clone()
            },
            Question {
                clock: 5,
                ..context.clone()
            },
            Question {
                parents: vec![Uuid::new_v4().to_string()],
                ..context.clone()
            },
            Question {
                parents: vec![first.to_string(); 2],
                ..context.clone()
            },
            Question {
                parents: vec![next.score.id.clone()],
                ..context.clone()
            },
            Question {
                question: "private question text".into(),
                ..context.clone()
            },
        ] {
            assert!(
                h.merge_events(
                    &scope,
                    &[Event {
                        score: next.score.clone(),
                        context: Some(malformed)
                    }]
                )
                .is_err()
            );
        }
        assert_eq!(h.summary(Some(book))?.attempts, 1);
        h.merge_events(&scope, std::slice::from_ref(&next))?;
        assert!(h.merge_events(&scope, &[fork]).is_err());
        let mut conflicting = root.clone();
        conflicting.score.earned = 1;
        let mut fresh = root;
        fresh.score.id = Uuid::new_v4().to_string();
        assert!(h.merge_events(&scope, &[fresh, conflicting]).is_err());
        assert_eq!(h.summary(None)?.attempts, 2); // whole batch rolled back
        h.0.execute("UPDATE progress_questions SET question='private input'", [])?;
        assert!(h.events(&scope, None).is_err());
        Ok(())
    }
}
