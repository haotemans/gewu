//! Declarative activities, with no executable content. All mutations share Engine's request transaction.
mod choice_review;
mod experiments;
mod path;
use super::*;
pub use experiments::MathExperiment;
pub use path::learning_path;
use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Exercise {
    Multiple {
        choices: Vec<String>,
        answers: Vec<usize>,
    },
    Fill {
        accepted: Vec<String>,
    },
    Flashcard {
        back: String,
    },
    Polynomial {
        coefficients: Vec<f64>,
        x: f64,
        tolerance: f64,
    },
}
fn eval(c: &[f64], x: f64) -> Result<f64> {
    let n = c.iter().rev().fold(0.0, |v, a| v * x + a);
    if !n.is_finite() {
        return Err("non-finite result".into());
    }
    Ok(n)
}
pub fn plot(coefficients: Vec<f64>, min: f64, max: f64, steps: usize) -> Result<Value> {
    Ok(json!(experiments::samples(&coefficients, min, max, steps)?))
}
#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Activity {
    pub source: Uuid,
    pub rev: i64,
    pub topic: String,
    pub requires: Option<String>,
    pub prompt: String,
    pub explanation: String,
    pub exercise: Exercise,
}
impl Activity {
    fn preview(&self) -> Value {
        let mut value = json!(self);
        // Let the reader choose a radio group without exposing the key or
        // the number of correct choices on a multiple-answer question.
        if let Exercise::Multiple { answers, .. } = &self.exercise {
            value["single_choice"] = json!(answers.len() == 1);
        }
        for k in ["answers", "back", "accepted"] {
            value["exercise"].as_object_mut().unwrap().remove(k);
        }
        value.as_object_mut().unwrap().remove("explanation");
        value
    }
    fn grade(&self, reply: Value) -> Result<(bool, Value)> {
        Ok(match &self.exercise {
            Exercise::Multiple { choices, answers } => {
                let mut picks: Vec<usize> = serde_json::from_value(reply)?;
                picks.sort();
                if picks.is_empty()
                    || picks.windows(2).any(|v| v[0] == v[1])
                    || picks.iter().any(|v| *v >= choices.len())
                {
                    return Err("invalid options".into());
                }
                (picks == *answers, json!(answers))
            }
            Exercise::Fill { accepted } => {
                let text = reply.as_str().ok_or("text expected")?.trim();
                (accepted.iter().any(|v| v.trim() == text), json!(accepted))
            }
            Exercise::Flashcard { back } => (
                reply.as_bool().ok_or("self-assessment required")?,
                json!(back),
            ),
            Exercise::Polynomial {
                coefficients,
                x,
                tolerance,
            } => {
                let y = eval(coefficients, *x)?;
                (
                    (y - reply.as_f64().ok_or("number expected")?).abs() <= *tolerance,
                    json!(y),
                )
            }
        })
    }
}
fn validate(db: &Connection, a: &mut Activity) -> Result<String> {
    let d = document(db, a.source, None)?;
    let b = d.book.to_string();
    if d.archived
        || document(db, d.book, None)?.archived
        || d.rev != a.rev
        || !matches!(d.content, Content::Note { .. } | Content::File { .. })
        || a.topic.trim().is_empty()
        || a.prompt.trim().is_empty()
        || a.explanation.trim().is_empty()
    {
        return Err("invalid activity".into());
    }
    if let Some(parent) = &a.requires {
        if parent == &a.topic
            || !db.query_row(
                "SELECT EXISTS(SELECT 1 FROM activities WHERE book=? AND topic=?)",
                params![b, parent],
                |r| r.get::<_, bool>(0),
            )?
        {
            return Err("missing prerequisite".into());
        }
        let cycle:bool=db.query_row("WITH RECURSIVE deps(topic) AS (VALUES(?1) UNION SELECT requires FROM activities JOIN deps ON activities.topic=deps.topic WHERE book=?2) SELECT EXISTS(SELECT 1 FROM deps WHERE topic=?3)",params![parent,b,a.topic],|r|r.get(0))?;
        if cycle {
            return Err("cyclic prerequisite".into());
        }
    }
    let valid = match &mut a.exercise {
        Exercise::Multiple { choices, answers } => {
            answers.sort();
            (2..=16).contains(&choices.len())
                && choices.iter().all(|v| !v.trim().is_empty())
                && !answers.is_empty()
                && answers.windows(2).all(|v| v[0] != v[1])
                && answers.iter().all(|v| *v < choices.len())
        }
        Exercise::Fill { accepted } => {
            !accepted.is_empty() && accepted.iter().all(|v| !v.trim().is_empty())
        }
        Exercise::Flashcard { back } => !back.trim().is_empty(),
        Exercise::Polynomial {
            coefficients,
            x,
            tolerance,
        } => {
            *tolerance >= 0.0
                && (1..=16).contains(&coefficients.len())
                && eval(coefficients, *x).is_ok()
        }
    };
    if !valid {
        return Err("invalid exercise".into());
    }
    Ok(b)
}
pub fn draft(db: &Connection, id: Uuid, mut a: Activity) -> Result<Value> {
    let book = validate(db, &mut a)?;
    db.execute(
        "INSERT INTO activity_drafts VALUES(?,?,?,'pending')",
        params![id.to_string(), book, serde_json::to_string(&a)?],
    )?;
    Ok(json!({"draft":id,"book":book,"state":"pending"}))
}
pub fn drafts(db: &Connection, book: Uuid) -> Result<Value> {
    let mut stmt = db.prepare(
        "SELECT id,data FROM activity_drafts WHERE book=? AND state='pending' ORDER BY rowid DESC",
    )?;
    let mut rows = stmt.query([book.to_string()])?;
    let mut out = vec![];
    while let Some(row) = rows.next()? {
        // Preserve unfamiliar draft shapes so the rest of Studio can
        // still load and the reviewer can explicitly reject them.
        let activity: Value = serde_json::from_str(&row.get::<_, String>(1)?)?;
        let mut draft = json!({"draft":row.get::<_,String>(0)?, "activity":activity});
        if activity["exercise"]["kind"] == "multiple"
            && let Some(choices) = activity["exercise"]["choices"].as_array()
            && let Some(text) = activity["explanation"].as_str()
        {
            let missing = choice_review::missing(text, choices.len());
            if !missing.is_empty() {
                draft["unlisted_choices"] = json!(missing);
            }
        }
        out.push(draft);
    }
    Ok(Value::Array(out))
}
pub fn review(db: &Connection, id: Uuid, approve: bool) -> Result<Value> {
    decide(db, id, approve, None)
}

/// Keep the original draft immutable. The only editable field on approval
/// is the explanation, never the grading key, choices or evidence.
pub fn approve_revised(db: &Connection, id: Uuid, explanation: String) -> Result<Value> {
    decide(db, id, true, Some(explanation))
}

fn decide(db: &Connection, id: Uuid, approve: bool, explanation: Option<String>) -> Result<Value> {
    let state = if approve { "approved" } else { "rejected" };
    let data: String = db.query_row(
        "UPDATE activity_drafts SET state=? WHERE id=? AND state='pending' RETURNING data",
        params![state, id.to_string()],
        |r| r.get(0),
    )?;
    if approve {
        let mut activity: Activity = serde_json::from_str(&data)?;
        if let Some(text) = explanation {
            if !matches!(activity.exercise, Exercise::Multiple { .. })
                || text.trim() == activity.explanation.trim()
            {
                return Err("expected a revised choice explanation".into());
            }
            activity.explanation = text;
        }
        create(db, id, activity)?;
    }
    Ok(json!({"draft":id,"state":state}))
}
pub fn mastery(db: &Connection, book: Option<Uuid>) -> Result<Value> {
    let mut stmt=db.prepare("SELECT book,topic,total,earned,streak,due FROM skills WHERE ?1 IS NULL OR book=?1 ORDER BY due,book,topic")?;
    let rows=stmt.query_map([book.map(|b|b.to_string())],|r|Ok(json!({"book":r.get::<_,String>(0)?,"topic":r.get::<_,String>(1)?,"attempts":r.get::<_,i64>(2)?,"earned":r.get::<_,i64>(3)?,"streak":r.get::<_,i64>(4)?,"due":r.get::<_,i64>(5)?})))?;
    Ok(Value::Array(rows.collect::<rusqlite::Result<_>>()?))
}
pub fn create(db: &Connection, id: Uuid, mut a: Activity) -> Result<Value> {
    let b = validate(db, &mut a)?;
    db.execute(
        "INSERT INTO activities VALUES(?,?,?,?,?,?,?)",
        params![
            id.to_string(),
            b,
            a.source.to_string(),
            a.rev,
            a.topic,
            a.requires,
            serde_json::to_string(&a)?
        ],
    )?;
    Ok(json!({"id":id,"book":b,"topic":a.topic}))
}
fn load(db: &Connection, id: Uuid) -> Result<(String, Activity)> {
    let (book, data) = db.query_row(
        "SELECT book,data FROM activities WHERE id=?",
        [id.to_string()],
        |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
    )?;
    let a: Activity = serde_json::from_str(&data)?;
    let src = document(db, a.source, None)?;
    if src.rev != a.rev
        || src.book.to_string() != book
        || src.archived
        || document(db, src.book, None)?.archived
    {
        return Err("check source".into());
    }
    if let Some(req) = &a.requires
        && db
            .query_row(
                "SELECT streak FROM skills WHERE book=? AND topic=?",
                params![book, req],
                |r| r.get::<_, i64>(0),
            )
            .optional()?
            .unwrap_or(0)
            < 2
    {
        return Err("prerequisite not mastered".into());
    }
    Ok((book, a))
}
pub fn preview(db: &Connection, id: Uuid, reveal: bool) -> Result<Value> {
    let (_, a) = load(db, id)?;
    if reveal && let Exercise::Flashcard { back } = a.exercise {
        return Ok(json!({"back":back}));
    }
    Ok(a.preview())
}
pub fn track(db: &Connection, key: Uuid, book: &str, topic: &str, correct: bool) -> Result<Value> {
    db.execute(
        "INSERT INTO skills_log VALUES(?,?,?,?,max(cast(unixepoch('subsec')*1000 as integer),coalesce((SELECT max(created)+1 FROM skills_log),0)))",
        params![key.to_string(), book, topic, correct],
    )?;
    let streak:i64=db.query_row("INSERT INTO skills VALUES(?1,?2,1,?3,?3,0)
        ON CONFLICT(book,topic) DO UPDATE SET total=total+1,earned=earned+?3,streak=CASE WHEN ?3 THEN streak+1 ELSE 0 END RETURNING streak",
        params![book,topic,correct],|r|r.get(0))?;
    let delay = [600, 86400, 259200, 604800, 1209600, 2592000][streak.min(5) as usize];
    let due: i64 = db.query_row(
        "UPDATE skills SET due=unixepoch()+? WHERE book=? AND topic=? RETURNING due",
        params![delay, book, topic],
        |r| r.get(0),
    )?;
    Ok(json!({"topic":topic,"streak":streak,"due":due,"mastered":streak>=2}))
}
pub fn submit(db: &Connection, key: Uuid, id: Uuid, reply: Value) -> Result<Value> {
    let (book, a) = load(db, id)?;
    let (correct, answer) = a.grade(reply.clone())?;
    db.execute(
        "INSERT INTO responses(id,activity,body,correct) VALUES(?,?,?,?)",
        params![key.to_string(), id.to_string(), reply.to_string(), correct],
    )?;
    db.execute(
        "INSERT INTO attempts VALUES(?,?,?,1)",
        params![book, key.to_string(), correct],
    )?;
    gewu_storage::track_graded_question(
        db,
        &book,
        &key.to_string(),
        &id.to_string(),
        gewu_storage::QuestionGrade::Studio,
    )?;
    let progress = track(db, key, &book, &a.topic, correct)?;
    let mut result = json!({"activity":id,"correct":correct,"answer":answer,"explanation":a.explanation,"progress":progress});
    if matches!(a.exercise, Exercise::Multiple { .. })
        && db.prepare_cached("SELECT 1 FROM activity_drafts WHERE id=? AND state='approved' AND json_extract(data,'$.explanation')<>?")?
           .exists(params![id.to_string(), a.explanation])? {
        result["explanation_edited"] = json!(true);
    }
    Ok(result)
}
pub fn schedule(db: &Connection, book: Option<Uuid>, limit: usize) -> Result<Value> {
    let mut stmt=db.prepare("SELECT a.id,a.topic,a.book,s.total,s.earned,s.streak,s.due,
        CASE WHEN h.archived OR h.rev!=a.rev OR h.book!=a.book THEN 'check_source'
             WHEN a.requires IS NOT NULL AND coalesce(p.streak,0)<2 THEN 'locked'
             WHEN s.due IS NULL THEN 'practice' WHEN s.due<=unixepoch() THEN 'review' ELSE 'scheduled' END AS step,
        json_extract(a.data,'$.exercise.kind')
        FROM activities a JOIN heads h ON a.source=h.id JOIN heads b ON b.id=a.book AND NOT b.archived
        LEFT JOIN skills s ON s.book=a.book AND s.topic=a.topic
        LEFT JOIN skills p ON p.book=a.book AND p.topic=a.requires
        WHERE (?1 IS NULL OR a.book=?1)
        ORDER BY CASE step WHEN 'review' THEN 0 WHEN 'practice' THEN 1 WHEN 'check_source' THEN 2 WHEN 'scheduled' THEN 3 ELSE 4 END,s.due,a.rowid LIMIT ?2")?;
    let rows=stmt.query_map(params![book.map(|v|v.to_string()),limit],|r|Ok(json!({
        "id":r.get::<_,String>(0)?,"topic":r.get::<_,String>(1)?,"book":r.get::<_,String>(2)?,
        "attempts":r.get::<_,Option<i64>>(3)?.unwrap_or(0),"earned":r.get::<_,Option<i64>>(4)?.unwrap_or(0),
        "streak":r.get::<_,Option<i64>>(5)?.unwrap_or(0),"due":r.get::<_,Option<i64>>(6)?,"step":r.get::<_,String>(7)?,"kind":r.get::<_,String>(8)?
    })))?;
    Ok(Value::Array(rows.collect::<rusqlite::Result<_>>()?))
}
