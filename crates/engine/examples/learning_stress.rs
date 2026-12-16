//! Opt-in, offline measurement of imported Progress scores and local Studio attempts.
//! Never accepts a user database, source file, endpoint, or credentials.
use gewu_engine::{
    Change, Command, Content, Engine, Query, Request, Result, Uuid,
    adaptive::{Activity, Exercise},
};
use gewu_progress::{Attempt, History, Summary};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::time::Instant;

const MAX: u64 = 1_000_000;
const LARGE: u64 = 10_000;
const BATCH: u64 = 1024;
const TOPIC: &str = "先修";
const GOAL: &str = "学习目标";
const USAGE: &str = "learning_stress [--events 1..1000000] [--studio-events 4..1000000] [--seed U64] [--allow-large]";

struct Options {
    events: u64,
    studio: u64,
    seed: u64,
}

impl Options {
    fn parse(args: impl IntoIterator<Item = String>) -> Result<Option<Self>> {
        let mut args = args.into_iter();
        let mut result = Self {
            events: 1000,
            studio: 4,
            seed: 20261216,
        };
        let mut allow_large = false;
        while let Some(arg) = args.next() {
            match arg.as_str() {
                "-h" | "--help" => return Ok(None),
                "--events" => result.events = args.next().ok_or(USAGE)?.parse()?,
                "--studio-events" => result.studio = args.next().ok_or(USAGE)?.parse()?,
                "--seed" => result.seed = args.next().ok_or(USAGE)?.parse()?,
                "--allow-large" => allow_large = true,
                _ => return Err(USAGE.into()),
            }
        }
        if !(1..=MAX).contains(&result.events) || !(4..=MAX).contains(&result.studio) {
            return Err(USAGE.into());
        }
        if !allow_large && result.events.max(result.studio) > LARGE {
            return Err("more than 10,000 events in either lane requires --allow-large".into());
        }
        Ok(Some(result))
    }
}

// SplitMix64's integer permutation spreads SQLite insert keys without needing RNG state.
// Unique ordinals within a seed, including across fixture books, scores and commands.
fn mix(mut x: u64) -> u64 {
    x = (x ^ (x >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    x = (x ^ (x >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    x ^ (x >> 31)
}

fn id(seed: u64, n: u64) -> Uuid {
    Uuid::from_u128((u128::from(seed) << 64) | u128::from(mix(n ^ seed)))
}

fn run(engine: &mut Engine, request: Uuid, command: Command) -> Result<Value> {
    engine.run(Request { request, command })
}

fn setup(engine: &mut Engine, seed: u64, offset: u64) -> Result<[Uuid; 3]> {
    let book = id(seed, offset);
    let note = id(seed, offset + 1);
    run(
        engine,
        book,
        Command::Apply {
            change: Change::Create {
                id: book,
                book,
                title: "离线压力样本".into(),
                content: Content::Book,
            },
        },
    )?;
    engine.import(note, note, book, "样本.md".into(), b"x+0=x")?;
    let first = id(seed, offset + 2);
    let goal = id(seed, offset + 3);
    for (request, topic, requires) in [(first, TOPIC, None), (goal, GOAL, Some(TOPIC))] {
        let result = run(
            engine,
            request,
            Command::CreateActivity {
                activity: Activity {
                    source: note,
                    rev: 1,
                    topic: topic.into(),
                    requires: requires.map(str::to_owned),
                    prompt: "x+0=?".into(),
                    explanation: "synthetic additive identity".into(),
                    exercise: Exercise::Fill {
                        accepted: vec!["x".into()],
                    },
                },
            },
        )?;
        assert_eq!(result["id"], json!(request));
    }
    Ok([book, first, goal])
}

fn plan(engine: &Engine, book: Uuid) -> Result<Value> {
    engine.query(Query::LearningPath {
        book,
        goal: GOAL.into(),
    })
}

fn ms(time: Instant) -> f64 {
    time.elapsed().as_secs_f64() * 1000.
}

fn scores(
    h: &mut History,
    o: &Options,
    books: [Uuid; 2],
    mut digest: Option<&mut Sha256>,
) -> Result<([u64; 2], [u64; 2])> {
    let mut count = [0; 2];
    let mut earned = [0; 2];
    for start in (0..o.events).step_by(BATCH as usize) {
        let mut batch = [Vec::new(), Vec::new()];
        for i in start..(start + BATCH).min(o.events) {
            let lane = usize::from(i % 4 == 3);
            let key = id(o.seed, 100 + i);
            let correct = !mix(i.wrapping_add(o.seed)).is_multiple_of(5);
            if let Some(sha) = digest.as_deref_mut() {
                sha.update(books[lane].as_bytes());
                sha.update(key.as_bytes());
                sha.update([u8::from(correct)]);
            }
            count[lane] += 1;
            earned[lane] += u64::from(correct);
            batch[lane].push(Attempt {
                id: key.to_string(),
                earned: u32::from(correct),
                possible: 1,
            });
        }
        for (book, items) in books.into_iter().zip(&batch) {
            if !items.is_empty() {
                h.merge(book, items)?;
            }
        }
    }
    Ok((count, earned))
}

fn verify_totals(h: &History, books: [Uuid; 2], count: [u64; 2], earned: [u64; 2]) -> Result<()> {
    for lane in 0..books.len() {
        assert_eq!(
            h.summary(Some(books[lane]))?,
            Summary {
                attempts: count[lane],
                earned: earned[lane],
                possible: count[lane],
            }
        );
    }
    assert_eq!(
        h.summary(None)?,
        Summary {
            attempts: count.iter().sum(),
            earned: earned.iter().sum(),
            possible: count.iter().sum(),
        }
    );
    Ok(())
}

fn studio_answer(o: &Options, i: u64) -> bool {
    // Force initial remediation and final mastery. Mix the optional longer middle.
    i >= o.studio - 2 || i >= 2 && !mix(i.wrapping_add(o.seed)).is_multiple_of(5)
}

fn exercise(engine: &mut Engine, o: &Options, first: Uuid, i: u64, correct: bool) -> Result<Value> {
    run(
        engine,
        id(o.seed, 100 + MAX + i),
        Command::Submit {
            activity: first,
            reply: json!(if correct { "x" } else { "incorrect" }),
        },
    )
}

fn main() -> Result<()> {
    let Some(o) = Options::parse(std::env::args().skip(1))? else {
        println!("{USAGE}");
        return Ok(());
    };
    let dir = tempfile::tempdir()?;
    let db = dir.path().join("fixture.sqlite");
    let mut engine = Engine::open(&db)?;
    let [book, first, goal] = setup(&mut engine, o.seed, 0)?;
    let [other, other_first, _] = setup(&mut engine, o.seed, 10)?;
    let books = [book, other];

    let mut digest = Sha256::new();
    let mut history = History::open(&db)?;
    let time = Instant::now();
    let (mut count, mut earned) = scores(&mut history, &o, books, Some(&mut digest))?;
    let import_ms = ms(time);
    verify_totals(&history, books, count, earned)?;
    // Replay in the same deterministic order. Both passes generate and hash the same fixture.
    let time = Instant::now();
    let mut check_digest = Sha256::new();
    scores(&mut history, &o, books, Some(&mut check_digest))?;
    let replay_ms = ms(time);
    let progress_digest = digest.finalize_reset();
    assert_eq!(check_digest.finalize(), progress_digest);
    digest.update(b"GEWU-learning-stress-v1");
    digest.update(o.seed.to_be_bytes());
    digest.update(o.events.to_be_bytes());
    digest.update(o.studio.to_be_bytes());
    digest.update(progress_digest);
    verify_totals(&history, books, count, earned)?;
    drop(history);

    let time = Instant::now();
    let initial = plan(&engine, book)?;
    let first_recommendation_ms = ms(time);
    assert_eq!(
        initial["next"],
        json!({"activity":first,"topic":TOPIC,"reason":"diagnose"})
    );
    assert_eq!(
        initial["steps"][0]["attempts"], 0,
        "imported score-only events must not invent Studio evidence"
    );

    let mut studio_earned = 0;
    let time = Instant::now();
    for i in 0..o.studio {
        let correct = studio_answer(&o, i);
        digest.update(id(o.seed, 100 + MAX + i).as_bytes());
        digest.update([u8::from(correct)]);
        let result = exercise(&mut engine, &o, first, i, correct)?;
        assert_eq!(result["correct"], correct);
        studio_earned += u64::from(correct);
        if i == 1 {
            assert_eq!(
                plan(&engine, book)?["next"],
                json!({"activity":first,"topic":TOPIC,"reason":"remediate"})
            );
        }
    }
    let studio_submit_ms = ms(time);
    let time = Instant::now();
    let final_plan = plan(&engine, book)?;
    let next_recommendation_ms = ms(time);
    assert_eq!(
        final_plan["next"],
        json!({"activity":goal,"topic":GOAL,"reason":"diagnose"})
    );
    assert_eq!(final_plan["steps"][0]["attempts"], o.studio);
    assert_eq!(final_plan["steps"][0]["earned"], studio_earned);
    count[0] += o.studio;
    earned[0] += studio_earned;
    let cursor = engine.event_cursor()?;
    drop(engine);

    let time = Instant::now();
    let history = History::open(&db)?;
    let mut engine = Engine::open(&db)?;
    let reopen_ms = ms(time);
    let time = Instant::now();
    verify_totals(&history, books, count, earned)?;
    assert_eq!(plan(&engine, book)?, final_plan);
    let untouched = plan(&engine, other)?;
    assert_eq!(untouched["steps"][0]["attempts"], 0);
    assert_eq!(
        untouched["next"],
        json!({"activity":other_first,"topic":TOPIC,"reason":"diagnose"})
    );
    let reopen_verify_ms = ms(time);

    // Reuse every request key across the close/open boundary. Changing the answer
    // for an existing key must fail rather than overwrite the prior grade.
    let time = Instant::now();
    for i in 0..o.studio {
        let correct = studio_answer(&o, i);
        assert_eq!(
            exercise(&mut engine, &o, first, i, correct)?["correct"],
            correct
        );
    }
    let studio_replay_ms = ms(time);
    assert!(exercise(&mut engine, &o, first, 0, true).is_err());
    assert_eq!(engine.event_cursor()?, cursor);
    assert_eq!(plan(&engine, book)?, final_plan);
    verify_totals(&history, books, count, earned)?;
    assert_eq!(
        engine.query(Query::Progress { book: Some(book) })?,
        json!({"attempts":count[0],"earned":earned[0],"possible":count[0],"review":[]})
    );

    // Drop both connections before sizing the checkpointed main database.
    drop(engine);
    drop(history);
    println!(
        "{}",
        serde_json::to_string_pretty(&json!({
            "seed":o.seed,"fixture_sha256":format!("{:x}",digest.finalize()),
            "progress_score_only_events":o.events,"studio_graded_events":o.studio,
            "progress_batch_max":BATCH,"book_attempts":count,"book_earned":earned,
            "database_bytes":std::fs::metadata(&db)?.len(),
            "os":std::env::consts::OS,"arch":std::env::consts::ARCH,
            "debug_assertions":cfg!(debug_assertions),
            "elapsed_ms":{
                "progress_generate_import":import_ms,"progress_generate_replay":replay_ms,
                "first_studio_recommendation":first_recommendation_ms,
                "studio_submit_including_remediation_check":studio_submit_ms,
                "next_studio_recommendation":next_recommendation_ms,
                "reopen_both_handles":reopen_ms,"reopened_scope_and_total_queries":reopen_verify_ms,
                "reopened_studio_replay":studio_replay_ms
            }
        }))?
    );
    Ok(())
}
