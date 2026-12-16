//! Poppler's bitmap and text boxes share the MediaBox, at zero rotation.
//! Keep top-down display coordinates separate from PDF-space annotations.
use super::*;
use base64::{Engine as _, engine::general_purpose::STANDARD};

pub struct Page {
    root: tempfile::TempDir,
    number: String,
    pub layout: Value,
}

/// The external PDF utility could not start. This is distinct from a
/// malformed PDF, an exit status from Poppler, or temporary file I/O.
#[derive(Debug)]
pub struct PdfToolsUnavailable;

impl std::fmt::Display for PdfToolsUnavailable {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("PDF command tools are unavailable")
    }
}

impl std::error::Error for PdfToolsUnavailable {}

fn page_count(info: &str) -> Result<u32> {
    let mut counts = info.lines().filter_map(|s| s.strip_prefix("Pages:"));
    let count = counts.next().ok_or("missing page count")?.trim().parse()?;
    if count == 0 || counts.next().is_some() {
        return Err("invalid PDF page count".into());
    }
    Ok(count)
}

fn geometry(xml: &str, info: &str) -> Result<Value> {
    let xml = xml
        .split_once("<doc>")
        .ok_or("no PDF layout")?
        .1
        .split_once("</doc>")
        .ok_or("bad layout")?
        .0;
    let parsed = roxmltree::Document::parse(xml)?;
    let page = parsed.root_element();
    let number = |node: roxmltree::Node<'_, '_>, key: &str| -> Result<f64> {
        let n: f64 = node.attribute(key).ok_or("missing dimension")?.parse()?;
        if !n.is_finite() {
            return Err("invalid dimension".into());
        }
        Ok(n)
    };
    let w = number(page, "width")?;
    let h = number(page, "height")?;
    if w <= 0.0 || h <= 0.0 || !(0.05..=20.).contains(&(w / h)) {
        return Err("unsupported page dimensions".into());
    }
    let pages = page_count(info)?;
    let attr = |key: &str| {
        info.lines()
            .filter(|s| s.starts_with("Page "))
            .find_map(|s| s.split_once(key).map(|(_, v)| v.trim()))
    };
    let rotation: i32 = attr("rot:").ok_or("missing rotation")?.parse()?;
    let media = attr("MediaBox:")
        .ok_or("missing box")?
        .split_whitespace()
        .map(str::parse::<f64>)
        .collect::<std::result::Result<Vec<_>, _>>()?;
    let [x, y, x1, y1] = media.as_slice() else {
        return Err("bad PDF box".into());
    };
    if media.iter().any(|v| !v.is_finite())
        || (x1 - x - w).abs() > 0.02
        || (y1 - y - h).abs() > 0.02
    {
        return Err("inconsistent page boxes".into());
    }
    let mut words = vec![];
    // Rotated pages may be viewed, but never manufacture unrotated anchors.
    if rotation == 0 {
        for (line, node) in page
            .descendants()
            .filter(|n| n.has_tag_name("line"))
            .enumerate()
        {
            for word in node.children().filter(|n| n.has_tag_name("word")) {
                let text = word.text().unwrap_or("");
                let left = number(word, "xMin")?;
                let right = number(word, "xMax")?;
                let top = number(word, "yMin")?;
                let bottom = number(word, "yMax")?;
                if text.trim().is_empty() || left >= right || top >= bottom {
                    continue;
                }
                if words.len() >= 20000 {
                    return Err("oversized text layer".into());
                }
                words.push(json!({"line":line,"text":text,"left":left,"right":right,"top":top,"bottom":bottom}));
            }
        }
    }
    Ok(
        json!({"width":if rotation%180==0{w}else{h},"height":if rotation%180==0{h}else{w},
        "x":x,"y":y,"rotation":rotation,"pages":pages,"words":words}),
    )
}

// Keep child output off the heap until checked. Each renderer is short lived;
// a corrupt document should not hold a page worker indefinitely.
fn output(cmd: &mut Command) -> Result<String> {
    use std::{
        io::{ErrorKind, Seek},
        process::Stdio,
        time::{Duration, Instant},
    };
    let mut file = tempfile::tempfile()?;
    let mut child = cmd
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .stdout(file.try_clone()?)
        .spawn()
        .map_err(|e| -> Box<dyn std::error::Error + Send + Sync> {
            if matches!(e.kind(), ErrorKind::NotFound | ErrorKind::PermissionDenied) {
                Box::new(PdfToolsUnavailable)
            } else {
                Box::new(e)
            }
        })?;
    let start = Instant::now();
    loop {
        if let Some(status) = child.try_wait()? {
            if !status.success() {
                return Err("PDF tool failed".into());
            }
            break;
        }
        if start.elapsed() > Duration::from_secs(20) || file.metadata()?.len() > LIMIT as u64 {
            let _ = child.kill();
            let _ = child.wait();
            return Err("PDF tool exceeded resource limit".into());
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    if file.metadata()?.len() > LIMIT as u64 {
        return Err("oversized PDF output".into());
    }
    file.rewind()?;
    let mut result = String::new();
    file.read_to_string(&mut result)?;
    Ok(result)
}

fn tool(name: &str) -> Command {
    let mut c = Command::new(name);
    c.env_remove("OPENAI_API_KEY")
        .env_remove("DEEPSEEK_API_KEY")
        .env("LC_ALL", "C");
    c
}

impl Page {
    pub fn load(data: &[u8], index: u32) -> Result<Self> {
        Self::open(data, index, false)
    }

    /// Recover a saved position only. Never clamp explicit page or citation requests.
    pub fn resume(data: &[u8], index: u32) -> Result<Self> {
        Self::open(data, index, true)
    }

    fn open(data: &[u8], mut index: u32, resume: bool) -> Result<Self> {
        if !data.starts_with(b"%PDF-") {
            return Err("PDF required".into());
        }
        let root = tempfile::tempdir()?;
        let path = root.path().join("source.pdf");
        std::fs::write(&path, data)?;
        // pdfinfo rejects an out-of-range -f, so probe the count on the same
        // immutable file first. Never use an arbitrary rendering error as a
        // signal to replace the requested page with another one.
        if resume && index > 0 {
            let info = output(tool("pdfinfo").arg(&path))?;
            index = index.min(page_count(&info)? - 1);
        }
        let number = index.checked_add(1).ok_or("bad page")?.to_string();
        let range = ["-f", &number, "-l", &number];
        let info = output(tool("pdfinfo").args(range).arg("-box").arg(&path))?;
        let xml = output(
            tool("pdftotext")
                .args(range)
                .args(["-bbox-layout", "-enc", "UTF-8"])
                .arg(&path)
                .arg("-"),
        )?;
        let mut layout = geometry(&xml, &info)?;
        if index as u64 >= layout["pages"].as_u64().unwrap_or(0) {
            return Err("page out of range".into());
        }
        layout["index"] = json!(index);
        Ok(Self {
            root,
            number,
            layout,
        })
    }
    pub fn render(mut self) -> Result<Value> {
        let dir = self.root.path();
        output(
            tool("pdftoppm")
                .args([
                    "-scale-to",
                    "1600",
                    "-singlefile",
                    "-png",
                    "-f",
                    &self.number,
                    "-l",
                    &self.number,
                ])
                .arg(dir.join("source.pdf"))
                .arg(dir.join("page")),
        )?;
        let image = std::fs::read(dir.join("page.png"))?;
        if image.len() > 16 * 1024 * 1024 || !image.starts_with(b"\x89PNG") {
            return Err("invalid page image".into());
        }
        self.layout["src"] = json!(format!("data:image/png;base64,{}", STANDARD.encode(image)));
        Ok(self.layout)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_ambiguous_or_empty_page_counts() {
        for info in ["", "Pages: 0", "Pages: -3", "Pages: 4\nPages: 9"] {
            assert!(page_count(info).is_err());
        }
        assert_eq!(page_count("Pages:    3").unwrap(), 3);
    }

    #[test]
    fn text_layer_preserves_offsets_and_rejects_mismatched_boxes() -> Result<()> {
        let xml = r#"<doc><page width="200" height="300"><line><word xMin="12" xMax="40" yMin="5" yMax="19">a &amp; b</word></line></page></doc>"#;
        let info = "Pages: 3\nPage 2 rot: 0\nPage 2 MediaBox: 10 -30 210 270";
        let g = geometry(xml, info)?;
        assert_eq!(g["words"][0]["text"], "a & b");
        assert_eq!(g["x"], 10.);
        assert!(geometry(xml, &info.replace("210", "211")).is_err());
        assert_eq!(
            geometry(xml, &info.replace("rot: 0", "rot: 90"))?["words"],
            json!([])
        );
        Ok(())
    }
}
