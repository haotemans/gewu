//! Render from the verified pack again at preview and commit. No Markdown,
//! answer, checked state, source ID or URL supplied by the model/client is
//! accepted as the published snapshot.
use super::*;
use std::collections::BTreeSet;
use std::fmt::Write;

fn plain(s: &str) -> String {
    reading_note::literal(&s.split_whitespace().collect::<Vec<_>>().join(" "))
}

fn table(out: &mut String, chart: &Chart, heading: &str) {
    let _ = write!(
        out,
        "\n\n### {heading}\n\n| 类别 | 数值 | 来源 |\n| --- | ---: | --- |"
    );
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
        plain(&pack.summary),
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
    id: Uuid,
    revision: i64,
    answers: bool,
    metric: Option<&str>,
    target: Option<Uuid>,
) -> Result<(String, Vec<(usize, Selection)>)> {
    let loaded = load(db, book, id)?;
    // Even an excerpt not cited in the final answer remains part of the
    // approved evidence. Appending to its note would invalidate this pack.
    if loaded.sources.iter().any(|s| Some(s.id) == target) {
        return Err("choose a note outside the study sources".into());
    }
    if loaded.revision != revision {
        return Err("study checklist changed, preview again".into());
    }
    let mut text = overview(&loaded.pack, &loaded.checked);
    let mut refs = BTreeSet::new();
    if let Some(column) = metric {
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
            plain(&q.prompt),
            q.point
        )?;
        for (i, choice) in q.choices.iter().enumerate() {
            write!(text, "\n- {}. {}", (b'A' + i as u8) as char, plain(choice))?;
        }
        if answers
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
                plain(last["explanation"].as_str().ok_or("missing explanation")?)
            )?;
        }
    }
    refs.extend(loaded.pack.points.iter().map(|p| p.source));
    if let Some(c) = loaded.pack.chart {
        refs.extend(c.items.iter().map(|bar| bar.source));
    }
    let cited = refs
        .into_iter()
        .map(|i| Ok((i, at(&loaded.sources, i)?.clone())))
        .collect::<Result<_>>()?;
    Ok((text, cited))
}
