//! Render from the verified pack again at preview and commit. No Markdown,
//! answer, checked state, source ID or URL supplied by the model/client is
//! accepted as the published snapshot.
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

// The model may describe a different ordering even when the numbers
// themselves are correct. Publish the result of comparing the displayed
// values. Keep the original prose in the interactive pack for review.
fn comparison(chart: &Chart) -> Option<String> {
    let bounds = chart.bounds()?;
    let group = |indices: &[usize]| {
        let labels = indices
            .iter()
            .map(|&i| plain(&chart.items[i].label))
            .collect::<Vec<_>>();
        let value = &chart.items[indices[0]].number;
        format!("{}（{}{}）", labels.join("、"), value, plain(&chart.unit))
    };
    let n = chart.items.len();
    if bounds.minimum == bounds.maximum {
        let value = &chart.items[0].number;
        return Some(format!(
            "本机核算 · 图中 {n} 项数值相同，均为 {value}{}。",
            plain(&chart.unit)
        ));
    }
    Some(format!(
        "本机核算 · 图中 {n} 项，最小值为{}，最大值为{}。",
        group(&bounds.minimum),
        group(&bounds.maximum)
    ))
}

fn table(out: &mut String, chart: &Chart, heading: &str) {
    let _ = write!(out, "\n\n### {heading}");
    if let Some(facts) = comparison(chart) {
        let _ = write!(out, "\n\n{facts}");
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

pub(super) fn overview(pack: &Pack, checked: &[usize]) -> String {
    let kind = if pack.local {
        "本地原文摘录"
    } else {
        "Agent 生成 · 请核对原文"
    };
    let mut out = format!(
        "## {}\n\n{}　\n{}\n\n### {}\n",
        plain(&pack.title),
        kind,
        if !pack.local && pack.chart.is_some() {
            "图表比较取自下方已核对的数值。模型原摘要可在学习包的「生成详情」中查看。".into()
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
        let _ = write!(
            out,
            "\n- [{mark}] {} 〔要点 {}〕",
            plain(&item.task),
            item.point
        );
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
    let mut text = overview(&loaded.pack, &loaded.checked);
    let mut refs = BTreeSet::new();
    if let Some(column) = plan.metric.as_deref() {
        let extra = loaded
            .metrics()
            .into_iter()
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
                "\n\n{result} · 答案 {}　{}",
                (b'A' + correct as u8) as char,
                exercise_text(last["explanation"].as_str().ok_or("missing explanation")?)
            )?;
        }
    }
    refs.extend(loaded.pack.points.iter().map(|p| p.source));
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
