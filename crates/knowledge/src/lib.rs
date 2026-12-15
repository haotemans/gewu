//! Obsidian-style note references. Offsets refer to the original UTF-8 Markdown.
use pulldown_cmark::{Event, LinkType, Options, Parser, Tag};

#[derive(Debug, PartialEq)]
pub struct Reference {
    pub offset: usize,
    pub target: String,
    pub heading: Option<String>,
}

pub fn key(title: &str) -> String {
    let s = title.trim().to_lowercase();
    s.strip_suffix(".md").unwrap_or(&s).trim().to_owned()
}

pub fn references(markdown: &str) -> impl Iterator<Item = Reference> + '_ {
    Parser::new_ext(markdown, Options::ENABLE_WIKILINKS)
        .into_offset_iter()
        .filter_map(|(event, range)| {
            let Event::Start(Tag::Link {
                link_type: LinkType::WikiLink { .. },
                dest_url,
                ..
            }) = event
            else {
                return None;
            };
            let (name, heading) = match dest_url.split_once('#') {
                Some((name, heading)) => (name, Some(heading.trim().to_owned())),
                None => (dest_url.as_ref(), None),
            };
            let target = key(name);
            (!target.is_empty()).then_some(Reference {
                offset: range.start,
                target,
                heading,
            })
        })
}

#[test]
fn markdown_aware() {
    let md =
        "参见 [[微分.MD#例题|推导]] 和 [[微分]]\n\n`[[代码]]`\n\n~~~\n[[忽略]]\n~~~\n\\[[转义]]";
    let refs: Vec<_> = references(md).collect();
    assert_eq!(refs.len(), 2, "{refs:?}");
    assert_eq!(
        refs[0],
        Reference {
            offset: "参见 ".len(),
            target: "微分".into(),
            heading: Some("例题".into())
        }
    );
    assert_eq!(refs[1].target, "微分");
}
