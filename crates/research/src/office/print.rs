//! Optional, explicit local print layout. This path never runs on import.
//! Only ordinary static OOXML documents are passed to the local converter.
use super::*;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

#[derive(Debug)]
pub struct OfficeToolsUnavailable;
impl std::fmt::Display for OfficeToolsUnavailable {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("LibreOffice is unavailable")
    }
}
impl std::error::Error for OfficeToolsUnavailable {}

// Resolve the optional helper from installed locations. Do not use the
// document directory or a path supplied by the client.
fn executable() -> Result<PathBuf> {
    #[cfg(windows)]
    for var in ["ProgramW6432", "ProgramFiles", "ProgramFiles(x86)"] {
        if let Some(root) = std::env::var_os(var) {
            let path = Path::new(&root)
                .join("LibreOffice")
                .join("program")
                .join("soffice.com");
            if path.is_absolute() && path.is_file() {
                return Ok(path);
            }
        }
    }
    #[cfg(target_os = "macos")]
    {
        let path = PathBuf::from("/Applications/LibreOffice.app/Contents/MacOS/soffice");
        if path.is_file() {
            return Ok(path);
        }
    }
    if let Some(path) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path).filter(|p| p.is_absolute()) {
            let file = dir.join(if cfg!(windows) {
                "soffice.com"
            } else {
                "soffice"
            });
            if file.is_file() {
                return Ok(file);
            }
        }
    }
    Err(OfficeToolsUnavailable.into())
}

// Spreadsheet writers encode an ordinary filter or print area as a
// defined name. Only accept local cell ranges, never arbitrary expressions.
fn static_range(n: Element) -> bool {
    if !matches!(
        n.attribute("name"),
        Some("_xlnm._FilterDatabase" | "_xlnm.Print_Area" | "_xlnm.Print_Titles")
    ) {
        return false;
    }
    let Some((sheet, range)) = n.text().and_then(|s| s.split_once('!')) else {
        return false;
    };
    !sheet.is_empty()
        && sheet
            .chars()
            .all(|c| c.is_alphanumeric() || " '-_".contains(c))
        && !range.is_empty()
        && range
            .bytes()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || matches!(b, b'$' | b':'))
}

fn static_xml(data: &[u8], excel: bool) -> Result<()> {
    let doc = parse(std::str::from_utf8(data)?)?;
    for n in doc.descendants().filter(Node::is_element) {
        let name = n.tag_name().name();
        if excel && name == "definedName" && static_range(n) {
            continue;
        }
        if matches!(
            name,
            "oleObject"
                | "OLEObject"
                | "object"
                | "control"
                | "externalLink"
                | "externalReferences"
                | "connection"
                | "ddeLink"
                | "altChunk"
                | "attachedTemplate"
                | "subDoc"
                | "webPr"
                | "dataSource"
                | "hlinkClick"
                | "hyperlink"
                | "fldSimple"
        ) || (excel
            && matches!(
                name,
                "f" | "formula" | "definedName" | "formula1" | "formula2"
            ))
        {
            return Err("use the built-in reader for dynamic Office content".into());
        }
        if name == "instrText" && !matches!(n.text().unwrap_or("").trim(), "PAGE" | "NUMPAGES") {
            return Err("unsupported field".into());
        }
        for a in n.attributes() {
            if name == "idmap"
                && a.name() == "data"
                && a.value().bytes().all(|c| c.is_ascii_digit() || c == b',')
            {
                continue;
            }
            if (a.name() == "TargetMode" && a.value() != "Internal")
                || (a.name() == "Target"
                    && (a.value().contains([':', '\\', '%']) || a.value().starts_with("//")))
                || matches!(a.name(), "href" | "src" | "data" | "codebase")
                || (a.name() == "ContentType"
                    && a.value().to_ascii_lowercase().contains("macroenabled"))
            {
                return Err("external or active Office content".into());
            }
        }
    }
    Ok(())
}

fn static_package(ext: &str, data: &[u8]) -> Result<()> {
    let entry = match ext {
        "docx" => "word/document.xml",
        "pptx" => "ppt/presentation.xml",
        "xlsx" => "xl/workbook.xml",
        _ => return Err("unsupported print format".into()),
    };
    let mut package = Package::open(data)?;
    if package.zip.len() > 4096
        || package.zip.index_for_name(entry).is_none()
        || package.zip.index_for_name("[Content_Types].xml").is_none()
    {
        return Err("invalid Office package".into());
    }
    let paths = package
        .zip
        .file_names()
        .map(str::to_owned)
        .collect::<Vec<_>>();
    for name in paths {
        if name.len() > 512
            || name.starts_with('/')
            || name.contains([':', '\\', '%'])
            || name.split('/').any(|s| {
                matches!(
                    s,
                    "." | ".." | "embeddings" | "activeX" | "externalLinks" | "macros"
                )
            })
        {
            return Err("unsupported package path".into());
        }
        if name.ends_with('/') {
            continue;
        }
        let bytes = package.bytes(&name, 24 * 1024 * 1024)?;
        if name.ends_with(".xml") || name.ends_with(".rels") {
            static_xml(&bytes, ext == "xlsx")?;
        } else if name.starts_with("ppt/printerSettings/printerSettings")
            && name.ends_with(".bin")
            && bytes.len() <= 65536
        {
            continue;
        } else if !matches!(
            name.rsplit('.').next(),
            Some("png" | "jpeg" | "jpg" | "PNG" | "JPEG" | "JPG")
        ) || !image_size(&bytes)
            .is_some_and(|(_, w, h)| w.saturating_mul(h) <= 24_000_000)
        {
            return Err("unsupported or embedded Office object".into());
        }
    }
    Ok(())
}

// Use a fresh profile and private working directory for each conversion.
// Explicitly opt out of macro execution and automatic link updates.
const PREFS: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry">
 <item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop></item>
 <item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="DisableMacrosExecution" oor:op="fuse"><value>true</value></prop></item>
 <item oor:path="/org.openoffice.Office.Writer/Content/Update"><prop oor:name="Link" oor:op="fuse"><value>2</value></prop></item>
 <item oor:path="/org.openoffice.Office.Calc/Content/Update"><prop oor:name="Link" oor:op="fuse"><value>2</value></prop></item>
</oor:items>"#;

fn convert(office: PathBuf, dir: &Path, source: &Path) -> Result<()> {
    let profile = dir.join("profile");
    std::fs::create_dir_all(profile.join("user"))?;
    std::fs::write(
        profile.join("user").join("registrymodifications.xcu"),
        PREFS,
    )?;
    let uri = url::Url::from_directory_path(&profile).map_err(|_| "invalid profile directory")?;
    let mut command = Command::new(office);
    command
        .current_dir(dir)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .env_clear()
        .env("HOME", dir)
        .env("USERPROFILE", dir)
        .env("TMPDIR", dir)
        .env("TEMP", dir)
        .env("TMP", dir)
        .env("SAL_USE_VCLPLUGIN", "svp")
        .arg(format!("-env:UserInstallation={uri}"))
        .args([
            "--headless",
            "--nologo",
            "--nodefault",
            "--norestore",
            "--convert-to",
            "pdf",
            "--outdir",
        ])
        .arg(dir)
        .arg(source);
    for key in [
        "PATH",
        "LANG",
        "LC_ALL",
        "SystemRoot",
        "WINDIR",
        "SystemDrive",
        "ProgramFiles",
        "ProgramW6432",
        "ProgramFiles(x86)",
        "COMSPEC",
        "PATHEXT",
        "XDG_DATA_DIRS",
        "FONTCONFIG_PATH",
        "FONTCONFIG_FILE",
        "LD_LIBRARY_PATH",
    ] {
        if let Some(value) = std::env::var_os(key) {
            command.env(key, value);
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let mut child = command.spawn().map_err(|_| OfficeToolsUnavailable)?;
    let start = Instant::now();
    loop {
        if let Some(status) = child.try_wait()? {
            if !status.success() {
                return Err("conversion failed".into());
            }
            return Ok(());
        }
        if start.elapsed() > Duration::from_secs(45) {
            let _ = child.kill();
            let _ = child.wait();
            return Err("print layout timed out".into());
        }
        std::thread::sleep(Duration::from_millis(60));
    }
}

pub fn print_pdf(title: &str, data: &[u8]) -> Result<Vec<u8>> {
    let ext = title.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    let office = executable()?;
    static_package(&ext, data)?;
    let dir = tempfile::tempdir()?;
    let source = dir.path().join(format!("document.{ext}"));
    std::fs::write(&source, data)?;
    convert(office, dir.path(), &source)?;
    let mut bytes = vec![];
    std::fs::File::open(dir.path().join("document.pdf"))?
        .take(LIMIT as u64 + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() > LIMIT || !bytes.starts_with(b"%PDF-") {
        return Err("invalid print output".into());
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn static_only() -> Result<()> {
        static_xml(br#"<p><r><t>text</t></r></p>"#, false)?;
        for data in [
            r#"<Relationship TargetMode="External" Target="image.png"/>"#,
            r#"<Relationship Target="https://example.invalid/"/>"#,
            "<instrText>INCLUDEPICTURE</instrText>",
            "<object/>",
            "<oleObject/>",
            "<worksheet><c><f>SUM(A1:A9)</f></c></worksheet>",
        ] {
            assert!(static_xml(data.as_bytes(), true).is_err());
        }
        Ok(())
    }
}
