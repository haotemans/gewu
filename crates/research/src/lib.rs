//! Read-only document extraction. No macros, embedded programs or remote links run.
mod docx;
pub mod office;
mod office_math;
mod process;
use process::document_tool;
pub use process::local_tool;

use biblatex::{Bibliography, ChunksExt};
use serde_json::{Value, json};
use std::{
    io::{Cursor, Read},
    process::Command,
};
type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;
pub struct Part {
    pub label: String,
    pub text: String,
    pub metadata: Value,
}
fn part(label: String, text: String) -> Part {
    Part {
        label,
        text,
        metadata: Value::Null,
    }
}
const LIMIT: usize = 64 * 1024 * 1024;

pub fn extract(title: &str, data: &[u8], ocr: Option<&str>) -> Result<Vec<Part>> {
    let ext = title.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    if let Some(lang) = ocr
        && (lang.is_empty()
            || !lang
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '+')))
    {
        return Err("invalid OCR language".into());
    }
    match ext.as_str() {
        "pdf" => pdf(data, ocr),
        "docx" | "xlsx" | "pptx" => office(data, &ext),
        "bib" => bib(std::str::from_utf8(data)?),
        "tex" | "txt" | "csv" => Ok(vec![part(title.into(), std::str::from_utf8(data)?.into())]),
        "png" | "jpg" | "jpeg" | "tiff" => {
            let tmp = tempfile::NamedTempFile::new()?;
            std::fs::write(tmp.path(), data)?;
            Ok(vec![part(
                title.into(),
                recognize(tmp.path(), ocr.ok_or("select OCR language")?)?,
            )])
        }
        _ => Err("unsupported document format".into()),
    }
}
fn bib(s: &str) -> Result<Vec<Part>> {
    let b = Bibliography::parse(s)?;
    b.iter()
        .map(|entry| {
            let field = |k: &str| entry.get(k).map(|v| v.format_verbatim());
            // Preserve the pre-normalized field for comparisons. Keep the
            // legacy display/search field for existing literature queries.
            let doi_raw = field("doi");
            let doi = doi_raw.as_deref().map(|s| {
                s.trim()
                    .trim_start_matches("https://doi.org/")
                    .to_lowercase()
            });
            Ok(Part {
                label: entry.key.clone(),
                text: entry.to_bibtex_string()?,
                metadata: json!({"key":entry.key,"title":field("title"),
                    "author":field("author"),"year":field("year"),"doi":doi,"doi_raw":doi_raw}),
            })
        })
        .collect()
}
fn run(c: &mut Command) -> Result<String> {
    let out = c.output()?;
    if !out.status.success() || out.stdout.len() > LIMIT {
        return Err(format!("failed or oversized output from {:?}", c.get_program()).into());
    }
    Ok(String::from_utf8(out.stdout)?)
}
fn recognize(path: &std::path::Path, lang: &str) -> Result<String> {
    run(document_tool("tesseract")
        .arg(path)
        .args(["stdout", "-l", lang]))
}
fn pdf(data: &[u8], ocr: Option<&str>) -> Result<Vec<Part>> {
    let root = tempfile::tempdir()?;
    let path = root.path().join("source.pdf");
    std::fs::write(&path, data)?;
    let info = run(document_tool("pdfinfo").env("LC_ALL", "C").arg(&path))?;
    let text = run(document_tool("pdftotext")
        .args(["-layout", "-enc", "UTF-8"])
        .arg(&path)
        .arg("-"))?;
    let mut out = vec![];
    for (i, page) in text.split_terminator('\x0c').enumerate() {
        let text = if let Some(lang) = ocr
            && page.trim().is_empty()
        {
            let n = (i + 1).to_string();
            run(document_tool("pdftoppm")
                .args([
                    "-scale-to",
                    "2400",
                    "-singlefile",
                    "-png",
                    "-f",
                    &n,
                    "-l",
                    &n,
                ])
                .arg(&path)
                .arg(root.path().join("page")))?;
            recognize(&root.path().join("page.png"), lang)?
        } else {
            page.to_owned()
        };
        out.push(Part {
            label: format!("Page {}", i + 1),
            text,
            metadata: if i == 0 {
                json!({"pdfinfo":info})
            } else {
                Value::Null
            },
        });
    }
    Ok(out)
}
fn office(data: &[u8], ext: &str) -> Result<Vec<Part>> {
    let mut archive = zip::ZipArchive::new(Cursor::new(data))?;
    let mut remaining = LIMIT;
    let mut names = vec![];
    for name in archive.file_names() {
        let order = match ext {
            "docx" if name == "word/document.xml" => Some(1),
            "xlsx" if name == "xl/sharedStrings.xml" => Some(0),
            "xlsx" => name
                .strip_prefix("xl/worksheets/sheet")
                .and_then(|n| n.strip_suffix(".xml")?.parse::<usize>().ok()),
            "pptx" => name
                .strip_prefix("ppt/slides/slide")
                .and_then(|n| n.strip_suffix(".xml")?.parse::<usize>().ok()),
            _ => None,
        };
        if let Some(n) = order {
            names.push((n, name.to_owned()))
        }
    }
    names.sort();
    let mut shared: Vec<String> = vec![];
    let mut parts = vec![];
    for (n, name) in names {
        let mut xml = String::new();
        archive
            .by_name(&name)?
            .take(remaining as u64 + 1)
            .read_to_string(&mut xml)?;
        remaining = remaining
            .checked_sub(xml.len())
            .ok_or("oversize Office XML")?;
        if ext == "docx" {
            return docx::paragraphs(&xml);
        }
        let doc = roxmltree::Document::parse(&xml)?;
        let elements = |tag: &'static str| doc.descendants().filter(move |x| x.has_tag_name(tag));
        let text = |node: roxmltree::Node| {
            node.descendants()
                .filter(|x| x.has_tag_name("t"))
                .filter_map(|x| x.text())
                .collect::<String>()
        };
        match ext {
            "pptx" => parts.push(part(
                format!("Slide {n}"),
                elements("p").map(text).collect::<Vec<_>>().join("\n"),
            )),
            _ if n == 0 => shared = elements("si").map(text).collect(),
            _ => {
                let mut sheet = String::new();
                for row in elements("row") {
                    for cell in row.children().filter(|x| x.has_tag_name("c")) {
                        let v = cell
                            .children()
                            .find(|x| x.has_tag_name("v"))
                            .and_then(|x| x.text())
                            .unwrap_or("");
                        let value = match cell.attribute("t") {
                            Some("s") => shared
                                .get(v.parse::<usize>()?)
                                .ok_or("bad shared string index")?
                                .clone(),
                            Some("inlineStr") => text(cell),
                            _ => v.into(),
                        };
                        remaining = remaining
                            .checked_sub(value.len())
                            .ok_or("oversize worksheet")?;
                        sheet.push_str(cell.attribute("r").unwrap_or(""));
                        sheet.push('=');
                        sheet.push_str(&value);
                        sheet.push('\t');
                    }
                    sheet.push('\n');
                }
                parts.push(part(format!("Sheet {n}"), sheet))
            }
        }
    }
    Ok(parts)
}
pub mod page;
