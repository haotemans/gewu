//! Bound model-selected tools to the exact approved evidence and pure math.
use super::*;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Plan {
    steps: Vec<String>,
    tools: Vec<Tool>,
}

#[derive(Deserialize)]
#[serde(tag = "name", rename_all = "snake_case", deny_unknown_fields)]
enum Tool {
    Find {
        text: String,
    },
    Plot {
        coefficients: Vec<f64>,
        min: f64,
        max: f64,
        steps: usize,
    },
}
fn execute(plan: &str, context: &Value) -> Result<Value> {
    let p: Plan = serde_json::from_str(plan)?;
    if p.steps.is_empty() || p.steps.len() > 8 || p.tools.len() > 4 {
        return Err("plan exceeds limits".into());
    }
    let mut outputs = vec![];
    for tool in p.tools {
        outputs.push(match tool {
            Tool::Find { text } => {
                if text.trim().is_empty() {
                    return Err("search text required".into());
                }
                let matches = context["evidence"]["sources"]
                    .as_array()
                    .ok_or("no evidence")?
                    .iter()
                    .filter(|s| s["text"].as_str().is_some_and(|v| v.contains(&text)))
                    .map(|s| json!({"id":s["id"],"part":s["part"]}))
                    .collect::<Vec<_>>();
                json!({"text":text,"matches":matches})
            }
            Tool::Plot {
                coefficients,
                min,
                max,
                steps,
            } => adaptive::plot(coefficients, min, max, steps.min(32))?,
        })
    }
    Ok(json!({"steps":p.steps,"outputs":outputs}))
}

pub(super) async fn review<F, Fut>(context: Value, invoke: F) -> Result<String>
where
    F: Fn(&'static str, Value) -> Fut,
    Fut: std::future::Future<Output = Result<String>>,
{
    let plan=invoke(r#"Planner: split the request into 1-8 evidence and teaching steps. Return only JSON {"steps":["..."],"tools":[]}. Select at most four tools, {"name":"find","text":"..."} in the approved sources or {"name":"plot","coefficients":[0,1],"min":0,"max":1,"steps":10} with ascending coefficients."#,context.clone()).await?;
    let work = execute(&plan, &context)?;
    let tasks = json!({"request":context,"work":work});
    let (analysis, lesson) = futures_util::try_join!(
        invoke(
            "Researcher: compare evidence and tool results, cite document id and part. Limit 1200 characters.",
            tasks.clone()
        ),
        invoke(
            "Tutor: independently propose an explanation and comprehension check. Limit 1200 characters.",
            tasks
        )
    )?;
    invoke("Reviewer: verify drafts against original evidence and results. Return one answer citing id and part. Flag unsupported claims.",json!({"request":context,"work":work,"research":analysis,"lesson":lesson})).await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn restrict_tools_and_review_drafts() -> Result<()> {
        let context = json!({"evidence":{"sources":[{"id":"doc","part":3,"text":"微积分"}]}});
        for bad in [
            r#"{"steps":["x"],"tools":[{"name":"shell"}]}"#,
            r#"{"steps":[],"tools":[]}"#,
        ] {
            assert!(execute(bad, &context).is_err())
        }
        let result = review(context, |role, args| async move {
            if role.starts_with("Planner") {
                return Ok(
                    r#"{"steps":["verify"],"tools":[{"name":"find","text":"积分"}]}"#.into(),
                );
            }
            assert_eq!(args["work"]["outputs"][0]["matches"][0]["part"], 3);
            if role.starts_with("Reviewer") {
                assert_eq!(args["research"], "checked");
                assert_eq!(args["lesson"], "draft");
                Ok("final".into())
            } else if role.starts_with("Tutor") {
                Ok("draft".into())
            } else {
                Ok("checked".into())
            }
        })
        .await?;
        assert_eq!(result, "final");
        Ok(())
    }
}
