use gewu_engine::{Engine, Result};
use serde_json::{Value, json};

fn experiment(engine: &Engine, coefficients: Value, experiment: Value) -> Result<Value> {
    engine.query(serde_json::from_value(json!({
        "op":"math_experiment","coefficients":coefficients,"experiment":experiment
    }))?)
}

#[test]
fn moving_tangent_does_not_change_the_curve_or_record_a_score() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let engine = Engine::open(dir.path().join("offline.db"))?;
    let cursor = engine.event_cursor()?;
    let tangent = |coefficients: Value, at: i32| {
        experiment(
            &engine,
            coefficients,
            json!({"kind":"tangent","at":at,"min":-1,"max":3,"steps":4}),
        )
    };
    let c = json!([1, -2, 3]);
    let t = tangent(c.clone(), 1)?;
    assert_eq!(t["slope"], 4.0);
    assert_eq!(t["point"], json!([1.0, 2.0]));
    assert_eq!(t["line"], json!([[-1.0, -6.0], [3.0, 10.0]]));
    let moved = tangent(c.clone(), 0)?;
    assert_eq!(moved["slope"], -2.0);
    let plot = engine.query(serde_json::from_value(json!({
        "op":"plot","coefficients":c,"min":-1,"max":3,"steps":4
    }))?)?;
    assert_eq!(moved["curve"], plot);
    assert_eq!(t["curve"], plot);
    assert_eq!(tangent(json!([7]), -1)?["slope"], 0.0);
    assert_eq!(cursor, engine.event_cursor()?);
    Ok(())
}

#[test]
fn signed_area_converges_and_stays_stable_on_translated_intervals() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let engine = Engine::open(dir.path().join("offline.db"))?;
    let area = |c: Value, min: f64, max: f64, steps: usize| {
        experiment(
            &engine,
            c,
            json!({"kind":"integral","min":min,"max":max,"steps":steps}),
        )
    };
    let coarse = area(json!([0, 0, 1]), 0.0, 3.0, 3)?;
    assert_eq!(coarse["integral"], 9.0);
    assert_eq!(coarse["trapezoids"], 9.5);
    assert_eq!(coarse["absolute_error"], 0.5);
    let finer = area(json!([0, 0, 1]), 0.0, 3.0, 6)?;
    assert_eq!(finer["absolute_error"], 0.125);
    assert_eq!(area(json!([-1, 0, 1]), -1.0, 2.0, 3)?["integral"], 0.0);
    assert_eq!(area(json!([-7]), 1e12, 1e12 + 1.0, 4)?["integral"], -7.0);
    assert_eq!(
        area(json!([0, 1]), 1e12, 1e12 + 1.0, 4)?["integral"],
        1e12 + 0.5
    );
    Ok(())
}

#[test]
fn approach_samples_straddle_the_target_without_hitting_it() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let engine = Engine::open(dir.path().join("offline.db"))?;
    let result = experiment(
        &engine,
        json!([0, 0, 1]),
        json!({
            "kind":"limit","at":2,"radius":1,"steps":3
        }),
    )?;
    assert_eq!(result["point"], json!([2.0, 4.0]));
    assert_eq!(
        result["pairs"],
        json!([
            [[1.0, 1.0], [3.0, 9.0]],
            [[1.5, 2.25], [2.5, 6.25]],
            [[1.75, 3.0625], [2.25, 5.0625]]
        ])
    );
    Ok(())
}

#[test]
fn invalid_experiments_reject_untrusted_content_and_unrepresentable_samples() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let engine = Engine::open(dir.path().join("offline.db"))?;
    let before = engine.event_cursor()?;
    for bad in [
        json!({"kind":"eval","code":"x*x"}),
        json!({"kind":"limit","at":0,"radius":1,"steps":3,"code":"x*x"}),
        json!({"kind":"limit","at":1e30,"radius":1,"steps":1}),
        json!({"kind":"limit","at":0,"radius":0,"steps":1}),
        json!({"kind":"limit","at":0,"radius":1,"steps":33}),
        json!({"kind":"tangent","min":0,"max":1,"at":2,"steps":2}),
        json!({"kind":"integral","min":0,"max":1,"steps":1001}),
        json!({"kind":"integral","min":1,"max":1,"steps":3}),
        json!({"kind":"integral","min":-1e308,"max":1e308,"steps":3}),
        json!({"kind":"integral","min":0,"max":1e200,"steps":2}),
    ] {
        assert!(
            experiment(&engine, json!([0, 0, 1]), bad.clone()).is_err(),
            "{bad}"
        );
    }
    for c in [json!([]), json!(vec![0; 17]), json!([1e308, 1e308])] {
        assert!(
            experiment(
                &engine,
                c,
                json!({"kind":"integral","min":0,"max":2,"steps":4})
            )
            .is_err()
        );
    }
    assert_eq!(engine.event_cursor()?, before);
    Ok(())
}
