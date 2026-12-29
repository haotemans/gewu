//! DrawingML display coordinates are in points. All text remains literal.
use super::*;
type Palette = HashMap<String, String>;
const EMU: f64 = 12700.;
const LIMIT_SHAPES: usize = 400;

fn palette(pkg: &mut Package) -> Palette {
    let mut colors = Palette::new();
    if let Ok(xml) = pkg.xml("ppt/theme/theme1.xml")
        && let Ok(doc) = parse(&xml)
        && let Some(scheme) = find(doc.root_element(), "clrScheme")
    {
        for node in scheme.children().filter(Node::is_element) {
            if let Some(value) = child(node, "srgbClr")
                .and_then(val)
                .or_else(|| attr(child(node, "sysClr")?, "lastClr"))
                && let Some(color) = rgb(value)
            {
                colors.insert(node.tag_name().name().to_owned(), color);
            }
        }
    }
    colors
}

fn color(n: Element, palette: &Palette) -> Option<String> {
    if let Some(v) = child(n, "srgbClr").and_then(val) {
        return rgb(v);
    }
    let scheme = child(n, "schemeClr").and_then(val)?;
    let theme = match scheme {
        "bg1" => "lt1",
        "bg2" => "lt2",
        "tx1" => "dk1",
        "tx2" => "dk2",
        s => s,
    };
    palette.get(theme).cloned()
}

fn solid(n: Element, palette: &Palette) -> Option<String> {
    color(child(n, "solidFill")?, palette)
}

#[derive(Clone, Copy)]
struct Frame {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}
impl Frame {
    fn from(n: Element, tag: &str, extent: &str) -> Option<Self> {
        let off = child(n, tag)?;
        let ext = child(n, extent)?;
        Some(Self {
            x: number(off, "x")?.clamp(-1e9, 1e9) / EMU,
            y: number(off, "y")?.clamp(-1e9, 1e9) / EMU,
            w: number(ext, "cx")?.clamp(0., 1e9) / EMU,
            h: number(ext, "cy")?.clamp(0., 1e9) / EMU,
        })
    }
    fn transform(self, outer: Self) -> Self {
        Self {
            x: self.x * outer.w + outer.x,
            y: self.y * outer.h + outer.y,
            w: self.w * outer.w,
            h: self.h * outer.h,
        }
    }
    fn place(self, mut shape: Value) -> Value {
        shape["x"] = json!(self.x);
        shape["y"] = json!(self.y);
        shape["w"] = json!(self.w);
        shape["h"] = json!(self.h);
        shape
    }
}

fn placeholder(node: Element<'_>) -> Option<(&str, &str)> {
    let details = node.children().find(|n| {
        matches!(
            n.tag_name().name(),
            "nvSpPr" | "nvPicPr" | "nvGraphicFramePr"
        )
    })?;
    let ph = find(details, "ph")?;
    Some((
        attr(ph, "idx").unwrap_or("0"),
        attr(ph, "type").unwrap_or("body"),
    ))
}

fn text(node: Element, palette: &Palette, title: bool, alternate: Option<String>) -> Value {
    let mut lines = vec![];
    let Some(body) = child(node, "txBody") else {
        return Value::Array(lines);
    };
    let mut remaining = 20000;
    for p in body.children().filter(|n| n.has_tag_name("p")).take(120) {
        let properties = child(p, "pPr");
        let r = child(p, "r").and_then(|n| child(n, "rPr"));
        let defaults = properties
            .and_then(|n| child(n, "defRPr"))
            .or_else(|| child(p, "endParaRPr"));
        let property = |key| {
            r.and_then(|n| attr(n, key))
                .or_else(|| defaults.and_then(|n| attr(n, key)))
        };
        let size = property("sz")
            .and_then(|v| v.parse::<u32>().ok())
            .map(|v| (f64::from(v) / 100.).clamp(5., 240.))
            .unwrap_or(if title { 36. } else { 18. });
        let ink = r
            .and_then(|n| solid(n, palette))
            .or_else(|| defaults.and_then(|n| solid(n, palette)))
            .or_else(|| alternate.clone());
        let align = match properties.and_then(|n| attr(n, "algn")) {
            Some("ctr") => "center",
            Some("r") => "right",
            _ => "left",
        };
        let marker = properties
            .and_then(|n| child(n, "buChar"))
            .and_then(|n| attr(n, "char"))
            .and_then(|s| s.chars().next());
        let mut content = String::new();
        for span in p.descendants().filter(Node::is_element) {
            if span.has_tag_name("t") {
                let value = span.text().unwrap_or_default();
                if value.len() > remaining {
                    break;
                }
                content.push_str(value);
                remaining -= value.len();
            } else if span.has_tag_name("br") {
                content.push('\n');
            }
        }
        if !content.is_empty() {
            lines.push(
                json!({"text":content, "size":size, "color":ink, "align":align, "marker":marker,
                "bold":matches!(property("b"),Some("1"|"true")),
                "italic":matches!(property("i"),Some("1"|"true"))}),
            );
        }
        if remaining == 0 {
            break;
        }
    }
    Value::Array(lines)
}

struct Slide<'a> {
    palette: Palette,
    links: Links,
    placeholders: HashMap<&'a str, Frame>,
    shapes: Vec<Value>,
    width: f64,
    height: f64,
    omitted: usize,
}

impl Slide<'_> {
    fn table(&mut self, t: Element, frame: Frame) {
        let cols = child(t, "tblGrid")
            .into_iter()
            .flat_map(|n| n.children())
            .filter_map(|n| number(n, "w"))
            .take(64)
            .map(|w| w.clamp(1., 1e9))
            .collect::<Vec<_>>();
        let rows = t
            .children()
            .filter(|n| n.has_tag_name("tr"))
            .take(100)
            .collect::<Vec<_>>();
        let widths = cols.iter().sum::<f64>();
        let height = |r| number(r, "h").unwrap_or(1.).clamp(1., 1e9);
        let heights = rows.iter().map(|r| height(*r)).sum::<f64>();
        let mut y = frame.y;
        for row in rows {
            let h = frame.h * height(row) / heights;
            let mut x = frame.x;
            for (col, cell) in row.children().filter(|n| n.has_tag_name("tc")).enumerate() {
                if self.shapes.len() >= LIMIT_SHAPES || col >= cols.len() {
                    self.omitted += 1;
                    return;
                }
                let w = frame.w * cols[col] / widths;
                let fill = child(cell, "tcPr").and_then(|n| solid(n, &self.palette));
                let lines = text(cell, &self.palette, false, None);
                self.shapes.push(
                    Frame { x, y, w, h }
                        .place(json!({"kind":"rect","fill":fill,"stroke":"#BCC6D2",
                    "lineWidth":0.6,"anchor":"center","lines":lines})),
                );
                x += w;
            }
            y += h;
        }
    }

    fn children(&mut self, pkg: &mut Package, group: Element, outer: Frame, depth: usize) {
        if depth > 12 {
            self.omitted += 1;
            return;
        }
        for shape in group.children().filter(Node::is_element) {
            if self.shapes.len() >= LIMIT_SHAPES {
                self.omitted += 1;
                break;
            }
            let kind = shape.tag_name().name();
            if !matches!(kind, "sp" | "pic" | "cxnSp" | "graphicFrame" | "grpSp") {
                continue;
            }
            let props = child(shape, if kind == "grpSp" { "grpSpPr" } else { "spPr" });
            let transform = props
                .and_then(|n| child(n, "xfrm"))
                .or_else(|| child(shape, "xfrm"));
            let ph = placeholder(shape);
            let title = ph.is_some_and(|(_, ty)| matches!(ty, "title" | "ctrTitle"));
            let Some(frame) = transform
                .and_then(|n| Frame::from(n, "off", "ext"))
                .or_else(|| ph.and_then(|(idx, _)| self.placeholders.get(idx).copied()))
                .or_else(|| {
                    ph.map(|_| Frame {
                        x: self.width * 0.06,
                        y: self.height * if title { 0.07 } else { 0.27 },
                        w: self.width * 0.88,
                        h: self.height * if title { 0.17 } else { 0.68 },
                    })
                })
                .map(|f| f.transform(outer))
            else {
                self.omitted += 1;
                continue;
            };
            if !(-4. * self.width..5. * self.width).contains(&frame.x)
                || !(-4. * self.height..5. * self.height).contains(&frame.y)
                || frame.w > self.width * 8.
                || frame.h > self.height * 8.
            {
                self.omitted += 1;
                continue;
            }
            if kind == "grpSp" {
                if let Some(inner) = transform
                    .and_then(|n| Frame::from(n, "chOff", "chExt"))
                    .filter(|f| f.w > 0. && f.h > 0.)
                {
                    let w = frame.w / inner.w;
                    let h = frame.h / inner.h;
                    self.children(
                        pkg,
                        shape,
                        Frame {
                            x: frame.x - inner.x * w,
                            y: frame.y - inner.y * h,
                            w,
                            h,
                        },
                        depth + 1,
                    );
                } else {
                    self.omitted += 1
                }
                continue;
            }
            if kind == "graphicFrame" {
                if let Some(t) = find(shape, "tbl") {
                    self.table(t, frame);
                } else {
                    self.omitted += 1;
                }
                continue;
            }
            let style = child(shape, "style");
            let background = props.and_then(|n| solid(n, &self.palette)).or_else(|| {
                if props.and_then(|n| child(n, "noFill")).is_some() {
                    return None;
                }
                color(child(style?, "fillRef")?, &self.palette)
            });
            let line = props.and_then(|n| child(n, "ln"));
            let stroke = line.and_then(|n| solid(n, &self.palette)).or_else(|| {
                if line.and_then(|n| child(n, "noFill")).is_some() {
                    return None;
                }
                let reference = child(style?, "lnRef")?;
                if attr(reference, "idx") == Some("0") {
                    return None;
                }
                color(reference, &self.palette)
            });
            let thickness = line
                .and_then(|n| number(n, "w"))
                .map(|v| (v / EMU).clamp(0., 24.))
                .unwrap_or(1.);
            let font = style
                .and_then(|n| child(n, "fontRef"))
                .and_then(|n| color(n, &self.palette));
            let lines = text(shape, &self.palette, title, font);
            let body = child(shape, "txBody").and_then(|n| child(n, "bodyPr"));
            let align = match body.and_then(|n| attr(n, "anchor")) {
                Some("ctr") => "center",
                Some("b") => "bottom",
                _ => "top",
            };
            let pad = |key, default| {
                body.and_then(|n| number(n, key))
                    .map(|v| (v / EMU).clamp(0., 120.))
                    .unwrap_or(default)
            };
            let preset = props
                .and_then(|n| child(n, "prstGeom"))
                .and_then(|n| attr(n, "prst"));
            let geometry = match preset {
                Some("roundRect") => "rounded",
                Some("ellipse") => "ellipse",
                Some("line" | "straightConnector1" | "lineInv") => "line",
                Some(
                    value @ ("triangle" | "diamond" | "rightArrow" | "leftArrow" | "downArrow"
                    | "upArrow"),
                ) => value,
                None if kind == "cxnSp" => "line",
                Some("rect") | None => "rect",
                _ => {
                    self.omitted += 1;
                    "rect"
                }
            };
            let asset = if let Some(blip) = find(shape, "blip") {
                pkg.image(attr(blip, "embed").and_then(|id| self.links.get(id)))
            } else {
                None
            };
            if background.is_none()
                && stroke.is_none()
                && asset.is_none()
                && lines.as_array().is_none_or(Vec::is_empty)
            {
                continue;
            }
            let flip = |axis| matches!(transform.and_then(|n| attr(n, axis)), Some("1" | "true"));
            let arrow = |end| {
                line.and_then(|n| child(n, end))
                    .and_then(|n| attr(n, "type"))
                    .is_some_and(|v| v != "none")
            };
            self.shapes.push(frame.place(json!({
                "flipX":flip("flipH"),"flipY":flip("flipV") ^ (preset == Some("lineInv")),
                "startArrow":arrow("headEnd"), "endArrow":arrow("tailEnd"),
                "kind":geometry,"fill":background,"stroke":stroke,"lineWidth":thickness,"asset":asset,"lines":lines,
                "anchor":align,"left":pad("lIns",7.2),"right":pad("rIns",7.2),"top":pad("tIns",3.6),"bottom":pad("bIns",3.6),
                "rotation":transform.and_then(|n| number(n,"rot")).map(|v| (v/60000.)%360.)
            })));
        }
    }
}

pub(super) fn page(pkg: &mut Package, path: &str) -> Result<Value> {
    let xml = pkg.xml(path)?;
    let doc = parse(&xml)?;
    let root = doc.root_element();
    let manifest = pkg.xml("ppt/presentation.xml").unwrap_or_default();
    let dimensions = parse(&manifest).ok();
    let size = dimensions
        .as_ref()
        .and_then(|d| find(d.root_element(), "sldSz"));
    let dim = |key, default| {
        size.and_then(|n| number(n, key))
            .map(|v| (v / EMU).clamp(72., 4000.))
            .unwrap_or(default)
    };
    let width = dim("cx", 720.);
    let height = dim("cy", 540.);
    let links = pkg.links(path);
    let layout = links
        .values()
        .find(|p| p.starts_with("ppt/slideLayouts/"))
        .and_then(|s| pkg.xml(s).ok())
        .unwrap_or_default();
    let parent = parse(&layout).ok();
    let mut placeholders = HashMap::new();
    if let Some(parent) = &parent {
        for node in parent.descendants().filter(|n| n.has_tag_name("sp")) {
            if let Some((idx, _)) = placeholder(node)
                && let Some(frame) = child(node, "spPr")
                    .and_then(|n| child(n, "xfrm"))
                    .and_then(|n| Frame::from(n, "off", "ext"))
            {
                placeholders.insert(idx, frame);
            }
        }
    }
    let palette = palette(pkg);
    let fill = find(root, "bgPr")
        .and_then(|n| solid(n, &palette))
        .unwrap_or_else(|| "#FFFFFF".to_owned());
    let mut slide = Slide {
        palette,
        links,
        placeholders,
        shapes: vec![],
        width,
        height,
        omitted: 0,
    };
    if let Some(group) = find(root, "spTree") {
        slide.children(
            pkg,
            group,
            Frame {
                x: 0.,
                y: 0.,
                w: 1.,
                h: 1.,
            },
            0,
        );
    }
    pkg.skipped += slide.omitted;
    Ok(json!({"kind":"slide","width":width,"height":height,"fill":fill,"shapes":slide.shapes}))
}
