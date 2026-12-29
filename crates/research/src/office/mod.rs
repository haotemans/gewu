//! Read-only, bounded Office display projections from the original package.
//! Keep image bytes out of the search index, citations and model context.
use super::{LIMIT, Result};
use base64::{Engine, engine::general_purpose::STANDARD};
use roxmltree::{Document, Node, ParsingOptions};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::io::{Cursor, Read};
use zip::ZipArchive;

mod print;
pub use print::{OfficeToolsUnavailable, print_pdf};
mod slides;
mod spreadsheet;
mod word;

type Links = HashMap<String, String>;
type Element<'a> = Node<'a, 'a>;

fn parse(xml: &str) -> Result<Document<'_>> {
    Ok(Document::parse_with_options(
        xml,
        ParsingOptions {
            nodes_limit: 500_000,
            ..Default::default()
        },
    )?)
}

fn attr<'a>(n: Element<'a>, name: &str) -> Option<&'a str> {
    n.attributes().find(|a| a.name() == name).map(|a| a.value())
}
fn val(n: Element<'_>) -> Option<&str> {
    attr(n, "val")
}
fn child<'a>(n: Element<'a>, tag: &str) -> Option<Element<'a>> {
    n.children().find(|m| m.has_tag_name(tag))
}
fn find<'a>(n: Element<'a>, tag: &str) -> Option<Element<'a>> {
    n.descendants().find(|m| m.has_tag_name(tag))
}
fn rgb(hex: &str) -> Option<String> {
    (hex.len() == 6 && hex.bytes().all(|b| b.is_ascii_hexdigit())).then(|| format!("#{hex}"))
}
fn number(n: Element, key: &str) -> Option<f64> {
    attr(n, key)?.parse::<f64>().ok().filter(|x| x.is_finite())
}

// Resolve package-internal targets only, never filesystem paths or URLs.
fn target(part: &str, to: &str) -> Option<String> {
    if to.is_empty() || to.len() > 1024 || to.contains([':', '\\', '#', '?', '%', '\0']) {
        return None;
    }
    let mut segments: Vec<&str> = part.split('/').collect();
    segments.pop();
    if to.starts_with('/') {
        segments.clear()
    }
    for chunk in to.split('/') {
        match chunk {
            "" | "." => (),
            ".." => {
                segments.pop()?;
            }
            other => segments.push(other),
        }
    }
    Some(segments.join("/"))
}

struct Package<'a> {
    zip: ZipArchive<Cursor<&'a [u8]>>,
    remaining: usize,
    assets: Vec<String>,
    images: HashMap<String, Option<usize>>,
    image_budget: usize,
    pixels: u32,
    skipped: usize,
}

impl<'a> Package<'a> {
    fn open(data: &'a [u8]) -> Result<Self> {
        let zip = ZipArchive::new(Cursor::new(data))?;
        if zip.len() > 30_000 {
            return Err("too many Office entries".into());
        }
        Ok(Self {
            zip,
            remaining: LIMIT,
            assets: vec![],
            images: HashMap::new(),
            image_budget: 8 * 1024 * 1024,
            pixels: 24_000_000,
            skipped: 0,
        })
    }
    fn bytes(&mut self, name: &str, limit: usize) -> Result<Vec<u8>> {
        let file = self.zip.by_name(name)?;
        let allowed = self.remaining.min(limit);
        if file.size() > allowed as u64 {
            return Err("Office entry too large".into());
        }
        let mut data = Vec::new();
        file.take(allowed as u64 + 1).read_to_end(&mut data)?;
        self.remaining = self.remaining.saturating_sub(data.len());
        if data.len() > allowed {
            return Err("Office entry exceeds budget".into());
        }
        Ok(data)
    }
    fn xml(&mut self, name: &str) -> Result<String> {
        Ok(String::from_utf8(self.bytes(name, LIMIT)?)?)
    }
    fn links(&mut self, part: &str) -> Links {
        let Some((dir, leaf)) = part.rsplit_once('/') else {
            return Links::new();
        };
        let Ok(xml) = self.xml(&format!("{dir}/_rels/{leaf}.rels")) else {
            return Links::new();
        };
        let Ok(doc) = parse(&xml) else {
            return Links::new();
        };
        doc.descendants()
            .filter(|n| n.has_tag_name("Relationship"))
            .filter(|n| matches!(n.attribute("TargetMode"), None | Some("Internal")))
            .filter_map(|n| {
                let id = n.attribute("Id")?;
                if id.len() > 256 {
                    return None;
                }
                Some((id.to_owned(), target(part, n.attribute("Target")?)?))
            })
            .take(8192)
            .collect()
    }

    fn image(&mut self, link: Option<&String>) -> Option<usize> {
        let Some(path) =
            link.filter(|s| s.starts_with("ppt/media/") || s.starts_with("word/media/"))
        else {
            self.skipped += 1;
            return None;
        };
        if let Some(index) = self.images.get(path) {
            return *index;
        }
        let index = self.read_image(path);
        if index.is_none() {
            self.skipped += 1;
        }
        self.images.insert(path.clone(), index);
        index
    }
    fn read_image(&mut self, path: &str) -> Option<usize> {
        if self.assets.len() >= 32 {
            return None;
        }
        let data = self
            .bytes(path, self.image_budget.min(4 * 1024 * 1024))
            .ok()?;
        let (mime, w, h) = image_size(&data)?;
        if w == 0 || h == 0 || w > 8192 || h > 8192 || w.saturating_mul(h) > 16_000_000 {
            return None;
        }
        // Compressed bytes alone do not bound the decoded surfaces.
        self.pixels = self.pixels.checked_sub(w * h)?;
        self.image_budget -= data.len();
        self.assets.push(format!(
            "data:image/{mime};base64,{}",
            STANDARD.encode(data)
        ));
        Some(self.assets.len() - 1)
    }
}

// Check dimensions before handing a bitmap to the native image decoder.
fn image_size(data: &[u8]) -> Option<(&'static str, u32, u32)> {
    if data.starts_with(b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR") {
        return Some((
            "png",
            u32::from_be_bytes(data.get(16..20)?.try_into().ok()?),
            u32::from_be_bytes(data.get(20..24)?.try_into().ok()?),
        ));
    }
    let mut rest = data.strip_prefix(&[0xff, 0xd8])?;
    while rest.first() == Some(&0xff) {
        rest = rest.strip_prefix(&[0xff])?;
        if rest.first() == Some(&0xff) {
            continue;
        }
        let size = u16::from_be_bytes(rest.get(1..3)?.try_into().ok()?) as usize;
        if size < 2 {
            return None;
        }
        match rest[0] {
            0xc0..=0xc3 if size >= 8 => {
                return Some((
                    "jpeg",
                    u16::from_be_bytes(rest.get(6..8)?.try_into().ok()?) as u32,
                    u16::from_be_bytes(rest.get(4..6)?.try_into().ok()?) as u32,
                ));
            }
            0xda | 0xd9 => return None,
            _ => rest = rest.get(1 + size..)?,
        }
    }
    None
}

// The stable index numbers parts by numeric file name. Keep that identity
// while navigating in the actual presentation or workbook order.
fn tabs(pkg: &mut Package, ppt: bool) -> Result<Vec<(usize, String, String)>> {
    let (prefix, manifest, tag) = if ppt {
        ("ppt/slides/slide", "ppt/presentation.xml", "sldId")
    } else {
        ("xl/worksheets/sheet", "xl/workbook.xml", "sheet")
    };
    let mut files = pkg
        .zip
        .file_names()
        .filter_map(|name| {
            let index = name
                .strip_prefix(prefix)?
                .strip_suffix(".xml")?
                .parse::<usize>()
                .ok()?;
            if !ppt && index == 0 {
                return None;
            }
            Some((index, name.to_owned()))
        })
        .collect::<Vec<_>>();
    if files.len() > 4096 {
        return Err("too many Office parts".into());
    }
    files.sort();
    let mut ordered = Vec::new();
    let mut lookup: HashMap<_, _> = files
        .iter()
        .enumerate()
        .map(|(i, (_, s))| (s.as_str(), i))
        .collect();
    if let Ok(xml) = pkg.xml(manifest)
        && let Ok(doc) = parse(&xml)
    {
        let links = pkg.links(manifest);
        for node in doc.descendants().filter(|n| n.has_tag_name(tag)) {
            if let Some(rel) = node
                .attributes()
                .find(|a| a.name() == "id" && a.namespace().is_some())
                && let Some(name) = links.get(rel.value())
                && let Some(part) = lookup.remove(name.as_str())
            {
                let label = if ppt {
                    format!("幻灯片 {}", ordered.len() + 1)
                } else {
                    node.attribute("name")
                        .unwrap_or("工作表")
                        .chars()
                        .take(80)
                        .collect()
                };
                ordered.push((part, label, name.clone()));
            }
        }
    }
    for (part, (n, path)) in files.iter().enumerate() {
        if lookup.contains_key(path.as_str()) {
            let kind = if ppt { "幻灯片" } else { "工作表" };
            ordered.push((part, format!("{kind} {n}"), path.clone()));
        }
    }
    Ok(ordered)
}

fn tab_list(order: &[(usize, String, String)]) -> Value {
    Value::Array(
        order
            .iter()
            .map(|(part, label, _)| json!({"part":part, "label":label}))
            .collect(),
    )
}

/// Read only the manifest and its relationships. Keep the immutable index
/// keys for citations even if the author reordered slides or named sheets.
pub fn navigation(title: &str, data: &[u8]) -> Result<Value> {
    let ext = title.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    if !matches!(ext.as_str(), "pptx" | "xlsx") {
        return Err("document has no tab order".into());
    }
    Ok(tab_list(&tabs(&mut Package::open(data)?, ext == "pptx")?))
}

pub fn display(title: &str, data: &[u8], part: usize, count: usize) -> Result<Value> {
    if !(1..=64).contains(&count) || part > 500_000 {
        return Err("invalid Office range".into());
    }
    let ext = title.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    let mut pkg = Package::open(data)?;
    let mut view = match ext.as_str() {
        "docx" => word::page(&mut pkg, part, count)?,
        "pptx" | "xlsx" if count == 1 => {
            let ppt = ext == "pptx";
            let order = tabs(&mut pkg, ppt)?;
            let (_, _, path) = order
                .iter()
                .find(|v| v.0 == part)
                .ok_or("missing Office part")?;
            let mut page = if ppt {
                slides::page(&mut pkg, path)?
            } else {
                spreadsheet::page(&mut pkg, path)?
            };
            page["tabs"] = tab_list(&order);
            page
        }
        _ => return Err("unsupported Office document".into()),
    };
    view["assets"] = Value::Array(pkg.assets.into_iter().map(Value::String).collect());
    view["omitted"] = json!(pkg.skipped);
    view["part"] = json!(part);
    Ok(view)
}
