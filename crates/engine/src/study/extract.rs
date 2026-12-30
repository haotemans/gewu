//! Explicit offline mode. Only literal excerpts, same-column comparisons
//! and questions about the wording of the text. No generated claims.
use super::*;
use chart::{Bar, valid_decimal};

fn short(text: &str, limit: usize) -> String {
    text.chars()
        .take(limit)
        .collect::<String>()
        .trim()
        .to_string()
}

fn number(text: &str) -> Option<(&str, &str)> {
    let value = text.trim();
    let end = value
        .find(|c: char| !c.is_ascii_digit() && c != '-' && c != '.')
        .unwrap_or(value.len());
    let (n, unit) = value.split_at(end);
    (valid_decimal(n)
        && unit.chars().count() <= 8
        && unit
            .chars()
            .all(|c| c.is_alphabetic() || "%％‰".contains(c)))
    .then_some((n, unit))
}

/// The reviewer can select a spreadsheet metric, never overwrite the
/// labels, title or values. Offline mode chooses the longest series.
pub(super) fn table(text: &str, source: usize, column: Option<&str>) -> Option<Chart> {
    tables(text, source)
        .into_iter()
        .filter(|(col, _)| column.is_none_or(|wanted| *col == wanted))
        .max_by_key(|(_, chart)| chart.items.len())
        .map(|(_, chart)| chart)
}

/// Keep labels and numbers from the same rows. A mixed-unit or duplicate
/// category column cannot be repaired by quietly ignoring the offending row.
pub(super) fn tables(text: &str, source: usize) -> Vec<(&str, Chart)> {
    let mut columns = std::collections::BTreeMap::<&str, (&str, Vec<Bar>)>::new();
    let mut titles = std::collections::HashMap::new();
    let mut invalid = HashSet::new();
    let mut truncated = HashSet::new();
    let mut labels = None;
    for row in text
        .lines()
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .take(512)
    {
        if row.chars().count() > 400 {
            continue;
        }
        let mut cells = row.split('\t').filter_map(|cell| {
            let (address, value) = cell.split_once('=')?;
            let col = address.trim_end_matches(|c: char| c.is_ascii_digit());
            (!col.is_empty()
                && col.len() < address.len()
                && col.chars().all(|c| c.is_ascii_uppercase()))
            .then_some((col, value.trim()))
        });
        let Some((first_col, label)) = cells.next() else {
            continue;
        };
        if !single_line(label, 40) || *labels.get_or_insert(first_col) != first_col {
            continue;
        }
        for (col, value) in cells {
            let Some((n, unit)) = number(value) else {
                if columns.contains_key(col) {
                    invalid.insert(col);
                } else if single_line(value, 60) {
                    titles.entry(col).or_insert(value);
                }
                continue;
            };
            let (first, items) = columns.entry(col).or_insert((unit, vec![]));
            if unit != *first || items.iter().any(|b| b.label == label) {
                invalid.insert(col);
            } else if items.len() == 8 {
                truncated.insert(col);
            } else {
                items.push(Bar {
                    label: label.into(),
                    number: n.into(),
                    source,
                    quote: row.into(),
                });
            }
        }
    }
    columns
        .into_iter()
        .filter(|(col, (_, items))| !invalid.contains(col) && items.len() >= 2)
        .map(|(column, (unit, items))| {
            let scope = if truncated.contains(column) {
                "选段前 8 项"
            } else {
                "选段"
            };
            let title = titles.get(column).map_or_else(
                || format!("工作表 · {column} 列（{scope}）"),
                |name| format!("{name}（{scope}）"),
            );
            (
                column,
                Chart {
                    title,
                    unit: unit.into(),
                    items,
                },
            )
        })
        .collect()
}

fn comparison(sources: &[Selection]) -> Option<Chart> {
    // Only compare rows from a single selection. Avoid comparing years,
    // paragraph numbers and unrelated quantities from different documents.
    for (i, source) in sources.iter().enumerate() {
        let text = source.quote.as_deref()?;
        if let Some(raw) = table(text, i + 1, None)
            && let Some(chart) = Chart::checked(json!(raw), sources)
        {
            return Some(chart);
        }
        let mut items = vec![];
        let mut unit = "";
        for line in text.split(['\n', '；', ';', '。']).map(str::trim) {
            let Some((label, value)) = line.split_once([':', '：']) else {
                continue;
            };
            let label = label.trim();
            let Some((n, u)) = number(value) else {
                continue;
            };
            if !single_line(label, 32) || u.is_empty() || (!items.is_empty() && u != unit) {
                continue;
            }
            unit = u;
            items.push(Bar {
                label: label.into(),
                number: n.into(),
                source: i + 1,
                quote: line.into(),
            });
            if items.len() == 8 {
                break;
            }
        }
        if items.len() >= 2
            && let Some(chart) = Chart::checked(
                json!(Chart {
                    title: "原文数值（选段）".into(),
                    unit: unit.into(),
                    items
                }),
                sources,
            )
        {
            return Some(chart);
        }
    }
    None
}

fn points(sources: &[Selection]) -> Vec<Point> {
    let mut rows = Vec::new();
    let mut seen = HashSet::new();
    let mut docs = HashSet::new();
    for (i, selection) in sources.iter().enumerate() {
        let text = selection.quote.as_deref().unwrap_or("");
        let mut fragments: Vec<_> = text
            .split_inclusive(['。', '！', '？', '\n', ';', '；'])
            .map(str::trim)
            .filter(|line| !line.is_empty())
            .collect();
        fragments.sort_by_key(|s| s.chars().take(8).count() < 8);
        for (rank, fragment) in fragments.into_iter().take(8).enumerate() {
            let quote = short(fragment, 320);
            if quote.is_empty() || !seen.insert(quote.clone()) {
                continue;
            }
            let size = quote.chars().count().min(64);
            rows.push(((rank, std::cmp::Reverse(size)), i, quote));
        }
    }
    rows.sort_by_key(|&(priority, _, _)| priority);
    // Keep each document's most informative fragment ahead of short
    // headings without biasing a multi-document set toward the first file.
    let (mut rows, remaining): (Vec<_>, Vec<_>) = rows
        .into_iter()
        .partition(|(_, i, _)| docs.insert(sources[*i].id));
    rows.extend(remaining);
    rows.truncate(8);
    rows.sort_by_key(|&(_, i, _)| i);
    rows.into_iter()
        .enumerate()
        .map(|(n, (_, i, quote))| {
            let literal = quote.replace('\t', "  ");
            let label = format!("{} · {}", n + 1, short(&literal, 21));
            Point {
                parent: 0,
                label,
                detail: literal,
                source: i + 1,
                quote,
            }
        })
        .collect()
}

fn questions(points: &[Point], sources: &[Selection]) -> Vec<Quiz> {
    let mut result = vec![];
    let mut tails = HashSet::new();
    let parts = points
        .iter()
        .enumerate()
        .filter_map(|(i, p)| {
            let len = p.quote.chars().count();
            if !(9..=200).contains(&len) {
                return None;
            }
            let at = p.quote.char_indices().nth(len / 2)?.0;
            let (start, end) = p.quote.split_at(at);
            let unique = sources
                .iter()
                .map(|s| s.quote.as_deref().unwrap_or("").matches(start).count())
                .sum::<usize>()
                == 1;
            (unique && !end.trim().is_empty() && tails.insert(end.trim()))
                .then_some((i, start, end))
        })
        .take(4)
        .collect::<Vec<_>>();
    if parts.len() >= 2 {
        for (k, &(i, start, _)) in parts.iter().take(3).enumerate() {
            let mut choices = parts.iter().map(|v| v.2.to_string()).collect::<Vec<_>>();
            let shift = usize::from(points[i].quote.as_bytes()[0]) % choices.len();
            choices.rotate_left(shift);
            let answer = (k + choices.len() - shift) % choices.len();
            result.push(Quiz {
                point: i + 1,
                prompt: format!("对照原句，「{start}」之后紧接的内容是什么？"),
                choices,
                answer,
                explanation: format!("完整原句为「{}」", points[i].quote),
            });
        }
    }
    result
}

pub(super) fn generate(sources: &[Selection], evidence: &Value) -> Result<Generated> {
    let points = points(sources);
    let mut questions = questions(&points, sources);
    let chart = comparison(sources);
    if let Some(ref c) = chart {
        for bar in c.items.iter().take(2) {
            let Some(point) = points
                .iter()
                .position(|p| p.source == bar.source && p.quote.contains(&bar.label))
            else {
                continue;
            };
            let mut unique = HashSet::new();
            let choices: Vec<_> = c
                .items
                .iter()
                .filter(|b| unique.insert(b.number.as_str()))
                .map(|b| format!("{}{}", b.number, c.unit))
                .take(5)
                .collect();
            if choices.len() < 2 {
                continue;
            }
            let Some(answer) = choices
                .iter()
                .position(|n| n == &format!("{}{}", bar.number, c.unit))
            else {
                continue;
            };
            questions.insert(
                0,
                Quiz {
                    point: point + 1,
                    prompt: format!("根据「{}」，{} 对应的数值是多少？", c.title, bar.label),
                    choices,
                    answer,
                    explanation: format!("原文记录为「{}」", bar.quote),
                },
            );
        }
    }
    let files = sources.iter().map(|s| s.id).collect::<HashSet<_>>().len();
    let title = if files > 1 {
        format!("{files} 份资料 · 摘录")
    } else {
        short(
            evidence["sources"][0]["title"]
                .as_str()
                .ok_or("expected a source title")?,
            66,
        )
    };
    let checklist = points
        .iter()
        .enumerate()
        .map(|(i, p)| TaskItem {
            point: i + 1,
            task: format!("复述并对照原文核实「{}」", p.label),
        })
        .collect();
    Ok(Generated {
        title,
        summary: format!(
            "从 {} 段选文摘录了 {} 处原文。",
            sources.len(),
            points.len()
        ),
        layout: Layout::Map,
        chart: chart.map(|c| json!(c)),
        points,
        checklist,
        questions,
    })
}
