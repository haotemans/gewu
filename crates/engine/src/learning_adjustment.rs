//! An optional offline change to the next recommendation, not to scoring.
use super::*;
use library::{CourseRevision, LearningGoal};

const REASON: &str = "repair_before_diagnose";

/// Consider only independent unlocked work. An unsatisfied prerequisite
/// still blocks a topic; the versioned graph and exercise IDs do not change.
fn choice(path: &Value) -> Result<Option<Value>> {
    let before = &path["next"];
    let steps = path["steps"].as_array().ok_or("missing learning steps")?;
    if before["reason"] != "diagnose" || steps.iter().any(|s| s["reason"] == "check_source") {
        return Ok(None);
    }
    let Some(step) = steps
        .iter()
        .filter(|s| {
            matches!(s["reason"].as_str(), Some("retry" | "remediate"))
                && s["activity"].is_string()
                && s["blocked_by"].as_array().is_some_and(Vec::is_empty)
                && s["unresolved_event"].is_string()
        })
        .min_by_key(|s| s["reason"] != "remediate")
    else {
        return Ok(None);
    };
    Ok(Some(json!({
        "before": before,
        "after":{"topic":step["topic"],"activity":step["activity"],"reason":step["reason"]},
        "reason":REASON,
        "evidence":step["evidence"],
        "unresolved_event":step["unresolved_event"],
        "path_digest":digest(&serde_json::to_vec(path)?)
    })))
}

fn approval_digest(book: Uuid, revision: Uuid, goal: &str, adjustment: &Value) -> Result<String> {
    Ok(digest(&serde_json::to_vec(&(
        "gewu/learning-adjustment/v1",
        book,
        revision,
        goal,
        adjustment,
    ))?))
}

fn stored(db: &Connection, book: Uuid, revision: Uuid) -> Result<Option<Value>> {
    let value = db
        .query_row(
            "SELECT json_extract(config,'$.basis.adjustment') FROM settings
         WHERE scope=? AND json_extract(config,'$.reason')='adjustment'",
            [format!("learning-plan-version:{book}:{revision}")],
            |r| r.get::<_, Option<String>>(0),
        )
        .optional()?
        .flatten();
    Ok(value
        .map(|value| serde_json::from_str(&value))
        .transpose()?)
}

pub(super) fn has_adjustment(db: &Connection, book: Uuid, state: &LearningGoal) -> Result<bool> {
    Ok(match state.revision {
        Some(revision) => stored(db, book, revision)?.is_some(),
        None => false,
    })
}

pub(super) fn preview(db: &Connection, book: Uuid) -> Result<Value> {
    let state = library::learning_goal(db, book)?;
    let (status, adjustment) = if let (Some(revision), Some(goal)) =
        (state.revision, state.goal.as_deref())
        && let Some(change) = choice(&adaptive::learning_path(db, book, goal)?)?
    {
        if stored(db, book, revision)?.as_ref() == Some(&change) {
            ("already_applied", None)
        } else {
            (
                "available",
                Some(
                    json!({"digest":approval_digest(book, revision, goal, &change)?,"change":change}),
                ),
            )
        }
    } else {
        ("unavailable", None)
    };
    Ok(
        json!({"book":book,"revision":state.revision,"goal":state.goal,"status":status,"adjustment":adjustment}),
    )
}

pub(super) fn apply(
    db: &Connection,
    key: Uuid,
    book: Uuid,
    expected: Uuid,
    approved: &str,
) -> Result<Value> {
    let current = library::learning_goal(db, book)?;
    let goal = current
        .goal
        .as_deref()
        .ok_or("active learning goal required")?;
    if current.revision != Some(expected) {
        return Err("stale learning goal".into());
    }
    let path = adaptive::learning_path(db, book, goal)?;
    let change = choice(&path)?.ok_or("no current learning adjustment")?;
    if stored(db, book, expected)?.as_ref() == Some(&change) {
        return Err("learning adjustment already applied".into());
    }
    if approval_digest(book, expected, goal, &change)? != approved {
        return Err("learning evidence changed; compare the updated recommendation".into());
    }
    let goal = Some(goal.to_owned());
    library::record_course_plan(
        db,
        key,
        book,
        current,
        CourseRevision {
            goal,
            reason: "adjustment",
            restored_from: None,
            basis: Some(json!({
                "ready":path["ready"],"step_count":path["steps"].as_array().map_or(0, Vec::len),
                "next":change["after"],"evidence":change["evidence"],
                "unresolved_event":change["unresolved_event"],"adjustment":change
            })),
        },
    )
}

pub(super) fn current_path(db: &Connection, book: Uuid, goal: &str) -> Result<Value> {
    let mut path = adaptive::learning_path(db, book, goal)?;
    // Avoid hashing the path on ordinary reads, including pre-adjustment
    // databases. Only an approved active revision for this goal can override.
    let approved = db
        .query_row(
            "SELECT json_extract(v.config,'$.basis.adjustment')
         FROM settings g JOIN settings v
           ON v.scope=?1||json_extract(g.config,'$.revision')
         WHERE g.scope=?2 AND json_extract(g.config,'$.goal')=?3
           AND json_extract(v.config,'$.reason')='adjustment'",
            params![
                format!("learning-plan-version:{book}:"),
                format!("learning-goal:{book}"),
                goal
            ],
            |r| r.get::<_, Option<String>>(0),
        )
        .optional()?
        .flatten();
    if let Some(value) = approved
        && let Some(change) = choice(&path)?
        && let Ok(stored) = serde_json::from_str::<Value>(&value)
        && stored == change
    {
        path["next"] = change["after"].clone();
    }
    Ok(path)
}
