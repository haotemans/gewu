//! A small, read-only Office Math subset. Produce the same literal TeX in
//! the search index, model excerpt, clipboard and TextView. Unknown constructs
//! keep the original text fallback instead of guessing mathematical meaning.
use roxmltree::Node;

fn child<'a, 'b>(node: Node<'a, 'b>, name: &str) -> Option<Node<'a, 'b>> {
    node.children().find(|n| n.has_tag_name(name))
}

fn prop<'a>(node: Node<'a, '_>, group: &str, key: &str) -> Option<&'a str> {
    child(child(node, group)?, key)?
        .attributes()
        .find(|a| a.name() == "val")
        .map(|a| a.value())
}

// Only this translator emits TeX controls. Never interpret a TeX command
// supplied by a document as a command or pass raw field markup to the UI.
fn atom(text: &str) -> Option<String> {
    let mut out = String::new();
    for c in text.chars() {
        out.push_str(match c {
            '−' => "-",
            '×' => r"\times ",
            '÷' => r"\div ",
            '·' | '⋅' => r"\cdot ",
            '±' => r"\pm ",
            '∞' => r"\infty ",
            '≠' => r"\ne ",
            '≈' => r"\approx ",
            '≤' => r"\le ",
            '≥' => r"\ge ",
            '→' => r"\to ",
            '∈' => r"\in ",
            '∂' => r"\partial ",
            'π' => r"\pi ",
            'α' => r"\alpha ",
            'β' => r"\beta ",
            'θ' => r"\theta ",
            'λ' => r"\lambda ",
            'Δ' => r"\Delta ",
            '∑' => r"\sum ",
            '∫' => r"\int ",
            '∏' => r"\prod ",
            '{' => r"\{",
            '}' => r"\}",
            '%' => r"\%",
            '_' => r"\_",
            '#' => r"\#",
            '&' => r"\&",
            '$' | '\\' | '^' | '~' => return None,
            '\u{2061}' | '\u{2062}' => "",
            _ if c.is_control() => return None,
            _ => {
                out.push(c);
                continue;
            }
        });
        if out.len() > 4096 {
            return None;
        }
    }
    Some(out)
}

fn expr(n: Node, depth: usize) -> Option<String> {
    if depth > 24 {
        return None;
    }
    let value = |name: &str| expr(child(n, name)?, depth + 1);
    let script = |key: &str, op: &str| -> Option<String> {
        let Some(node) = child(n, key) else {
            return Some(String::new());
        };
        let s = expr(node, depth + 1)?;
        Some(if s.is_empty() {
            String::new()
        } else {
            format!("{op}{{{s}}}")
        })
    };
    let result = match n.tag_name().name() {
        "t" => atom(n.text().unwrap_or(""))?,
        "oMath" | "r" | "e" | "num" | "den" | "sub" | "sup" | "deg" | "lim" | "fName" | "box" => {
            let mut s = String::new();
            for node in n.children().filter(Node::is_element) {
                if node.tag_name().name().ends_with("Pr") || super::docx::removed(node) {
                    continue;
                }
                s.push_str(&expr(node, depth + 1)?);
                if s.len() > 4096 {
                    return None;
                }
            }
            s
        }
        "f" if prop(n, "fPr", "type") != Some("noBar") => {
            format!(r"\frac{{{}}}{{{}}}", value("num")?, value("den")?)
        }
        "sSub" | "sSup" | "sSubSup" => format!(
            "{{{}}}{}{}",
            value("e")?,
            script("sub", "_")?,
            script("sup", "^")?
        ),
        "rad" => {
            let degree = if child(n, "deg").is_some() {
                value("deg")?
            } else {
                String::new()
            };
            let index = if degree.is_empty()
                || matches!(prop(n, "radPr", "degHide"), Some("1" | "true" | "on"))
            {
                String::new()
            } else if degree.chars().all(char::is_alphanumeric) {
                format!("[{degree}]")
            } else {
                return None;
            };
            format!(r"\sqrt{index}{{{}}}", value("e")?)
        }
        "d" => {
            if n.children().filter(|x| x.has_tag_name("e")).count() != 1 {
                return None;
            }
            let left = prop(n, "dPr", "begChr").unwrap_or("(");
            let right = prop(n, "dPr", "endChr").unwrap_or(")");
            if !matches!(left, "(" | "[" | "{" | "|") || !matches!(right, ")" | "]" | "}" | "|") {
                return None;
            }
            format!(
                r"\left{} {} \right{}",
                atom(left)?,
                value("e")?,
                atom(right)?
            )
        }
        "nary" => {
            let symbol = match prop(n, "naryPr", "chr").unwrap_or("∫") {
                "∑" => r"\sum",
                "∏" => r"\prod",
                "∫" => r"\int",
                "∮" => r"\oint",
                "∬" => r"\iint",
                _ => return None,
            };
            format!(
                "{symbol}{}{} {{{}}}",
                script("sub", "_")?,
                script("sup", "^")?,
                value("e")?
            )
        }
        "limLow" | "limUpp" => {
            let base = value("e")?;
            let op = if n.has_tag_name("limLow") { "_" } else { "^" };
            format!(
                "{}{}{{{}}}",
                if base == "lim" { r"\lim" } else { &base },
                op,
                value("lim")?
            )
        }
        "func" => {
            let name = value("fName")?;
            let prefix = match name.trim() {
                "sin" | "cos" | "tan" | "ln" | "log" | "exp" | "max" | "min" | "lim" => {
                    format!("\\{} ", name.trim())
                }
                _ => name,
            };
            format!("{prefix}{{{}}}", value("e")?)
        }
        "bar" if prop(n, "barPr", "pos") != Some("bot") => format!(r"\overline{{{}}}", value("e")?),
        "acc" => {
            let op = match prop(n, "accPr", "chr")? {
                "⃗" | "→" => r"\vec",
                "̂" | "^" => r"\hat",
                "̇" => r"\dot",
                "̅" => r"\bar",
                _ => return None,
            };
            format!("{op}{{{}}}", value("e")?)
        }
        _ => return None,
    };
    (result.len() <= 4096).then_some(result)
}

pub(super) fn equation(n: Node) -> Option<String> {
    if n.range().len() > 65536 {
        return None;
    }
    let tex = expr(n, 0)?;
    let tex = tex.trim();
    (!tex.is_empty()).then(|| format!("${tex}$"))
}
