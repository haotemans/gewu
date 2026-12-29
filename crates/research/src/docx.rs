//! Read-only DOCX flow layout. The existing part index stays the document-order
//! paragraph number, including empty paragraphs inside table cells.
use super::{Part, Result};
use roxmltree::{Document, Node, NodeId, ParsingOptions};
use serde_json::{Value, json};
use std::collections::HashMap;

pub(super) fn removed(node: Node) -> bool {
    let tag = node.tag_name();
    matches!(tag.name(), "del" | "moveFrom")
        && matches!(
            tag.namespace(),
            None | Some(
                "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
                    | "http://purl.oclc.org/ooxml/wordprocessingml/main"
            )
        )
}

fn child<'a, 'i>(node: Node<'a, 'i>, tag: &str) -> Option<Node<'a, 'i>> {
    node.children().find(|n| n.has_tag_name(tag))
}

fn val<'a>(node: Node<'a, '_>) -> Option<&'a str> {
    node.attributes()
        .find(|a| a.name() == "val")
        .map(|a| a.value())
}

fn count(node: Node, group: &str, property: &str, default: u16) -> Result<u16> {
    match child(node, group).and_then(|p| child(p, property)) {
        Some(n) => Ok(val(n).ok_or("missing DOCX grid value")?.parse()?),
        None => Ok(default),
    }
}

#[derive(Clone, Copy)]
struct Cell {
    table: usize,
    row: usize,
    column: u16,
    span: u16,
}

fn cells(doc: &Document) -> Result<HashMap<NodeId, Cell>> {
    let mut map = HashMap::new();
    for (table, grid) in doc
        .descendants()
        .filter(|n| n.has_tag_name("tbl"))
        .enumerate()
    {
        for (row, tr) in grid.children().filter(|n| n.has_tag_name("tr")).enumerate() {
            let mut column = count(tr, "trPr", "gridBefore", 0)?;
            for tc in tr.children().filter(|n| n.has_tag_name("tc")) {
                let span = count(tc, "tcPr", "gridSpan", 1)?;
                let end = column
                    .checked_add(span)
                    .filter(|&v| v <= 16384 && v > column)
                    .ok_or("invalid DOCX table span")?;
                map.insert(
                    tc.id(),
                    Cell {
                        table,
                        row,
                        column,
                        span,
                    },
                );
                column = end;
            }
        }
    }
    Ok(map)
}

#[derive(Default)]
struct Paragraph {
    text: String,
    runs: Vec<Value>,
    spans: Option<Vec<(NodeId, usize, usize)>>,
    flat_math: bool,
}

impl Paragraph {
    // Bound recursion in hyperlinks / structured document tags. Never resolve a
    // relationship, parse instructions as markup, or count nested paragraphs twice.
    fn append(&mut self, node: Node, depth: usize) -> Result<()> {
        if depth > 64 {
            return Err("excessive DOCX inline nesting".into());
        }
        for n in node.children().filter(Node::is_element) {
            if removed(n) {
                continue;
            }
            match n.tag_name().name() {
                "p" | "pPr" | "rPr" | "instrText" => continue,
                "oMath" => {
                    if let Some(tex) = super::office_math::equation(n) {
                        let start = self.text.len();
                        self.text.push_str(&tex);
                        if let Some(spans) = &mut self.spans {
                            spans.push((n.id(), start, self.text.len()));
                        } else {
                            self.runs.push(json!({"start":start,"end":self.text.len(),"math":true,"bold":false,"italic":false}));
                        }
                    } else {
                        self.flat_math = true;
                        self.append(n, depth + 1)?;
                    }
                }
                "t" => self.text.push_str(n.text().unwrap_or("")),
                "tab" => self.text.push('\t'),
                "br" | "cr" => self.text.push('\n'),
                "r" => {
                    let start = self.text.len();
                    self.append(n, depth + 1)?;
                    if let Some(spans) = &mut self.spans {
                        if start < self.text.len() {
                            spans.push((n.id(), start, self.text.len()));
                        }
                    } else if let Some(props) = child(n, "rPr") {
                        let enabled = |tag| {
                            child(props, tag)
                                .is_some_and(|p| !matches!(val(p), Some("false" | "off" | "0")))
                        };
                        let (bold, italic) = (enabled("b"), enabled("i"));
                        if self.text.len() > start && (bold || italic) {
                            self.runs.push(json!({"start":start,"end":self.text.len(),
                                "bold":bold,"italic":italic}));
                        }
                    }
                }
                _ => self.append(n, depth + 1)?,
            }
        }
        Ok(())
    }
}

// Share the indexing walk for optional display-only styling. Original
// offsets include tabs and manual breaks and exclude deleted text.
pub(super) fn display_runs(node: Node) -> Result<Vec<(NodeId, usize, usize)>> {
    let mut p = Paragraph {
        spans: Some(vec![]),
        ..Default::default()
    };
    p.append(node, 0)?;
    Ok(p.spans.unwrap_or_default())
}

pub(super) fn paragraphs(xml: &str) -> Result<Vec<Part>> {
    let doc = Document::parse_with_options(
        xml,
        ParsingOptions {
            nodes_limit: 500_000,
            ..Default::default()
        },
    )?;
    let grid = cells(&doc)?;
    let mut parts = Vec::new();
    // The depth-first walk preserves old paragraph numbers without walking every
    // ancestor of every paragraph. Byte ranges give the end of a hidden subtree.
    let mut hidden_until = 0;
    for p in doc.descendants().filter(Node::is_element) {
        let range = p.range();
        if range.start >= hidden_until && removed(p) {
            hidden_until = range.end;
        }
        if !p.has_tag_name("p") {
            continue;
        }
        if range.start < hidden_until {
            parts.push(Part {
                label: format!("Paragraph {}", parts.len() + 1),
                text: String::new(),
                metadata: json!({"layout":"docx.flow.v1","align":"left","runs":[],"cell":null,"hidden":true}),
            });
            continue;
        }
        let mut para = Paragraph::default();
        para.append(p, 0)?;
        let align = match child(p, "pPr").and_then(|n| child(n, "jc")).and_then(val) {
            Some("both" | "distribute") => "justify",
            Some("center") => "center",
            Some("right" | "end") => "right",
            _ => "left",
        };
        let cell = p
            .ancestors()
            .take(64)
            .find_map(|n| grid.get(&n.id()))
            .map(|c| json!({"table":c.table,"row":c.row,"column":c.column,"span":c.span}));
        let mut metadata =
            json!({"layout":"docx.flow.v1","align":align,"runs":para.runs,"cell":cell});
        if para.flat_math {
            metadata["flat_math"] = json!(true);
        }
        parts.push(Part {
            label: format!("Paragraph {}", parts.len() + 1),
            text: para.text,
            metadata,
        });
    }
    Ok(parts)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn math_keeps_utf8_offsets_and_unsupported_input_literal() -> Result<()> {
        let xml = r#"<document xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">
        <p><r><t>考点</t></r><m:oMath>
        <m:f><m:num><m:sSup><m:e><m:r><m:t>x</m:t></m:r></m:e><m:sup><m:r><m:t>2</m:t></m:r></m:sup></m:sSup></m:num>
        <m:den><m:rad><m:deg/><m:e><m:r><m:t>y</m:t></m:r></m:e></m:rad></m:den></m:f>
        </m:oMath><r><rPr><b/></rPr><t>核对</t></r></p>
        <p><m:oMath><m:nary><m:naryPr><m:chr m:val="∑"/></m:naryPr><m:sub><m:r><m:t>i=1</m:t></m:r></m:sub>
        <m:sup><m:r><m:t>n</m:t></m:r></m:sup><m:e><m:r><m:t>i</m:t></m:r></m:e></m:nary></m:oMath></p>
        <p><m:oMath><m:r><m:t>\unknown</m:t></m:r></m:oMath></p>
        </document>"#;
        let parts = paragraphs(xml)?;
        let tex = r"$\frac{{x}^{2}}{\sqrt{y}}$";
        assert_eq!(parts[0].text, format!("考点{tex}核对"));
        let runs = &parts[0].metadata["runs"];
        assert_eq!(runs[0]["math"], true);
        assert_eq!(runs[0]["start"], 6);
        assert_eq!(runs[1]["start"], 6 + tex.len());
        assert_eq!(parts[1].text, r"$\sum_{i=1}^{n} {i}$");
        assert_eq!(parts[2].text, r"\unknown");
        assert_eq!(parts[2].metadata["flat_math"], true);
        Ok(())
    }

    #[test]
    fn ordered_runs_preserve_utf8_and_skip_revisions() -> Result<()> {
        let parts = paragraphs(
            r#"<p><pPr><jc val="center"/></pPr>
            <r><t>中</t><tab/></r><hyperlink><r><rPr><b val="0"/><i/></rPr>
            <t>🙂</t></r></hyperlink><del><r><t>gone</t></r></del>
            <r><br/><t>&lt;x&gt;</t></r></p>"#,
        )?;
        assert_eq!(parts[0].text, "中\t🙂\n<x>");
        assert_eq!(parts[0].metadata["align"], "center");
        assert_eq!(
            parts[0].metadata["runs"],
            json!([
                {"start":4,"end":8,"bold":false,"italic":true}
            ])
        );
        Ok(())
    }

    #[test]
    fn grid_preserves_offsets_spans_and_empty_cells() -> Result<()> {
        let parts = paragraphs(
            r#"<tbl><tr><trPr><gridBefore val="1"/></trPr>
            <tc><tcPr><gridSpan val="2"/></tcPr><p/><p><t>A</t></p></tc>
            <tc><p/></tc></tr><tr><tc><p/></tc></tr></tbl>"#,
        )?;
        assert_eq!(parts.len(), 4);
        assert_eq!(parts[0].metadata["cell"], parts[1].metadata["cell"]);
        assert_eq!(parts[2].metadata["cell"]["column"], 3);
        assert_eq!(
            parts[3].metadata["cell"],
            json!({"table":0,"row":1,"column":0,"span":1})
        );
        Ok(())
    }

    #[test]
    fn rejects_bad_grids_dtd_and_deep_nesting() {
        for span in ["0", "65535", "-2"] {
            assert!(
                paragraphs(&format!(
                    r#"<tbl><tr><tc><tcPr><gridSpan val="{span}"/></tcPr><p/></tc></tr></tbl>"#
                ))
                .is_err()
            );
        }
        assert!(paragraphs("<!DOCTYPE p><p/>").is_err());
        assert!(
            paragraphs(&format!(
                "<p>{}{}</p>",
                "<ins>".repeat(70),
                "</ins>".repeat(70)
            ))
            .is_err()
        );
    }
}
