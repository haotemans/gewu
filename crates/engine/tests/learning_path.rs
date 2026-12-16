use gewu_engine::adaptive::{self, Activity, Exercise};
use gewu_engine::{Change, Command, Content, Engine, Query, Request, Result, Uuid};
use serde_json::{Value, json};

fn run(e: &mut Engine, command: Command) -> Result<Value> {
    e.run(Request {
        request: Uuid::new_v4(),
        command,
    })
}

fn notebook(e: &mut Engine) -> Result<(Uuid, Uuid)> {
    let book = Uuid::new_v4();
    let source = Uuid::new_v4();
    for (id, content) in [
        (book, Content::Book),
        (
            source,
            Content::Note {
                text: "x + 0 = x".into(),
            },
        ),
    ] {
        run(
            e,
            Command::Apply {
                change: Change::Create {
                    id,
                    book,
                    title: "课程".into(),
                    content,
                },
            },
        )?;
    }
    Ok((book, source))
}

fn question(e: &mut Engine, source: Uuid, topic: &str, parent: Option<&str>) -> Result<Uuid> {
    let q = run(
        e,
        Command::CreateActivity {
            activity: Activity {
                source,
                rev: 1,
                topic: topic.into(),
                requires: parent.map(String::from),
                prompt: "x + 0 = ?".into(),
                explanation: "additive identity".into(),
                exercise: Exercise::Fill {
                    accepted: vec!["x".into()],
                },
            },
        },
    )?;
    Ok(serde_json::from_value(q["id"].clone())?)
}

fn answer(e: &mut Engine, activity: Uuid, correct: bool) -> Result<Uuid> {
    let key = Uuid::new_v4();
    let attempt = || Request {
        request: key,
        command: Command::Submit {
            activity,
            reply: json!(if correct { "x" } else { "wrong" }),
        },
    };
    let result = e.run(attempt())?;
    assert_eq!(result["correct"], correct);
    assert_eq!(e.run(attempt())?, result);
    Ok(key)
}

fn path(e: &Engine, book: Uuid, goal: &str) -> Result<Value> {
    let q = serde_json::from_value(json!({"op":"learning_path","book":book,"goal":goal}))?;
    e.query(q)
}

#[test]
fn goal_tracks_mistakes_prerequisites_and_recovery_across_restart() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let db = dir.path().join("offline.db");
    let mut e = Engine::open(&db)?;
    let (book, source) = notebook(&mut e)?;
    let a = question(&mut e, source, "极限", None)?;
    let b = question(&mut e, source, "连续", Some("极限"))?;
    let c = question(&mut e, source, "导数", Some("连续"))?;
    let (other, other_source) = notebook(&mut e)?;
    question(&mut e, other_source, "极限", None)?;
    let cursor = e.event_cursor()?;
    let start = path(&e, book, "导数")?;
    assert_eq!(start["steps"].as_array().unwrap().len(), 3);
    assert_eq!(
        start["next"],
        json!({"activity":a,"topic":"极限","reason":"diagnose"})
    );
    assert_eq!(start["steps"][1]["blocked_by"], json!(["极限"]));
    assert_eq!(start["steps"][2]["blocked_by"], json!(["连续"]));
    assert_eq!(e.event_cursor()?, cursor);
    let first = answer(&mut e, a, false)?;
    let first_path = path(&e, book, "导数")?;
    assert_eq!(first_path["next"]["reason"], "retry");
    assert_eq!(first_path["steps"][0]["attempts"], 1);
    assert_eq!(first_path["steps"][0]["success_estimate"], 1. / 3.);
    let second = answer(&mut e, a, false)?;
    let repair = path(&e, book, "导数")?;
    assert_eq!(repair["next"]["reason"], "remediate");
    assert_eq!(repair["steps"][0]["evidence"][0]["event"], json!(second));
    assert_eq!(repair["steps"][0]["evidence"][1]["event"], json!(first));
    assert!(!repair.to_string().contains("wrong"));
    assert_eq!(path(&e, other, "极限")?["steps"][0]["attempts"], 0);
    drop(e);
    let mut e = Engine::open(&db)?;
    assert_eq!(path(&e, book, "导数")?, repair);
    for (activity, next) in [(a, Some(b)), (b, Some(c)), (c, None)] {
        answer(&mut e, activity, true)?;
        assert_eq!(path(&e, book, "导数")?["next"]["reason"], "reinforce");
        answer(&mut e, activity, true)?;
        let plan = path(&e, book, "导数")?;
        if let Some(next) = next {
            assert_eq!(plan["next"]["activity"], json!(next));
            e.query(Query::Activity {
                id: next,
                reveal: false,
            })?;
        } else {
            assert_eq!(plan["ready"], true);
            assert!(plan["next"].is_null());
        }
    }
    rusqlite::Connection::open(&db)?.execute(
        "UPDATE skills SET due=0 WHERE book=? AND topic='极限'",
        [book.to_string()],
    )?;
    let due = path(&e, book, "导数")?;
    assert_eq!(due["next"]["reason"], "review");
    assert_eq!(due["ready"], false);
    assert!(!due.to_string().contains("additive identity"));
    Ok(())
}

#[test]
fn same_topic_other_questions_do_not_clear_mistakes_or_drop_parents() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let mut e = Engine::open(dir.path().join("offline.db"))?;
    let (book, source) = notebook(&mut e)?;
    let a = question(&mut e, source, "A", None)?;
    let b = question(&mut e, source, "A", None)?;
    question(&mut e, source, "B", None)?;
    question(&mut e, source, "C", Some("B"))?;
    question(&mut e, source, "C", Some("A"))?;
    let missed = answer(&mut e, a, false)?;
    answer(&mut e, b, true)?;
    answer(&mut e, b, true)?;
    let plan = path(&e, book, "C")?;
    assert_eq!(plan["steps"][2]["blocked_by"], json!(["A", "B"]));
    assert_eq!(plan["steps"][0]["unresolved_event"], json!(missed));
    assert_eq!(plan["next"]["activity"], json!(a));
    assert_eq!(plan["next"]["reason"], "retry");
    answer(&mut e, a, true)?;
    assert_eq!(path(&e, book, "C")?["steps"][2]["blocked_by"], json!(["B"]));
    Ok(())
}

#[test]
fn merged_cycles_missing_parents_and_invalid_sources_are_not_executable() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let file = dir.path().join("offline.db");
    let mut e = Engine::open(&file)?;
    let (book, source) = notebook(&mut e)?;
    let a = question(&mut e, source, "A", None)?;
    question(&mut e, source, "B", Some("A"))?;
    assert!(path(&e, book, "unknown").is_err());
    assert!(path(&e, book, "  ").is_err());
    assert!(path(&e, source, "A").is_err());
    let db = rusqlite::Connection::open(file)?;
    for (parent, reason) in [
        ("B", "cyclic prerequisite"),
        ("gone", "missing prerequisite"),
    ] {
        db.execute(
            "UPDATE activities SET requires=? WHERE id=?",
            [parent, &a.to_string()],
        )?;
        assert_eq!(path(&e, book, "B").unwrap_err().to_string(), reason);
    }
    db.execute(
        "UPDATE activities SET requires=NULL WHERE id=?",
        [a.to_string()],
    )?;
    run(
        &mut e,
        Command::Apply {
            change: Change::Edit {
                id: source,
                rev: 1,
                text: "changed".into(),
            },
        },
    )?;
    let stale = path(&e, book, "B")?;
    assert_eq!(stale["steps"][0]["reason"], "check_source");
    assert!(stale["next"].is_null());
    assert_eq!(stale["ready"], false);
    run(
        &mut e,
        Command::Apply {
            change: Change::Archive {
                id: book,
                rev: 1,
                archived: true,
            },
        },
    )?;
    assert!(path(&e, book, "B").is_err());
    Ok(())
}

// 100 isolated learner histories, each with a daily answer for 90 virtual days.
// Exercise the real Studio grader and projection in a test-only transaction;
// backdate only submission timestamps. The last answer and due date are current.
#[test]
fn replay_100_learners_for_90_days() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let file = dir.path().join("cohort.db");
    let mut engine = Engine::open(&file)?;
    let mut db = rusqlite::Connection::open(&file)?;
    let today: i64 = db.query_row("SELECT unixepoch()", [], |r| r.get(0))?;
    for learner in 0..100 {
        let (book, source) = notebook(&mut engine)?;
        let id = question(&mut engine, source, "函数", None)?;
        let tx = db.transaction()?;
        let mut earned = 0;
        for day in 0..90 {
            let key = Uuid::from_u128((1 + learner * 90 + day) as u128);
            let correct = match day {
                88 => learner % 4 >= 2,
                89 => learner % 2 == 1,
                _ => (learner * 31 + day * 7) % 13 >= 4,
            };
            earned += i64::from(correct);
            let reply = json!(if correct { "x" } else { "miss" });
            let grade = adaptive::submit(&tx, key, id, reply)?;
            assert_eq!(grade["correct"], correct);
            let time = today - (89 - day) * 86_400;
            tx.execute(
                "UPDATE skills_log SET created=? WHERE id=?",
                rusqlite::params![time * 1000, key.to_string()],
            )?;
            tx.execute(
                "UPDATE responses SET created=? WHERE id=?",
                rusqlite::params![time, key.to_string()],
            )?;
        }
        tx.commit()?;
        let plan = path(&engine, book, "函数")?;
        let topic = &plan["steps"][0];
        assert_eq!(topic["attempts"], 90);
        assert_eq!(topic["earned"], earned);
        assert_eq!(
            topic["reason"],
            ["remediate", "reinforce", "retry", "ready"][learner as usize % 4]
        );
        assert_eq!(plan["ready"], learner % 4 == 3);
        assert_eq!(
            topic["evidence"][0]["event"],
            json!(Uuid::from_u128((learner * 90 + 90) as u128))
        );
    }
    Ok(())
}

#[test]
fn learning_goal_is_scoped_revision_checked_and_independent_of_settings() -> Result<()> {
    use Command::*;
    let dir = tempfile::tempdir()?;
    let db = dir.path().join("goals.db");
    let mut e = Engine::open(&db)?;
    let (book, source) = notebook(&mut e)?;
    let (other, other_source) = notebook(&mut e)?;
    let activity = question(&mut e, source, "极限", None)?;
    question(&mut e, source, "导数", Some("极限"))?;
    question(&mut e, other_source, "另一门课", None)?;
    let initial = json!({"book":book,"revision":null,"goal":null});
    assert_eq!(e.query(Query::LearningGoal { book })?, initial);
    let id = Uuid::new_v4();
    let first = || Request {
        request: id,
        command: SetLearningGoal {
            book,
            goal: "导数".into(),
            expected: None,
        },
    };
    let receipt = e.run(first())?;
    assert!(!receipt.to_string().contains("导数"));
    let cursor = e.event_cursor()?;
    assert_eq!(receipt, e.run(first())?);
    assert_eq!(e.event_cursor()?, cursor);
    assert_eq!(
        e.query(Query::LearningGoal { book: other })?["goal"],
        Value::Null
    );
    assert!(
        run(
            &mut e,
            SetLearningGoal {
                book,
                goal: "另一门课".into(),
                expected: Some(id)
            }
        )
        .is_err()
    );
    assert!(
        run(
            &mut e,
            SetLearningGoal {
                book,
                goal: "极限".into(),
                expected: None
            }
        )
        .is_err()
    );
    assert_eq!(e.event_cursor()?, cursor);
    let config = gewu_engine::Settings {
        daily_reviews: 7,
        ..Default::default()
    };
    run(&mut e, Configure { book: None, config })?;
    assert_eq!(
        e.query(Query::Settings { book: Some(book) })?["daily_reviews"],
        7
    );
    run(
        &mut e,
        Configure {
            book: Some(book),
            config: Default::default(),
        },
    )?;
    answer(&mut e, activity, false)?;
    drop(e);
    let mut e = Engine::open(&db)?;
    let saved = e.query(Query::LearningGoal { book })?;
    assert_eq!(saved, json!({"book":book,"goal":"导数","revision":id}));
    assert_eq!(
        path(&e, book, saved["goal"].as_str().unwrap())?["next"]["reason"],
        "retry"
    );
    let mut other_window = Engine::open(&db)?;
    let changed = run(
        &mut e,
        SetLearningGoal {
            book,
            goal: "极限".into(),
            expected: Some(id),
        },
    )?;
    assert!(run(&mut other_window, ClearLearningGoal { book, expected: id }).is_err());
    let cleared = run(
        &mut e,
        ClearLearningGoal {
            book,
            expected: serde_json::from_value(changed["revision"].clone())?,
        },
    )?;
    assert!(
        run(
            &mut other_window,
            SetLearningGoal {
                book,
                goal: "极限".into(),
                expected: None
            }
        )
        .is_err()
    );
    assert_eq!(receipt, other_window.run(first())?);
    assert_eq!(
        e.query(Query::LearningGoal { book })?,
        json!({"book":book,"goal":null,"revision":cleared["revision"]})
    );
    run(
        &mut e,
        Apply {
            change: Change::Edit {
                id: source,
                rev: 1,
                text: "修订".into(),
            },
        },
    )?;
    assert!(
        run(
            &mut e,
            SetLearningGoal {
                book,
                goal: "极限".into(),
                expected: serde_json::from_value(cleared["revision"].clone())?
            }
        )
        .is_err()
    );
    run(
        &mut e,
        Apply {
            change: Change::Archive {
                id: book,
                rev: 1,
                archived: true,
            },
        },
    )?;
    assert!(e.query(Query::LearningGoal { book }).is_err());
    Ok(())
}

#[test]
fn goal_snapshot_merge_propagates_clear_but_rejects_forks() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let a = dir.path().join("a.db");
    let b = dir.path().join("b.db");
    let mut first = Engine::open(&a)?;
    let (book, source) = notebook(&mut first)?;
    question(&mut first, source, "甲", None)?;
    question(&mut first, source, "乙", None)?;
    let set = |name: &str, expected| Command::SetLearningGoal {
        book,
        goal: name.into(),
        expected,
    };
    let one = run(&mut first, set("甲", None))?;
    let id = serde_json::from_value(one["revision"].clone())?;
    let merge = || gewu_storage::replica::merge(&mut gewu_storage::open(&b)?, &a);
    assert_eq!(merge()?["state"], "merged");
    let mut second = Engine::open(&b)?;
    assert_eq!(second.query(Query::LearningGoal { book })?["goal"], "甲");
    let history = || Query::LearningPlanHistory { book, before: None };
    assert_eq!(second.query(history())?, first.query(history())?);
    assert_eq!(second.query(history())?["items"][0]["goal"], "甲");
    let cleared = run(
        &mut first,
        Command::ClearLearningGoal { book, expected: id },
    )?;
    assert_eq!(merge()?["state"], "merged");
    assert_eq!(
        second.query(Query::LearningGoal { book })?["goal"],
        Value::Null
    );
    let revision = Some(serde_json::from_value(cleared["revision"].clone())?);
    run(&mut first, set("乙", revision))?;
    run(&mut second, set("甲", revision))?;
    assert_eq!(merge()?["state"], "conflict");
    assert_eq!(
        second.query(history())?["items"].as_array().unwrap().len(),
        3
    );
    assert_eq!(second.query(history())?["items"][0]["goal"], "甲");
    assert_eq!(second.query(Query::LearningGoal { book })?["goal"], "甲");
    assert_eq!(first.query(Query::LearningGoal { book })?["goal"], "乙");
    Ok(())
}

#[test]
fn learning_plan_history_is_paged_and_legacy_goals_are_not_invented() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let db = dir.path().join("plans.db");
    let mut e = Engine::open(&db)?;
    let (book, source) = notebook(&mut e)?;
    question(&mut e, source, "积分", None)?;
    let mut expected = None;
    let mut versions = Vec::new();
    for _ in 0..22 {
        let r = run(
            &mut e,
            Command::SetLearningGoal {
                book,
                goal: "积分".into(),
                expected,
            },
        )?;
        let id: Uuid = serde_json::from_value(r["revision"].clone())?;
        versions.push(id);
        expected = Some(id);
    }
    let history = |before| e.query(Query::LearningPlanHistory { book, before });
    let page = history(None)?;
    assert_eq!(page["items"].as_array().unwrap().len(), 20);
    assert_eq!(page["items"][0]["revision"], json!(versions[21]));
    assert_eq!(page["items"][19]["revision"], json!(versions[2]));
    let tail = history(page["before"].as_i64())?;
    assert_eq!(tail["items"].as_array().unwrap().len(), 2);
    assert_eq!(tail["items"][0]["revision"], json!(versions[1]));
    assert_eq!(tail["items"][1]["revision"], json!(versions[0]));
    assert_eq!(tail["before"], Value::Null);
    // Emulate a pre-history selection, where only the IDs were in the event
    // and current preferences. History cannot infer a topic for such events.
    let raw = rusqlite::Connection::open(&db)?;
    raw.execute(
        "DELETE FROM settings WHERE scope LIKE 'learning-plan-version:%'",
        [],
    )?;
    raw.execute(
        "DELETE FROM preference_changes WHERE scope LIKE 'learning-plan-version:%'",
        [],
    )?;
    assert_eq!(history(None)?["items"], json!([]));
    assert_eq!(e.query(Query::LearningGoal { book })?["goal"], "积分");
    let before = e.event_cursor()?;
    assert!(
        run(
            &mut e,
            Command::RestoreLearningPlan {
                book,
                expected: versions[21],
                revision: versions[0],
            }
        )
        .is_err()
    );
    assert_eq!(e.event_cursor()?, before);
    let cleared = run(
        &mut e,
        Command::ClearLearningGoal {
            book,
            expected: versions[21],
        },
    )?;
    let clear: Uuid = serde_json::from_value(cleared["revision"].clone())?;
    let next = run(
        &mut e,
        Command::SetLearningGoal {
            book,
            goal: "积分".into(),
            expected: Some(clear),
        },
    )?;
    let current: Uuid = serde_json::from_value(next["revision"].clone())?;
    run(
        &mut e,
        Command::RestoreLearningPlan {
            book,
            expected: current,
            revision: clear,
        },
    )?;
    let latest = e.query(Query::LearningPlanHistory { book, before: None })?;
    assert_eq!(latest["items"][0]["goal"], Value::Null);
    assert_eq!(latest["items"][0]["restored_from"], json!(clear));
    Ok(())
}

#[test]
fn adjustment_compares_evidence_then_reorders_once_and_can_revert() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let db = dir.path().join("adaptive.sqlite");
    let mut e = Engine::open(&db)?;
    let (book, source) = notebook(&mut e)?;
    let (other, _) = notebook(&mut e)?;
    let a = question(&mut e, source, "A", None)?;
    let b = question(&mut e, source, "B", None)?;
    question(&mut e, source, "G", Some("A"))?;
    question(&mut e, source, "G", Some("B"))?;
    let base = Uuid::new_v4();
    e.run(Request {
        request: base,
        command: Command::SetLearningGoal {
            book,
            goal: "G".into(),
            expected: None,
        },
    })?;
    let read = |e: &Engine| e.query(Query::LearningAdjustmentPreview { book });
    assert!(read(&e)?["adjustment"].is_null());
    assert!(e.query(Query::LearningAdjustmentPreview { book: other })?["adjustment"].is_null());
    answer(&mut e, b, false)?;
    let old = read(&e)?;
    let missed = answer(&mut e, b, false)?;
    assert_eq!(path(&e, book, "G")?["next"]["activity"], json!(a));
    let suggest = read(&e)?;
    assert_eq!(suggest["revision"], json!(base));
    let change = &suggest["adjustment"]["change"];
    assert_eq!(change["before"]["activity"], json!(a));
    assert_eq!(
        change["after"],
        json!({"topic":"B","activity":b,"reason":"remediate"})
    );
    assert_eq!(change["unresolved_event"], json!(missed));
    let digest = suggest["adjustment"]["digest"].as_str().unwrap().to_owned();
    let snapshot = e.query(Query::Progress { book: Some(book) })?;
    let request = |id, expected, stamp: String| Request {
        request: id,
        command: Command::ApplyLearningAdjustment {
            book,
            expected,
            digest: stamp,
        },
    };
    assert!(
        e.run(request(
            Uuid::new_v4(),
            base,
            old["adjustment"]["digest"].as_str().unwrap().into()
        ))
        .is_err()
    );
    assert!(
        e.run(request(Uuid::new_v4(), base, "wrong".into()))
            .is_err()
    );

    let (client1, client2) = (Engine::open(&db)?, Engine::open(&db)?);
    let start = std::sync::Barrier::new(2);
    let race = |mut client: Engine, id| -> Result<Value> {
        start.wait();
        client.run(request(id, base, digest.clone()))
    };
    let (left, right) = (Uuid::new_v4(), Uuid::new_v4());
    let (winner, receipt) = std::thread::scope(|scope| -> Result<_> {
        let launch_left = || race(client1, left);
        let other_thread = scope.spawn(launch_left);
        let right_result = race(client2, right);
        let left_result = other_thread.join().unwrap();
        match (left_result, right_result) {
            (Ok(receipt), Err(_)) => Ok((left, receipt)),
            (Err(_), Ok(receipt)) => Ok((right, receipt)),
            _ => Err("exactly one concurrent adjustment is required".into()),
        }
    })?;
    drop(e);
    let mut e = Engine::open(&db)?;
    assert_eq!(e.run(request(winner, base, digest.clone()))?, receipt);
    assert!(e.run(request(Uuid::new_v4(), base, digest)).is_err());
    assert_eq!(path(&e, book, "G")?["next"]["activity"], json!(b));
    assert_eq!(path(&e, book, "A")?["next"]["activity"], json!(a));
    assert!(read(&e)?["adjustment"].is_null());
    assert_eq!(e.query(Query::Progress { book: Some(book) })?, snapshot);
    let history = e.query(Query::LearningPlanHistory { book, before: None })?;
    assert_eq!(history["items"].as_array().unwrap().len(), 2);
    assert_eq!(history["items"][0]["reason"], "adjustment");
    assert_eq!(history["items"][0]["basis"]["adjustment"], *change);

    let restored = run(
        &mut e,
        Command::RestoreLearningPlan {
            book,
            expected: winner,
            revision: base,
        },
    )?;
    assert_eq!(path(&e, book, "G")?["next"]["activity"], json!(a));
    assert_eq!(e.query(Query::Progress { book: Some(book) })?, snapshot);
    let updated = read(&e)?;
    let next_rev = Uuid::new_v4();
    e.run(request(
        next_rev,
        serde_json::from_value(restored["revision"].clone())?,
        updated["adjustment"]["digest"].as_str().unwrap().into(),
    ))?;
    answer(&mut e, b, true)?;
    assert_eq!(path(&e, book, "G")?["next"]["activity"], json!(a));
    assert!(read(&e)?["adjustment"].is_null());

    answer(&mut e, b, false)?;
    let fresh = read(&e)?;
    assert!(fresh["adjustment"].is_object());
    run(
        &mut e,
        Command::Apply {
            change: Change::Edit {
                id: source,
                rev: 1,
                text: "版本已变".into(),
            },
        },
    )?;
    assert!(
        e.run(request(
            Uuid::new_v4(),
            next_rev,
            fresh["adjustment"]["digest"].as_str().unwrap().into()
        ))
        .is_err()
    );
    assert_eq!(
        e.query(Query::LearningGoal { book })?["revision"],
        json!(next_rev)
    );
    Ok(())
}

#[test]
fn adjustment_never_suggests_blocked_even_when_branch_has_a_mistake() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let db = dir.path().join("blocked.sqlite");
    let mut e = Engine::open(&db)?;
    let (book, source) = notebook(&mut e)?;
    question(&mut e, source, "A", None)?;
    let pre = question(&mut e, source, "P", None)?;
    let b = question(&mut e, source, "B", Some("P"))?;
    question(&mut e, source, "G", Some("A"))?;
    question(&mut e, source, "G", Some("B"))?;
    run(
        &mut e,
        Command::SetLearningGoal {
            book,
            goal: "G".into(),
            expected: None,
        },
    )?;
    answer(&mut e, pre, true)?;
    answer(&mut e, pre, true)?;
    answer(&mut e, b, false)?;
    assert!(e.query(Query::LearningAdjustmentPreview { book })?["adjustment"].is_object());
    // Advance the prerequisite's review deadline without changing old attempts.
    rusqlite::Connection::open(&db)?.execute(
        "UPDATE skills SET due=unixepoch()-1 WHERE book=? AND topic='P'",
        [book.to_string()],
    )?;
    let view = path(&e, book, "G")?;
    assert_eq!(
        view["steps"]
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["topic"] == "B")
            .unwrap()["blocked_by"],
        json!(["P"])
    );
    assert!(e.query(Query::LearningAdjustmentPreview { book })?["adjustment"].is_null());
    Ok(())
}
