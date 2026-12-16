//! Read-only Studio goal recommendations. Call inside one Engine read snapshot.
use super::*;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Serialize)]
struct Evidence {
    event: String,
    activity: String,
    correct: bool,
}

#[derive(Default)]
struct Topic {
    parents: BTreeSet<String>,
    activities: BTreeSet<String>,
    // Ordered by descending recency (rank 1 = latest).
    recent: BTreeMap<i64, Evidence>,
    mistakes: BTreeMap<i64, (String, String)>,
    attempts: i64,
    earned: i64,
    streak: i64,
    due: Option<i64>,
}

impl Topic {
    fn reason(&self, now: i64) -> &'static str {
        if self.activities.is_empty() {
            "check_source"
        } else if self.attempts == 0 {
            "diagnose"
        } else if self.recent.len() == 2 && self.recent.values().all(|e| !e.correct) {
            "remediate"
        } else if !self.mistakes.is_empty() {
            "retry"
        } else if self.streak < 2
            || self.recent.len() < 2
            || self.recent.values().any(|e| !e.correct)
        {
            "reinforce"
        } else if self.due.is_some_and(|due| due <= now) {
            "review"
        } else {
            "ready"
        }
    }

    fn exercise(&self) -> Option<&String> {
        if let Some((activity, _)) = self.mistakes.values().next() {
            return Some(activity);
        }
        // Vary practice if possible rather than repeating a just-solved question.
        let last = self.recent.values().next().map(|e| &e.activity);
        self.activities
            .iter()
            .find(|id| Some(*id) != last)
            .or_else(|| self.activities.first())
    }
}

/// Only current source revisions contribute evidence. Existing topic streaks are
/// still checked because Submit enforces them independently. Never return prompts,
/// answers, or text from the source document.
pub fn learning_path(db: &Connection, book: Uuid, goal: &str) -> Result<Value> {
    if goal.trim().is_empty() {
        return Err("learning goal required".into());
    }
    let mut stmt = db.prepare(include_str!("learning_path.sql"))?;
    let mut topics = BTreeMap::<String, Topic>::new();
    let mut rows = stmt.query(params![book.to_string(), goal])?;
    while let Some(row) = rows.next()? {
        let item = topics.entry(row.get(0)?).or_default();
        if !row.get::<_, bool>(3)? {
            continue;
        }
        let activity: String = row.get(1)?;
        item.activities.insert(activity.clone());
        if let Some(parent) = row.get(2)? {
            item.parents.insert(parent);
        }
        item.streak = row.get(4)?;
        item.due = row.get(5)?;
        if let Some(event) = row.get::<_, Option<String>>(6)? {
            let correct: bool = row.get(7)?;
            let rank = row.get(8)?;
            if !correct && row.get::<_, i64>(9)? == 1 {
                item.mistakes
                    .insert(rank, (activity.clone(), event.clone()));
            }
            if rank <= 2 {
                item.recent.insert(
                    rank,
                    Evidence {
                        event,
                        activity,
                        correct,
                    },
                );
            }
            item.attempts = row.get(10)?;
            item.earned = row.get(11)?;
        }
    }
    if !topics.contains_key(goal) {
        return Err("unknown learning goal".into());
    }
    let now = db.query_row("SELECT unixepoch()", [], |row| row.get(0))?;
    plan(&topics, book, goal, now)
}

fn plan(topics: &BTreeMap<String, Topic>, book: Uuid, goal: &str, now: i64) -> Result<Value> {
    // Kahn's algorithm: a replica merge may have introduced a cycle despite
    // per-command validation. No recursion or dependence on insertion order.
    let mut counts = BTreeMap::new();
    let mut children = BTreeMap::<&str, Vec<&str>>::new();
    let mut available = BTreeSet::new();
    for (name, topic) in topics {
        counts.insert(name.as_str(), topic.parents.len());
        if topic.parents.is_empty() {
            available.insert(name.as_str());
        }
        for parent in &topic.parents {
            if !topics.contains_key(parent) {
                return Err("missing prerequisite".into());
            }
            children.entry(parent).or_default().push(name);
        }
    }
    let mut ready = BTreeSet::new();
    let mut steps = vec![];
    let mut next = None;
    while let Some(name) = available.pop_first() {
        let topic = &topics[name];
        let blocked_by: Vec<_> = topic
            .parents
            .iter()
            .filter(|p| !ready.contains(p.as_str()))
            .collect();
        let reason = topic.reason(now);
        let activity = if blocked_by.is_empty() && reason != "ready" {
            topic.exercise()
        } else {
            None
        };
        if blocked_by.is_empty() && reason == "ready" {
            ready.insert(name);
        }
        if next.is_none()
            && let Some(id) = activity
        {
            next = Some(json!({"topic":name,"activity":id,"reason":reason}));
        }
        let estimate =
            (topic.attempts > 0).then(|| (topic.earned as f64 + 1.) / (topic.attempts as f64 + 2.));
        steps.push(json!({
            "topic":name,"requires":topic.parents,"blocked_by":blocked_by,
            "reason":reason,"activity":activity,"attempts":topic.attempts,"earned":topic.earned,
            "success_estimate":estimate,"due":topic.due,
            "evidence":topic.recent.values().collect::<Vec<_>>(),
            "unresolved_event":topic.mistakes.values().next().map(|(_, event)| event),
        }));
        for child in children.remove(name).unwrap_or_default() {
            let count = counts.get_mut(child).ok_or("missing topic")?;
            *count -= 1;
            if *count == 0 {
                available.insert(child);
            }
        }
    }
    if steps.len() != topics.len() {
        return Err("cyclic prerequisite".into());
    }
    Ok(json!({"book":book,"goal":goal,"ready":ready.contains(goal),"steps":steps,"next":next}))
}
