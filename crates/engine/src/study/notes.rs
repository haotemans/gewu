//! Render from the verified pack again at preview and commit. Personal
//! revisions are marked and literal. Answers, checked state, source IDs,
//! chart values, and URLs always come from the host.
use super::*;
use std::collections::BTreeSet;
use std::fmt::Write;

fn plain(s: &str) -> String {
    reading_note::literal(&s.split_whitespace().collect::<Vec<_>>().join(" "))
}

// Match the quiz's inline identifiers when saving an exercise. Keep all
// links, math, fences, markup and ambiguous delimiters literal. Never use
// this for evidence, table cells or headings.
fn exercise_text(input: &str) -> String {
    if !input.contains('`')
        || input.contains("``")
        || input.contains("\\`")
        || !input.matches('`').count().is_multiple_of(2)
    {
        return plain(input);
    }
    let line = input.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut out = String::new();
    for (i, part) in line.split('`').enumerate() {
        if i % 2 == 0 {
            out.push_str(&reading_note::literal(part));
        } else if (1..=120).contains(&part.len())
            && part.trim() == part
            && part.bytes().any(|c| c.is_ascii_alphanumeric())
            && part
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"_ .^=+-;".contains(&c))
        {
            out.push('`');
            out.push_str(part);
            out.push('`');
        } else {
            out.push_str(&reading_note::literal(&format!("`{part}`")));
        }
    }
    out
}

fn table(out: &mut String, chart: &Chart, heading: &str) {
    let _ = write!(out, "\n\n### {heading}");
    if let Some(facts) = chart.comparison() {
        let _ = write!(out, "\n\n本机核算 · 图中 {}", plain(&facts));
    }
    out.push_str("\n\n| 类别 | 数值 | 来源 |\n| --- | ---: | --- |");
    for b in &chart.items {
        let _ = write!(
            out,
            "\n| {} | {}{} | {} |",
            plain(&b.label),
            b.number,
            plain(&chart.unit),
            b.source
        );
    }
}

pub(super) fn overview(pack: &Pack, checked: &[usize], include_worksheet: bool) -> String {
    render(pack, checked, include_worksheet, &Default::default(), &[])
}

struct Revision {
    source: usize,
    label: String,
    detail: String,
    origin: &'static str,
}

type Revisions = std::collections::BTreeMap<usize, Revision>;

fn verified_revisions(
    loaded: &Loaded,
    metrics: &[chart::Metric<'_>],
    edits: &[reading_note::PointRevision],
) -> Result<Revisions> {
    use reading_note::PointRevision::{Metric, Personal};
    let pack = &loaded.pack;
    if edits.len() > pack.points.len() || (pack.local && !edits.is_empty()) {
        return Err("only Agent study points can be revised in a note".into());
    }
    let mut rows = Revisions::new();
    for edit in edits {
        let &n = match edit {
            Personal { point, .. } | Metric { point, .. } => point,
        };
        let original = at(&pack.points, n)?;
        if rows.last_key_value().is_some_and(|(&prev, _)| n <= prev) {
            return Err("revise each point once in source order".into());
        }
        let row = match edit {
            Personal {
                label,
                detail,
                source,
                ..
            } => {
                let source = source.unwrap_or(original.source);
                at(&loaded.sources, source)?;
                if !single_line(label, 90) || !bounded(detail, 1000) {
                    return Err("invalid personal study point revision".into());
                }
                Revision {
                    source,
                    label: label.clone(),
                    detail: detail.clone(),
                    origin: "我的修订",
                }
            }
            Metric { column, .. } => {
                // Resolve the column anew. A metric elsewhere in the same
                // pack is not evidence for this particular numbered point.
                let chart = &metrics
                    .iter()
                    .find(|m| {
                        m.column == column
                            && m.chart.items.iter().all(|b| b.source == original.source)
                    })
                    .ok_or("select a verified column from this point's own excerpt")?
                    .chart;
                Revision {
                    source: original.source,
                    label: format!("{} · {column} 列", chart.title),
                    detail: chart
                        .comparison()
                        .ok_or("unavailable worksheet comparison")?,
                    origin: "本机核算",
                }
            }
        };
        rows.insert(n, row);
    }
    Ok(rows)
}

// A task can compare several numbered points. Refer only to the existing
// point ordinals, whose (possibly revised) evidence is verified separately.
fn validate_tasks(pack: &Pack, edits: &[reading_note::TaskRevision]) -> Result<()> {
    if edits.is_empty() {
        return Ok(());
    }
    if pack.local || edits.len() > pack.checklist.len() {
        return Err("only existing Agent checklist items can be revised".into());
    }
    let mut last = 0;
    for edit in edits {
        at(&pack.checklist, edit.item)?;
        if edit.item <= last || !bounded(&edit.task, 240) {
            return Err("invalid or repeated study checklist revision".into());
        }
        last = edit.item;
        if edit.points.is_empty()
            || edit.points.len() > pack.points.len()
            || edit.points.windows(2).any(|p| p[0] >= p[1])
        {
            return Err("choose the task's supporting points once in order".into());
        }
        for &point in &edit.points {
            at(&pack.points, point)?;
        }
    }
    Ok(())
}

fn render(
    pack: &Pack,
    checked: &[usize],
    include_worksheet: bool,
    revisions: &Revisions,
    tasks: &[reading_note::TaskRevision],
) -> String {
    let kind = if pack.local {
        "本地原文摘录"
    } else {
        "Agent 生成 · 请核对原文"
    };
    let mut out = format!(
        "## {}\n\n{}　\n{}\n\n### {}\n",
        plain(&pack.title),
        kind,
        if !tasks.is_empty() {
            "清单含我的修订。勾选状态来自保存时的学习包，模型原稿和答题记录保留在学习包中。".into()
        } else if !revisions.is_empty() {
            "已修订部分要点。学习包保留模型原稿，清单和自测仍对应原要点编号。".into()
        } else if !pack.local && (pack.chart.is_some() || include_worksheet) {
            "图表比较取自下方已核对的数值。模型原摘要可在学习包的「生成详情」中查看。".into()
        } else if pack.chart_omitted {
            "模型图表未通过原文核对，已略过。请在学习包的「生成详情」中核对模型原摘要。".into()
        } else {
            plain(&pack.summary)
        },
        match pack.layout {
            Layout::Steps => "步骤",
            Layout::Map => "要点",
        }
    );
    for (i, p) in pack.points.iter().enumerate() {
        let parent = if p.parent > 0 {
            format!("（要点 {} 的分支）", p.parent)
        } else {
            String::new()
        };
        if let Some(revision) = revisions.get(&(i + 1)) {
            let _ = write!(
                out,
                "\n{}. **{}**{parent}　{} 〔{} · 来源 {}〕",
                i + 1,
                plain(&revision.label),
                plain(&revision.detail),
                revision.origin,
                revision.source
            );
            continue;
        }
        let _ = write!(
            out,
            "\n{}. **{}**{parent}　{} 〔来源 {}〕",
            i + 1,
            plain(&p.label),
            plain(&p.detail),
            p.source
        );
    }
    if let Some(c) = &pack.chart {
        table(&mut out, c, &plain(&c.title));
    }
    out.push_str("\n\n### 行动清单\n");
    for (i, item) in pack.checklist.iter().enumerate() {
        let mark = if checked.contains(&i) { "x" } else { " " };
        if let Some(edit) = tasks.iter().find(|e| e.item == i + 1) {
            let points = edit
                .points
                .iter()
                .map(usize::to_string)
                .collect::<Vec<_>>()
                .join("、");
            let _ = write!(
                out,
                "\n- [{mark}] {} 〔我的修订 · 要点 {points}〕",
                plain(&edit.task)
            );
        } else {
            let _ = write!(
                out,
                "\n- [{mark}] {} 〔要点 {}〕",
                plain(&item.task),
                item.point
            );
        }
    }
    out
}

pub(crate) fn snapshot(
    db: &Connection,
    book: Uuid,
    plan: &reading_note::PackSnapshot,
    target: Option<Uuid>,
) -> Result<(String, Vec<(usize, Selection)>)> {
    let loaded = load(db, book, plan.id)?;
    // Even an excerpt not cited in the final answer remains part of the
    // approved evidence. Appending to its note would invalidate this pack.
    if loaded.sources.iter().any(|s| Some(s.id) == target) {
        return Err("choose a note outside the study sources".into());
    }
    if loaded.revision != plan.revision {
        return Err("study checklist changed, preview again".into());
    }
    let metrics = if plan.metric.is_some() || !plan.revisions.is_empty() {
        loaded.metrics()
    } else {
        Vec::new()
    };
    let revisions = verified_revisions(&loaded, &metrics, &plan.revisions)?;
    validate_tasks(&loaded.pack, &plan.task_revisions)?;
    let mut text = render(
        &loaded.pack,
        &loaded.checked,
        plan.metric.is_some(),
        &revisions,
        &plan.task_revisions,
    );
    let mut refs = BTreeSet::new();
    if let Some(column) = plan.metric.as_deref() {
        let extra = metrics
            .iter()
            .find(|m| !m.primary && m.column == column)
            .ok_or("choose a comparable column from the same approved worksheet")?;
        let kind = if loaded.pack.chart.is_some() {
            "同表对照"
        } else {
            "本地原表"
        };
        let heading = format!("{kind} · {}（{column} 列）", plain(&extra.chart.title));
        table(&mut text, &extra.chart, &heading);
        refs.extend(extra.chart.items.iter().map(|b| b.source));
    }
    let mut n = 0;
    for q in &loaded.pack.questions {
        let status = state(db, book, q.id)?;
        if status == "rejected" {
            continue;
        }
        if n == 0 {
            text.push_str("\n\n### 自测");
        }
        n += 1;
        let mark = if status == "pending" {
            " · 待审核"
        } else {
            ""
        };
        write!(
            text,
            "\n\n**{n}. {}** 〔要点 {}{mark}〕\n",
            exercise_text(&q.prompt),
            q.point
        )?;
        for (i, choice) in q.choices.iter().enumerate() {
            write!(
                text,
                "\n- {}. {}",
                (b'A' + i as u8) as char,
                exercise_text(choice)
            )?;
        }
        if plan.answers
            && status == "ready"
            && let Some(last) = last_answer(db, q.id)?
        {
            let correct = last["answer"][0]
                .as_u64()
                .filter(|a| *a < 5)
                .ok_or("invalid key")?;
            let result = if last["correct"] == true {
                "答对"
            } else {
                "需复习"
            };
            write!(
                text,
                "\n\n{result} · 答案 {}{}　{}",
                (b'A' + correct as u8) as char,
                if last["explanation_edited"] == true {
                    " · 解析已手动修订"
                } else {
                    ""
                },
                exercise_text(last["explanation"].as_str().ok_or("missing explanation")?)
            )?;
        }
    }
    refs.extend(
        loaded
            .pack
            .points
            .iter()
            .enumerate()
            .map(|(i, point)| revisions.get(&(i + 1)).map_or(point.source, |r| r.source)),
    );
    if let Some(c) = loaded.pack.chart {
        refs.extend(c.items.iter().map(|bar| bar.source));
    }
    // Extra links are selected from the same approved, version-pinned
    // excerpts. They are personal references, never new model citations.
    if plan.supplement.len() > 4 || plan.supplement.iter().any(|&n| !refs.insert(n)) {
        return Err("choose up to four different additional excerpts".into());
    }
    let cited = refs
        .into_iter()
        .map(|i| Ok((i, at(&loaded.sources, i)?.clone())))
        .collect::<Result<_>>()?;
    Ok((text, cited))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exercises_keep_short_code_without_activating_model_markup() {
        let text = "为什么 `flag` 用 `bit` 声明？`sbit LED = P2^0;`";
        assert_eq!(exercise_text(text), text);
        for invalid in [
            "`unpaired",
            "```\ncode\n```",
            r"\`no`",
            "`[更多](#gewu-study-id)`",
            "`a|b`",
            "`<img src=x>`",
            "`$x$`",
        ] {
            assert_eq!(exercise_text(invalid), plain(invalid));
        }
        assert_eq!(
            exercise_text("`flag` [跳转](#gewu-study-xyz)"),
            r"`flag` \[跳转\](\#gewu-study-xyz)"
        );
    }
}
