//! Renderer-independent PDF citation contract for Gewu.
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub const SCHEMA_VERSION: u32 = 1;

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Rect {
    pub left: f64,
    pub bottom: f64,
    pub right: f64,
    pub top: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PdfSelection {
    /// Physical page index, zero-based. Never a printed page label.
    pub page_index: u32,
    pub quote: String,
    /// Rectangles in unrotated PDF page coordinates, y increasing upward.
    pub rects: Vec<Rect>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PdfCitation {
    schema: u32,
    source_sha256: String,
    selection: PdfSelection,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CitationError {
    InvalidSelection,
    UnsupportedSchema,
    InvalidSourceDigest,
    SourceChanged,
    InvalidSiblingName,
}

impl std::fmt::Display for CitationError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        use CitationError::*;
        f.write_str(match self {
            InvalidSelection => "invalid PDF selection",
            UnsupportedSchema => "unsupported citation schema",
            InvalidSourceDigest => "invalid stored source hash",
            SourceChanged => "source changed; select the passage again",
            InvalidSiblingName => "expected a sibling PDF filename, not a path or URL",
        })
    }
}
impl std::error::Error for CitationError {}

impl PdfSelection {
    fn validate(&self) -> Result<(), CitationError> {
        if self.page_index == u32::MAX
            || self.quote.trim().is_empty()
            || self.quote.len() > 64 * 1024
            || self
                .quote
                .chars()
                .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
            || self.rects.is_empty()
            || self.rects.len() > 1024
            || self.rects.iter().any(|r| {
                ![r.left, r.bottom, r.right, r.top]
                    .iter()
                    .all(|v| v.is_finite())
                    || r.left >= r.right
                    || r.bottom >= r.top
            })
        {
            return Err(CitationError::InvalidSelection);
        }
        Ok(())
    }
}

impl PdfCitation {
    /// The caller must use the exact snapshot that was open during selection,
    /// not silently reread a potentially changed file.
    pub fn from_selection(
        source_snapshot: &[u8],
        selection: PdfSelection,
    ) -> Result<Self, CitationError> {
        selection.validate()?;
        Ok(Self {
            schema: SCHEMA_VERSION,
            source_sha256: sha256(source_snapshot),
            selection,
        })
    }

    fn validate(&self) -> Result<(), CitationError> {
        if self.schema != SCHEMA_VERSION {
            return Err(CitationError::UnsupportedSchema);
        }
        if self.source_sha256.len() != 64
            || !self
                .source_sha256
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        {
            return Err(CitationError::InvalidSourceDigest);
        }
        self.selection.validate()
    }

    /// Content identifier for grouping checks within a read transaction.
    pub fn source_digest(&self) -> &str {
        &self.source_sha256
    }

    /// Resolve against the snapshot about to be shown. Never text-search and guess
    /// if the source changed. Pass these rectangles through the viewer transform.
    pub fn resolve(&self, current_snapshot: &[u8]) -> Result<&PdfSelection, CitationError> {
        self.validate()?;
        if self.source_sha256 != sha256(current_snapshot) {
            return Err(CitationError::SourceChanged);
        }
        Ok(&self.selection)
    }

    /// The portable Markdown fallback opens the original page in PDF viewers
    /// that support #page=N. Exact highlighting comes from the citation record.
    pub fn markdown_excerpt(&self, sibling_pdf: &str) -> Result<String, CitationError> {
        self.validate()?;
        let href = sibling_href(sibling_pdf)?;
        let mut output = String::new();
        for line in self
            .selection
            .quote
            .replace("\r\n", "\n")
            .replace('\r', "\n")
            .split('\n')
        {
            output.push_str("> ");
            for c in line.trim().chars() {
                match c {
                    '&' => output.push_str("&amp;"),
                    '<' => output.push_str("&lt;"),
                    '>' => output.push_str("&gt;"),
                    c if c.is_ascii_punctuation() => {
                        output.push('\\');
                        output.push(c);
                    }
                    _ => output.push(c),
                }
            }
            output.push('\n');
        }
        output.push_str(&format!(
            "\n[PDF · p. {}](./{}#page={})\n",
            self.selection.page_index + 1,
            href,
            self.selection.page_index + 1
        ));
        Ok(output)
    }
}

fn sha256(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn sibling_href(name: &str) -> Result<String, CitationError> {
    if name.len() <= 4
        || !name.to_ascii_lowercase().ends_with(".pdf")
        || name.contains(['/', '\\', ':'])
        || name.chars().any(char::is_control)
    {
        return Err(CitationError::InvalidSiblingName);
    }
    let mut encoded = String::new();
    for b in name.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) {
            encoded.push(char::from(b));
        } else {
            use std::fmt::Write as _;
            write!(&mut encoded, "%{b:02X}").expect("writing to String");
        }
    }
    Ok(encoded)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn selection() -> PdfSelection {
        PdfSelection {
            page_index: 1,
            quote: "第一行\n[x](https://invalid.example) <img>".into(),
            rects: vec![
                Rect {
                    left: 20.,
                    bottom: 600.,
                    right: 80.,
                    top: 615.,
                },
                Rect {
                    left: 20.,
                    bottom: 580.,
                    right: 100.,
                    top: 595.,
                },
            ],
        }
    }

    #[test]
    fn exact_page_and_both_boxes_survive_serialization() {
        let citation = PdfCitation::from_selection(b"same source", selection()).unwrap();
        let restored: PdfCitation =
            serde_json::from_slice(&serde_json::to_vec(&citation).unwrap()).unwrap();
        assert_eq!(restored.resolve(b"same source").unwrap(), &selection());
        assert_eq!(
            restored.resolve(b"another source"),
            Err(CitationError::SourceChanged)
        );
    }

    #[test]
    fn refuses_bad_geometry_and_unsupported_schema() {
        let mut invalid = selection();
        invalid.rects[0].right = f64::NAN;
        assert_eq!(
            PdfCitation::from_selection(b"pdf", invalid),
            Err(CitationError::InvalidSelection)
        );
        let mut citation = PdfCitation::from_selection(b"pdf", selection()).unwrap();
        citation.schema += 1;
        assert_eq!(
            citation.resolve(b"pdf"),
            Err(CitationError::UnsupportedSchema)
        );
    }

    #[test]
    fn portable_page_link_is_escaped_and_stays_relative() {
        let citation = PdfCitation::from_selection(b"pdf", selection()).unwrap();
        let excerpt = citation.markdown_excerpt("样本 (A)#.pdf").unwrap();
        assert!(excerpt.contains("./%E6%A0%B7%E6%9C%AC%20%28A%29%23.pdf#page=2"));
        assert!(excerpt.contains(r"\[x\]"));
        assert!(excerpt.contains("&lt;img&gt;"));
        for name in [
            "../x.pdf",
            "https://example.com/x.pdf",
            "C:\\x.pdf",
            "not a pdf",
        ] {
            assert_eq!(
                citation.markdown_excerpt(name),
                Err(CitationError::InvalidSiblingName)
            );
        }
    }
}
