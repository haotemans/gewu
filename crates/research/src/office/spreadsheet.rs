//! Presentation only. The index retains the literal cached values. Formulas
//! are never evaluated, expanded into model context or resolved as links.
use super::*;

fn color(code: &str) -> Option<String> {
    rgb(if code.len() == 8 {
        code.get(2..)?
    } else {
        code
    })
}

fn format(id: usize, custom: &HashMap<usize, &str>) -> Value {
    match id {
        9 | 10 => json!({"kind":"percent","digits":if id==9 {0} else {2}}),
        14..=17 | 27..=36 | 50..=58 => json!({"kind":"date"}),
        18..=21 => json!({"kind":"time"}),
        22 => json!({"kind":"datetime"}),
        1..=4 => {
            json!({"kind":"number","digits":if id.is_multiple_of(2) {2} else {0},"group":id>2})
        }
        _ => {
            if let Some(code) = custom.get(&id).filter(|s| s.len() < 128) {
                let code = code.to_ascii_lowercase();
                if code.contains('y') && code.contains('d') && !code.contains('"') {
                    return json!({"kind":if code.contains('h') {"datetime"} else {"date"}});
                }
                if code.ends_with('%') && code.chars().all(|c| "0.#%".contains(c)) {
                    let precision = code
                        .split_once('.')
                        .map_or(0, |(_, s)| s.len().saturating_sub(1).min(8));
                    return json!({"kind":"percent","digits":precision});
                }
            }
            Value::Null
        }
    }
}

fn styles(xml: &str) -> Vec<Value> {
    let Ok(doc) = parse(xml) else { return vec![] };
    let root = doc.root_element();
    let children = |tag| {
        child(root, tag)
            .into_iter()
            .flat_map(|n| n.children())
            .filter(Node::is_element)
            .take(2048)
    };
    let custom: HashMap<_, _> = children("numFmts")
        .filter_map(|n| {
            Some((
                attr(n, "numFmtId")?.parse::<usize>().ok()?,
                attr(n, "formatCode")?,
            ))
        })
        .collect();
    let fonts: Vec<_> = children("fonts")
        .map(|n| {
            let ink = child(n, "color")
                .and_then(|f| attr(f, "rgb"))
                .and_then(color);
            (child(n, "b").is_some_and(|v| val(v) != Some("0")), ink)
        })
        .collect();
    let fills: Vec<_> = children("fills")
        .map(|n| {
            find(n, "fgColor")
                .and_then(|c| attr(c, "rgb"))
                .and_then(color)
        })
        .collect();
    children("cellXfs")
        .map(|n| {
            let id = |key| {
                attr(n, key)
                    .and_then(|s| s.parse::<usize>().ok())
                    .unwrap_or(0)
            };
            let font = fonts.get(id("fontId"));
            let align = child(n, "alignment")
                .and_then(|a| attr(a, "horizontal"))
                .filter(|s| matches!(*s, "left" | "center" | "right"));
            json!({"bold":font.is_some_and(|f| f.0),"color":font.and_then(|f| f.1.as_ref()),
            "fill":fills.get(id("fillId")), "align":align,"format":format(id("numFmtId"),&custom)})
        })
        .collect()
}

pub(super) fn page(pkg: &mut Package, path: &str) -> Result<Value> {
    let xml = pkg.xml(path)?;
    let doc = parse(&xml)?;
    let styles = styles(&pkg.xml("xl/styles.xml").unwrap_or_default());
    let workbook = pkg.xml("xl/workbook.xml").unwrap_or_default();
    let date1904 = parse(&workbook).ok().is_some_and(|d| {
        find(d.root_element(), "workbookPr")
            .is_some_and(|n| matches!(attr(n, "date1904"), Some("1" | "true")))
    });
    let mut cells = serde_json::Map::new();
    let mut widths = Vec::new();
    let mut merged = Vec::new();
    for n in doc.descendants().filter(Node::is_element) {
        match n.tag_name().name() {
            "col" if widths.len() < 256 => {
                if let (Some(first), Some(last), Some(width)) =
                    (number(n, "min"), number(n, "max"), number(n, "width"))
                {
                    widths.push(
                        json!({"first":first,"last":last,"width":(width*7.+12.).clamp(56.,320.)}),
                    );
                }
            }
            "mergeCell" if merged.len() < 512 => {
                if let Some(range) = attr(n, "ref").filter(|s| s.len() < 32 && s.contains(':')) {
                    merged.push(range);
                }
            }
            "c" => {
                if cells.len() >= 50_000 {
                    pkg.skipped += 1;
                    break;
                }
                let Some(address) = attr(n, "r").filter(|s| {
                    s.len() <= 12
                        && s.bytes()
                            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
                }) else {
                    continue;
                };
                let index = attr(n, "s")
                    .and_then(|s| s.parse::<usize>().ok())
                    .unwrap_or(0);
                let formula = child(n, "f").is_some();
                let kind = match attr(n, "t") {
                    Some("b") => "bool",
                    Some("n") | None => "number",
                    _ => "text",
                };
                if index > 0 || formula || kind == "bool" {
                    cells.insert(
                        address.into(),
                        json!({"style":index,"formula":formula,"kind":kind}),
                    );
                }
            }
            _ => (),
        }
    }
    Ok(
        json!({"kind":"sheet","date1904":date1904,"styles":styles,"cells":cells,"widths":widths,"merged":merged}),
    )
}
