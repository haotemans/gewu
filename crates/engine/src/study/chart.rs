use super::*;

#[derive(Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub(super) struct Chart {
    pub title: String,
    pub unit: String,
    pub items: Vec<Bar>,
}

#[derive(Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub(super) struct Bar {
    pub label: String,
    #[serde(deserialize_with = "decimal")]
    pub number: String,
    pub source: usize,
    pub quote: String,
}

fn decimal<'de, D: serde::Deserializer<'de>>(d: D) -> std::result::Result<String, D::Error> {
    match Value::deserialize(d)? {
        Value::String(s) => Ok(s),
        Value::Number(n) => Ok(n.to_string()),
        _ => Err(serde::de::Error::custom("expected a decimal")),
    }
}

pub(super) fn valid_decimal(value: &str) -> bool {
    let bare = value.strip_prefix('-').unwrap_or(value);
    let each = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    value.len() <= 18
        && bare
            .split_once('.')
            .map_or_else(|| each(bare), |(a, b)| each(a) && each(b))
        && value.parse::<f64>().is_ok_and(|n| n.abs() <= 1e14)
}

// Excel passages are emitted as tab-separated A1=value cells. Identify
// the numeric column from the complete passage, even when the reviewer
// quoted only part of the row. Plain prose has no such column constraint.
fn numeric_column(before: &str) -> Option<&str> {
    let address = before
        .rsplit(['\n', '\t'])
        .next()?
        .trim()
        .strip_suffix('=')?;
    let column = address.trim_end_matches(|c: char| c.is_ascii_digit());
    (!column.is_empty()
        && column.len() < address.len()
        && column.chars().all(|c| c.is_ascii_uppercase()))
    .then_some(column)
}

// Check boundaries against the *whole* approved excerpt, not just the
// returned quote. "8" inside "-18.5", a cell address or an exponent is not
// evidence for an eight. Numeric cells may get a unit from a column header.
fn matches_number(text: &str, start: usize, number: &str, unit: &str) -> bool {
    let before = &text[..start];
    let after = &text[start + number.len()..];
    let mut left = before.chars().rev();
    let mut right = after.chars();
    let prev = left.next();
    let next = right.next();
    if prev.is_some_and(|c| {
        c.is_ascii_alphanumeric() || matches!(c, '-' | '+' | '−' | '.' | '/' | '_')
    }) || next.is_some_and(|c| c.is_ascii_digit() || matches!(c, '=' | '/' | '_'))
        || (prev == Some(',') && left.next().is_some_and(|c| c.is_ascii_digit()))
        || (matches!(next, Some('.' | ',')) && right.next().is_some_and(|c| c.is_ascii_digit()))
        || (matches!(next, Some('E' | 'e'))
            && after[1..].starts_with(|c: char| c.is_ascii_digit() || c == '+' || c == '-'))
    {
        return false;
    }
    let suffix = after.trim_start_matches([' ', '\t', '\u{a0}']);
    if !unit.is_empty() && (suffix.starts_with(unit) || before.trim_end().ends_with(unit)) {
        return true;
    }
    let bare = after.starts_with(char::is_whitespace)
        || after.is_empty()
        || after.starts_with(['，', '。', '；', ',', ';', '、', ')', '）', '.', '|']);
    if unit.is_empty() {
        return bare && !suffix.starts_with(['%', '％', '‰']);
    }
    if !bare {
        return false;
    }
    let Some(col) = numeric_column(before) else {
        return false;
    };
    before
        .lines()
        .take(4)
        .flat_map(|row| row.split('\t'))
        .any(|header| {
            header.split_once('=').is_some_and(|(address, value)| {
                address.trim_end_matches(|c: char| c.is_ascii_digit()) == col
                    && value.contains(unit)
            })
        })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Series {
    source: usize,
    column: String,
    // The reviewer may echo the complete catalogue entry. These fields
    // are constraints, never a replacement for the heading or values.
    title: Option<String>,
    count: Option<usize>,
    comparison: Option<String>,
}

// Positions in a validated series, including ties. This is a read-time
// projection. A model cannot provide its own minimum or maximum.
#[derive(Debug, Serialize, PartialEq, Eq)]
pub(super) struct Bounds {
    pub minimum: Vec<usize>,
    pub maximum: Vec<usize>,
}

impl Chart {
    pub fn bounds(&self) -> Option<Bounds> {
        // At most 18 characters (including sign and point). Align the
        // decimals before sorting so close values and negative zero compare
        // correctly without rounding through a binary float.
        let scaled = self
            .items
            .iter()
            .map(|item| {
                let value = item.number.as_str();
                if !valid_decimal(value) {
                    return None;
                }
                let scale = value.split_once('.').map_or(0, |(_, tail)| tail.len());
                let digits = value.replace('.', "").parse::<i128>().ok()?;
                digits.checked_mul(10i128.pow((18 - scale) as u32))
            })
            .collect::<Option<Vec<_>>>()?;
        let matches = |target: &i128| {
            scaled
                .iter()
                .enumerate()
                .filter_map(|(i, n)| (n == target).then_some(i))
                .collect()
        };
        Some(Bounds {
            minimum: matches(scaled.iter().min()?),
            maximum: matches(scaled.iter().max()?),
        })
    }

    // Use the exact same comparison in the approved model request and the note.
    // Labels stay literal here. Escape them only at the Markdown boundary.
    pub fn comparison(&self) -> Option<String> {
        let bounds = self.bounds()?;
        let group = |indices: &[usize]| {
            let labels = indices
                .iter()
                .map(|&i| self.items[i].label.as_str())
                .collect::<Vec<_>>();
            let value = &self.items[indices[0]].number;
            format!("{}（{}{}）", labels.join("、"), value, self.unit)
        };
        let n = self.items.len();
        if bounds.minimum == bounds.maximum {
            let value = &self.items[0].number;
            return Some(format!("{n} 项数值相同，均为 {value}{}。", self.unit));
        }
        Some(format!(
            "{n} 项，最小值为{}，最大值为{}。",
            group(&bounds.minimum),
            group(&bounds.maximum)
        ))
    }

    // An unsupported chart is omitted as a whole. Dropping individual
    // categories could turn a partial series into a misleading comparison.
    pub fn checked(raw: Value, sources: &[Selection]) -> Option<Self> {
        if raw.get("column").is_some() {
            let choice: Series = serde_json::from_value(raw).ok()?;
            let source = at(sources, choice.source).ok()?.quote.as_deref()?;
            let chart = extract::table(source, choice.source, Some(&choice.column))?;
            if choice.title.is_some_and(|title| title != chart.title)
                || choice.count.is_some_and(|count| count != chart.items.len())
                || choice
                    .comparison
                    .is_some_and(|facts| Some(facts) != chart.comparison())
            {
                return None;
            }
            Self::verify(chart, sources, Some(&choice.column))
        } else {
            Self::verify(serde_json::from_value(raw).ok()?, sources, None)
        }
    }

    fn verify(chart: Self, sources: &[Selection], wanted: Option<&str>) -> Option<Self> {
        if !single_line(&chart.title, 90)
            || !(2..=8).contains(&chart.items.len())
            || (!chart.unit.is_empty()
                && (!single_line(&chart.unit, 16) || chart.unit.trim() != chart.unit))
        {
            return None;
        }
        let mut labels = HashSet::new();
        let mut positions = HashSet::new();
        let mut series = None;
        for bar in &chart.items {
            let text = cited(sources, bar.source, &bar.quote).ok()?;
            if !single_line(&bar.label, 40)
                || !bar.quote.contains(&bar.label)
                || !labels.insert(bar.label.trim())
                || !valid_decimal(&bar.number)
            {
                return None;
            }
            let source = at(sources, bar.source).ok()?;
            let mut matched = false;
            for (offset, _) in text.match_indices(&bar.quote) {
                for (n, _) in bar.quote.match_indices(&bar.number) {
                    let row = bar.quote[..n].rfind('\n').map_or(0, |i| i + 1);
                    let end = bar.quote[n..].find('\n').map_or(bar.quote.len(), |i| i + n);
                    if !bar.quote[row..end].contains(&bar.label) {
                        continue;
                    }
                    // Matching each row independently is insufficient. A
                    // sample count and a score may both occur in the row,
                    // but they cannot form one Excel series.
                    let column = numeric_column(&text[..offset + n])
                        .map(|col| (source.id, source.part, col));
                    if wanted.is_none_or(|name| column.is_some_and(|(_, _, col)| col == name))
                        && series.is_none_or(|expected| expected == column)
                        && matches_number(text, offset + n, &bar.number, &chart.unit)
                        && positions.insert((source.id, source.part, &source.quote, offset + n))
                    {
                        series = Some(column);
                        matched = true;
                        break;
                    }
                }
                if matched {
                    break;
                }
            }
            if !matched {
                return None;
            }
        }
        Some(chart)
    }
}

#[derive(Serialize)]
pub(super) struct Metric<'a> {
    pub column: &'a str,
    pub primary: bool,
    pub chart: Chart,
}

pub(super) fn worksheet(evidence: &Value, row: usize) -> bool {
    evidence["sources"][row]["title"]
        .as_str()
        .is_some_and(|t| t.to_ascii_lowercase().ends_with(".xlsx"))
}

pub(super) fn verified_columns(
    sources: &[Selection],
    row: usize,
) -> impl Iterator<Item = (&str, Chart)> {
    let text = sources
        .get(row)
        .and_then(|s| s.quote.as_deref())
        .unwrap_or("");
    extract::tables(text, row + 1)
        .into_iter()
        .filter_map(move |(column, data)| {
            Chart::verify(data, sources, Some(column)).map(|chart| (column, chart))
        })
}

impl Loaded {
    // Compare identical rows of one approved sheet. If the model gave no
    // usable chart, offer the first comparable worksheet, labeled separately
    // as local data. Do not rewrite the result or silently save that table.
    pub(super) fn metrics(&self) -> Vec<Metric<'_>> {
        let original = self.pack.chart.as_ref();
        for row in 0..self.sources.len() {
            if !worksheet(&self.evidence, row)
                || original
                    .is_some_and(|chart| chart.items.first().is_none_or(|b| b.source != row + 1))
            {
                continue;
            }
            let mut candidates: Vec<_> = verified_columns(&self.sources, row).collect();
            if candidates.is_empty() {
                continue;
            }
            candidates
                .sort_by_key(|(column, chart)| (Some(chart) != original, column.len(), *column));
            let mut it = candidates.into_iter();
            let Some((column, chart)) = it.next() else {
                continue;
            };
            if original.is_some_and(|v| v != &chart) {
                return vec![];
            }
            let mut result = vec![Metric {
                column,
                primary: original.is_some(),
                chart,
            }];
            for (column, chart) in it {
                if chart
                    .items
                    .iter()
                    .map(|b| (&b.label, &b.quote))
                    .eq(result[0].chart.items.iter().map(|b| (&b.label, &b.quote)))
                {
                    result.push(Metric {
                        column,
                        primary: false,
                        chart,
                    });
                    if result.len() == 8 {
                        break;
                    }
                }
            }
            if result.len() == 1 && original.is_some() {
                return vec![];
            }
            return result;
        }
        vec![]
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn column_selection_is_bound_to_the_actual_sheet() {
        let sources = [Selection {
            id: Uuid::new_v4(),rev: 1,part: 2,
            quote: Some("A1=组别\tB1=样本量\tC1=标准误\t\nA2=甲组\tB2=25\tC2=2.4\t\nA3=乙组\tB3=100\tC3=1.2".into()),
        }];
        let chart = |column| Chart::checked(json!({"source":1, "column":column}), &sources);
        let selected = chart("C").unwrap();
        let catalogue = |title: &str, count: usize| {
            Chart::checked(
                json!({"source":1,"column":"C","title":title,"count":count}),
                &sources,
            )
        };
        assert_eq!(selected.title, "标准误（选段）");
        assert!(catalogue("标准误（选段）", 2).as_ref() == Some(&selected));
        assert!(catalogue("样本量（选段）", 2).is_none());
        assert!(catalogue("标准误（选段）", 4).is_none());
        let checked = |facts: &str| {
            Chart::checked(
                json!({"source":1,"column":"C","comparison":facts}),
                &sources,
            )
        };
        let facts = selected.comparison().unwrap();
        assert_eq!(facts, "2 项，最小值为乙组（1.2），最大值为甲组（2.4）。");
        assert!(checked(&facts).is_some());
        assert!(checked(&chart("B").unwrap().comparison().unwrap()).is_none());
        assert_eq!(selected.items[0].number, "2.4");
        assert_eq!(selected.items[1].label, "乙组");
        assert_eq!(chart("B").unwrap().items[1].number, "100");
        let rows = |second: &str| {
            Chart::checked(
                json!({
                    "title":"标准误","unit":"","items":[
                        {"label":"甲组","source":1,"number":"2.4","quote":"甲组\tB2=25\tC2=2.4"},
                        {"label":"乙组","source":1,"number":second,"quote":"乙组\tB3=100\tC3=1.2"}
                    ]
                }),
                &sources,
            )
        };
        assert!(rows("1.2").is_some());
        assert!(rows("100").is_none());
        for invalid in ["C2", "A", "Z", "B1=样本量"] {
            assert!(chart(invalid).is_none());
        }
        assert!(Chart::checked(json!({"source":1,"column":"C","items":[]}), &sources).is_none());
        assert!(Chart::checked(json!({"source":2,"column":"C"}), &sources).is_none());
    }

    #[test]
    fn extrema_are_exact_and_include_all_ties() {
        let bounds = |values: &[&str]| {
            Chart {
                title: "测量值".to_owned(),
                unit: String::new(),
                items: values
                    .iter()
                    .map(|n| Bar {
                        label: "组".into(),
                        source: 1,
                        quote: String::new(),
                        number: (*n).into(),
                    })
                    .collect(),
            }
            .bounds()
        };
        assert_eq!(
            bounds(&["14", "6", "2", "1"]),
            Some(Bounds {
                minimum: vec![3],
                maximum: vec![0]
            })
        );
        assert_eq!(
            bounds(&["-2.1", "-2.10", "1", "1.0"]),
            Some(Bounds {
                minimum: vec![0, 1],
                maximum: vec![2, 3]
            })
        );
        assert_eq!(
            bounds(&["-0.0", "0"]),
            Some(Bounds {
                minimum: vec![0, 1],
                maximum: vec![0, 1]
            })
        );
        assert_eq!(
            bounds(&["99999999999999.01", "99999999999999.02"]),
            Some(Bounds {
                minimum: vec![0],
                maximum: vec![1]
            })
        );
        assert_eq!(bounds(&[]), None);
        assert_eq!(bounds(&["1.2.3", "4"]), None);
    }

    #[test]
    fn projections_keep_the_requested_column_and_reject_inconsistent_rows() {
        let text = "A1=城市\tB1=月初\tC1=月末\nA2=甲地\tB2=40\tC2=40\nA3=乙地\tB3=30\tC3=20";
        let source = Selection {
            id: Uuid::new_v4(),
            rev: 1,
            part: 0,
            quote: Some(text.into()),
        };
        let chart = Chart::checked(json!({"source":1,"column":"C"}), &[source]).unwrap();
        assert_eq!(chart.items[1].number, "20");
        for row in ["A4=丙地\tC4=2%", "A4=乙地\tC4=30", "A4=丁地\tC4=无效"] {
            assert!(extract::table(&format!("{text}\n{row}"), 1, Some("C")).is_none());
        }
        let rows: String = (4..=10)
            .map(|i| format!("\nA{i}=区域{i}\tC{i}={i}"))
            .collect();
        let limited = extract::table(&format!("{text}{rows}"), 1, Some("C")).unwrap();
        assert_eq!(limited.items.len(), 8);
        assert!(limited.title.contains("前 8 项"));
    }

    #[test]
    fn bars_need_real_labels_and_complete_signed_values_on_the_same_line() {
        let source = Selection {
            id: Uuid::new_v4(),
            rev: 1,
            part: 0,
            quote: Some(
                "A1=学科\tB1=分数（分）\nA2=数学\tB2=83.5\nA3=英语\tB3=-18\nA4=物理\tB4=8%".into(),
            ),
        };
        let chart = |s: &str, n: &str, unit: &str| {
            Chart::checked(
                json!({
                "title":"成绩","unit":unit,"items":[
                    {"label":"数学","source":1,"quote":"A2=数学\tB2=83.5","number":"83.5"},
                    {"label":"英语","source":1,"quote":s,"number":n}
                ]}),
                std::slice::from_ref(&source),
            )
        };
        assert!(chart("英语\tB3=-18", "-18", "分").is_some());
        assert!(chart("英语\tB3=-18", "18", "分").is_none());
        assert!(chart("英语\tB3=-18", "3", "分").is_none());
        assert!(chart("英语\tB3=-18", "-18", "万元").is_none());
        assert!(chart("英语\tB3=-18\nA4=物理\tB4=8%", "8", "").is_none());
        for value in [
            "-18.2", "1,800", "8%", "8e5", "A8=2", "8小时", "8/10", "8.2",
        ] {
            assert!(
                !matches_number(value, value.find('8').unwrap(), "8", ""),
                "{value}"
            );
        }
    }
}
