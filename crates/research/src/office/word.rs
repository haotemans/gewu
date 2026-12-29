//! Paragraph-level typography and pictures, keyed by the existing part index.
use super::*;
use crate::docx;

fn prop<'a>(n: Element<'a>, name: &str) -> Option<&'a str> {
    val(child(n, name)?)
}

fn enabled(node: Option<Element>, tag: &str) -> Option<bool> {
    Some(!matches!(
        val(child(node?, tag)?),
        Some("off" | "false" | "0" | "none")
    ))
}

fn size(props: Element) -> Option<f64> {
    prop(props, "sz")?
        .parse::<u16>()
        .ok()
        .map(|v| (f64::from(v) / 2.).clamp(6., 72.))
}

fn highlight(name: &str) -> Option<&'static str> {
    match name {
        "yellow" => Some("#FFF3A1"),
        "green" => Some("#B8F4BA"),
        "cyan" => Some("#B8F4FF"),
        "magenta" => Some("#FFC4FB"),
        "red" => Some("#FFBDBD"),
        "blue" => Some("#BBD7FF"),
        "lightGray" => Some("#E7EAF0"),
        "darkGray" => Some("#9298A4"),
        _ => None,
    }
}

fn pictures(pkg: &mut Package, links: &Links, p: Element) -> Vec<Value> {
    let mut images = vec![];
    for drawing in p
        .descendants()
        .filter(|n| n.has_tag_name("drawing"))
        .take(16)
    {
        if drawing.ancestors().take(64).any(docx::removed) {
            continue;
        }
        let link = find(drawing, "blip")
            .and_then(|n| attr(n, "embed"))
            .and_then(|id| links.get(id));
        let Some(asset) = pkg.image(link) else {
            continue;
        };
        let extent = find(drawing, "extent");
        let dim = |key| {
            extent
                .and_then(|n| number(n, key))
                .map(|v| (v / 9525.).clamp(1., 4000.))
        };
        let alt = find(drawing, "docPr")
            .and_then(|n| attr(n, "descr"))
            .unwrap_or("")
            .chars()
            .take(140)
            .collect::<String>();
        images.push(json!({"asset":asset, "width":dim("cx"), "height":dim("cy"), "alt":alt}));
    }
    images
}

#[derive(Default)]
struct Numbering {
    formats: HashMap<(String, usize), (String, usize)>,
    counts: HashMap<String, [usize; 9]>,
}
impl Numbering {
    fn load(xml: &str) -> Self {
        let mut out = Self::default();
        if let Ok(doc) = parse(xml) {
            let root = doc.root_element();
            let mut formats = HashMap::new();
            for def in root
                .children()
                .filter(|n| n.has_tag_name("abstractNum"))
                .take(2048)
            {
                let Some(id) = attr(def, "abstractNumId") else {
                    continue;
                };
                for lvl in def.children().filter(|n| n.has_tag_name("lvl")).take(9) {
                    let level = attr(lvl, "ilvl")
                        .and_then(|s| s.parse::<usize>().ok())
                        .unwrap_or(0);
                    let start = prop(lvl, "start")
                        .and_then(|s| s.parse::<u16>().ok())
                        .unwrap_or(1);
                    let kind = prop(lvl, "numFmt").unwrap_or("decimal");
                    if kind.len() <= 32 {
                        formats.insert((id, level), (kind, usize::from(start)));
                    }
                }
            }
            for n in root.children().filter(|n| n.has_tag_name("num")).take(2048) {
                let Some(id) = attr(n, "numId").filter(|s| s.len() < 32) else {
                    continue;
                };
                let Some(original) = prop(n, "abstractNumId").filter(|s| s.len() < 32) else {
                    continue;
                };
                for i in 0..9 {
                    if let Some(&(kind, start)) = formats.get(&(original, i)) {
                        out.formats
                            .insert((id.to_string(), i), (kind.to_string(), start));
                    }
                }
            }
        }
        out
    }
    fn next(&mut self, props: &[Element], style: &str) -> (String, usize) {
        let num = props.iter().find_map(|n| child(*n, "numPr"));
        let level = num
            .and_then(|n| prop(n, "ilvl"))
            .and_then(|v| v.parse::<usize>().ok())
            .unwrap_or(0)
            .min(8);
        let id = num.and_then(|n| prop(n, "numId")).unwrap_or(style);
        if id == "0"
            || id.len() >= 64
            || (num.is_none() && !style.contains("listbullet") && !style.contains("listnumber"))
        {
            return (String::new(), 0);
        }
        let (kind, start) = self
            .formats
            .get(&(id.to_owned(), level))
            .map(|(fmt, n)| (fmt.as_str(), *n))
            .unwrap_or((
                if style.contains("bullet") {
                    "bullet"
                } else {
                    "decimal"
                },
                1,
            ));
        if kind == "bullet" {
            return (["•", "◦", "▪"][level % 3].to_owned(), level);
        }
        if kind == "none" {
            return (String::new(), 0);
        }
        let counts = self.counts.entry(id.to_owned()).or_default();
        counts[level + 1..].fill(0);
        let n = counts[level] + start;
        counts[level] += 1;
        let label = match kind {
            "lowerLetter" | "upperLetter" if (1..=26).contains(&n) => format!(
                "{}.",
                char::from(if kind == "lowerLetter" { b'a' } else { b'A' } + n as u8 - 1)
            ),
            _ => format!("{n}."),
        };
        (label, level)
    }
}

fn styles<'a>(root: Element<'a>) -> HashMap<&'a str, Element<'a>> {
    root.children()
        .filter(|n| n.has_tag_name("style"))
        .filter_map(|n| Some((attr(n, "styleId")?, n)))
        .collect()
}

fn chain<'a>(table: &HashMap<&'a str, Element<'a>>, name: &'a str) -> Vec<Element<'a>> {
    let mut result = vec![];
    let mut id = name;
    while let Some(&n) = table.get(id) {
        if result.len() == 12 || result.contains(&n) {
            break;
        }
        result.push(n);
        let Some(base) = prop(n, "basedOn") else {
            break;
        };
        id = base;
    }
    result
}

// Some hand-formatted study sheets have no heading styles. Recognize
// short display text consistently, including headings outside this window.
// Avoid scanning nested content or treating a large table cell as a heading.
fn visual_level(p: Element, inherited: &[Element]) -> Option<u8> {
    if p.range().len() > 5000 || p.ancestors().take(64).any(|n| n.has_tag_name("tc")) {
        return None;
    }
    let mut length = 0;
    let mut first = None;
    for run in p.children().filter(|n| n.has_tag_name("r")) {
        for text in run
            .children()
            .filter(|n| n.has_tag_name("t"))
            .filter_map(|n| n.text())
        {
            if text.trim().is_empty() {
                continue;
            }
            first.get_or_insert(run);
            length += text.chars().count();
            if length > 90 {
                return None;
            }
        }
    }
    let direct = child(first?, "rPr");
    let font = || inherited.iter().filter_map(|s| child(*s, "rPr"));
    let pt = direct.and_then(size).or_else(|| font().find_map(size))?;
    let bold = enabled(direct, "b")
        .or_else(|| font().find_map(|s| enabled(Some(s), "b")))
        .unwrap_or(false);
    if pt >= 18. {
        Some(1)
    } else if pt >= 14. && bold {
        Some(2)
    } else {
        None
    }
}

fn run_details(
    doc: &Document,
    p: Element,
    table: &HashMap<&str, Element>,
) -> Result<(Value, Option<f64>)> {
    let mut runs = Vec::new();
    let mut first_size = None;
    for (id, start, end) in docx::display_runs(p)?.into_iter().take(2048) {
        let Some(node) = doc.get_node(id) else {
            continue;
        };
        if node.has_tag_name("oMath") {
            runs.push(json!({"start":start,"end":end,"math":true}));
            continue;
        }
        let direct = child(node, "rPr");
        let style = direct
            .and_then(|r| prop(r, "rStyle"))
            .and_then(|id| table.get(id))
            .and_then(|s| child(*s, "rPr"));
        let property = |key| {
            direct
                .and_then(|r| prop(r, key))
                .or_else(|| style.and_then(|r| prop(r, key)))
        };
        let flag = |key| enabled(direct, key).or_else(|| enabled(style, key));
        if first_size.is_none() {
            first_size = direct.and_then(size).or_else(|| style.and_then(size));
        }
        let mut span = json!({"start":start, "end":end});
        for (name, key) in [
            ("bold", "b"),
            ("italic", "i"),
            ("underline", "u"),
            ("strike", "strike"),
        ] {
            if let Some(v) = flag(key) {
                span[name] = json!(v);
            }
        }
        if let Some(color) = property("color").and_then(rgb) {
            span["color"] = json!(color);
        }
        if let Some(fill) = property("highlight").and_then(highlight) {
            span["highlight"] = json!(fill);
        }
        if let Some(v @ ("subscript" | "superscript")) = property("vertAlign") {
            span["vertical"] = json!(v);
        }
        if span.as_object().is_some_and(|s| s.len() > 2) {
            runs.push(span);
        }
    }
    Ok((Value::Array(runs), first_size))
}

pub(super) fn page(pkg: &mut Package, part: usize, count: usize) -> Result<Value> {
    let path = "word/document.xml";
    let xml = pkg.xml(path)?;
    let doc = parse(&xml)?;
    let style_xml = pkg.xml("word/styles.xml").unwrap_or_default();
    let style_doc = parse(&style_xml).ok();
    let table = style_doc
        .as_ref()
        .map(|d| styles(d.root_element()))
        .unwrap_or_default();
    let mut numbering = Numbering::load(&pkg.xml("word/numbering.xml").unwrap_or_default());
    let links = pkg.links(path);
    let mut paragraphs = vec![];
    let mut outline = vec![];
    let mut hidden_until = 0;
    let mut index = 0;
    for p in doc.descendants().filter(Node::is_element) {
        let range = p.range();
        if range.start >= hidden_until && docx::removed(p) {
            hidden_until = range.end;
        }
        if !p.has_tag_name("p") {
            continue;
        }
        let pos = index;
        index += 1;
        if range.start < hidden_until {
            continue;
        }
        let direct = child(p, "pPr");
        let id = direct
            .and_then(|n| prop(n, "pStyle"))
            .filter(|v| v.len() < 128)
            .unwrap_or("Normal");
        let inherited = chain(&table, id);
        let style = inherited
            .first()
            .and_then(|n| prop(*n, "name"))
            .unwrap_or(id)
            .chars()
            .take(96)
            .filter(|c| !c.is_whitespace())
            .collect::<String>()
            .to_lowercase();
        let props: Vec<_> = direct
            .into_iter()
            .chain(inherited.iter().filter_map(|s| child(*s, "pPr")))
            .collect();
        let (marker, depth) = numbering.next(&props, &style);
        let level = props
            .iter()
            .find_map(|n| prop(*n, "outlineLvl"))
            .and_then(|s| s.parse::<u8>().ok())
            .filter(|v| *v < 9)
            .map(|v| v + 1)
            .or_else(|| {
                style
                    .strip_prefix("heading")
                    .or_else(|| style.strip_prefix("标题"))
                    .and_then(|n| n.parse::<u8>().ok())
            })
            .or_else(|| matches!(style.as_str(), "title" | "标题").then_some(1))
            .filter(|level| (1..=9).contains(level))
            .or_else(|| visual_level(p, &inherited));
        if level.is_some() && outline.len() < 300 {
            outline.push(json!({"part":pos,"level":level}));
        }
        if pos < part || pos >= part + count {
            continue;
        }
        let font: Vec<_> = inherited.iter().filter_map(|n| child(*n, "rPr")).collect();
        let (runs, run_size) = run_details(&doc, p, &table)?;
        let pt = run_size.or_else(|| font.iter().find_map(|n| size(*n)));
        let bold = font
            .iter()
            .find_map(|n| enabled(Some(*n), "b"))
            .unwrap_or(false);
        let color = font.iter().find_map(|n| prop(*n, "color").and_then(rgb));
        let italic = font
            .iter()
            .find_map(|n| enabled(Some(*n), "i"))
            .unwrap_or(false);
        let align = match props.iter().find_map(|n| prop(*n, "jc")) {
            Some("center") => "center",
            Some("right" | "end") => "right",
            _ => "left",
        };
        let twips = |tag, key| {
            props
                .iter()
                .find_map(|n| number(child(*n, tag)?, key))
                .map(|v| (v / 15.).clamp(0., 100.))
        };
        let cell = p
            .ancestors()
            .take(64)
            .find(|n| n.has_tag_name("tc"))
            .and_then(|n| child(n, "tcPr"));
        let shade = |n| attr(child(n, "shd")?, "fill").and_then(rgb);
        let columns: Vec<f64> = p
            .ancestors()
            .take(64)
            .find(|n| n.has_tag_name("tbl"))
            .and_then(|n| child(n, "tblGrid"))
            .into_iter()
            .flat_map(|n| n.children())
            .filter(|n| n.has_tag_name("gridCol"))
            .take(64)
            .map(|n| number(n, "w").unwrap_or(1.).clamp(1., 100000.))
            .collect();
        let merge = cell.and_then(|n| child(n, "vMerge")).map(|n| {
            if val(n) == Some("restart") {
                "start"
            } else {
                "continue"
            }
        });
        paragraphs.push(
            json!({"part":pos, "level":level, "size":pt, "bold":bold, "italic":italic,
            "color":color, "fill":props.iter().find_map(|n| shade(*n)), "align":align,
            "before":twips("spacing","before"), "after":twips("spacing","after"),
            "indent":twips("ind","left"), "marker":marker,"depth":depth,
            "cellFill":cell.and_then(shade),"columns":columns,"merge":merge,"runs":runs,
            "pictures":pictures(pkg,&links,p)}),
        );
    }
    if part >= index {
        return Err("missing paragraph".into());
    }
    Ok(json!({"kind":"word","paragraphs":paragraphs,"outline":outline}))
}
