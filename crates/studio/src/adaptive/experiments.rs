//! Bounded, read-only polynomial experiments. No expression parser or executable payloads.
use super::{Result, Value, eval, json};
use serde::Deserialize;

#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum MathExperiment {
    Tangent {
        at: f64,
        min: f64,
        max: f64,
        steps: usize,
    },
    Integral {
        min: f64,
        max: f64,
        steps: usize,
    },
    Limit {
        at: f64,
        radius: f64,
        steps: usize,
    },
}

fn finite(x: f64) -> Result<f64> {
    if !x.is_finite() {
        return Err("non-finite experiment result".into());
    }
    Ok(x)
}

fn validate(c: &[f64]) -> Result<()> {
    if !(1..=16).contains(&c.len()) || c.iter().any(|a| !a.is_finite()) {
        return Err("expected 1 to 16 finite coefficients".into());
    }
    Ok(())
}

pub(super) fn samples(c: &[f64], min: f64, max: f64, steps: usize) -> Result<Vec<[f64; 2]>> {
    validate(c)?;
    let width = finite(max - min)?;
    if !(2..=1000).contains(&steps) || width <= 0.0 {
        return Err("invalid plot bounds".into());
    }
    let mut points = Vec::with_capacity(steps + 1);
    for i in 0..=steps {
        let x = if i == steps {
            max
        } else {
            min + width * (i as f64 / steps as f64)
        };
        if points.last().is_some_and(|p: &[f64; 2]| x <= p[0]) {
            return Err("sample spacing below floating-point precision".into());
        }
        points.push([x, eval(c, x)?]);
    }
    Ok(points)
}

impl MathExperiment {
    pub fn run(self, c: &[f64]) -> Result<Value> {
        match self {
            Self::Tangent {
                at,
                min,
                max,
                steps,
            } => {
                let curve = samples(c, min, max, steps)?;
                if !(min..=max).contains(&at) {
                    return Err("tangent point outside curve".into());
                }
                let y = eval(c, at)?;
                let mut slope = 0.0;
                for (i, a) in c.iter().enumerate().skip(1).rev() {
                    slope = finite(slope * at + i as f64 * a)?;
                }
                let line = |x: f64| finite(y + slope * (x - at));
                Ok(json!({"curve": curve, "point": [at, y], "slope": slope,
                    "line": [[min, line(min)?], [max, line(max)?]]}))
            }
            Self::Integral { min, max, steps } => {
                let curve = samples(c, min, max, steps)?;
                let mut trapezoids = 0.0;
                for edge in curve.windows(2) {
                    let [[x0, y0], [x1, y1]] = [edge[0], edge[1]];
                    trapezoids = finite(trapezoids + (x1 - x0) * (0.5 * y0 + 0.5 * y1))?;
                }
                // H_i = (max^(i+1) - min^(i+1)) / (max - min).
                // Form it without subtracting close powers. Divide *after* the sum,
                // so e.g. the exact mean of x² on [-1,2] is 3 / 3, not rounded thirds.
                let (mut power, mut h, mut mean) = (1.0, 1.0, c[0]);
                for (i, a) in c.iter().enumerate().skip(1) {
                    power = finite(power * max)?;
                    h = finite(h * min + power)?;
                    mean = finite(mean + a * (h / (i + 1) as f64))?;
                }
                let integral = finite(mean * (max - min))?;
                Ok(
                    json!({"curve": curve, "integral": integral, "trapezoids": trapezoids,
                    "absolute_error": finite((integral - trapezoids).abs())?}),
                )
            }
            Self::Limit {
                at,
                mut radius,
                steps,
            } => {
                validate(c)?;
                if !(1..=32).contains(&steps) || finite(radius)? <= 0.0 {
                    return Err("invalid limit bounds".into());
                }
                let y = eval(c, finite(at)?)?;
                let mut pairs = Vec::with_capacity(steps);
                for _ in 0..steps {
                    let (left, right) = (finite(at - radius)?, finite(at + radius)?);
                    if left >= at || right <= at {
                        return Err("limit spacing below floating-point precision".into());
                    }
                    pairs.push([[left, eval(c, left)?], [right, eval(c, right)?]]);
                    radius *= 0.5;
                }
                Ok(json!({"point": [at, y], "pairs": pairs}))
            }
        }
    }
}
