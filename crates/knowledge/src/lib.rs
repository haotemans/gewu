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
    occurrences(markdown).map(|o| o.reference)
}

/// Plain WikiLinks are the only eligible relationship in a closed notebook
/// copy. Preserve the original text and use the regular name resolver after
/// copying; never interpret a URL, path, heading or embedded markup here.
pub fn count_plain_wikilinks(markdown: &str) -> Result<usize, &'static str> {
    let mut count = 0;
    for event in Parser::new_ext(markdown, Options::ENABLE_WIKILINKS) {
        match event {
            Event::Start(Tag::Link {
                link_type: LinkType::WikiLink { .. },
                dest_url,
                ..
            }) if !dest_url.contains(['#', '/', '\\', ':']) && !key(&dest_url).is_empty() => {
                count += 1;
            }
            Event::Start(Tag::Link { .. } | Tag::Image { .. })
            | Event::Html(_)
            | Event::InlineHtml(_) => {
                return Err(
                    "notebook restore only supports plain WikiLinks, not other Markdown links, images or HTML",
                );
            }
            _ => (),
        }
    }
    Ok(count)
}

/// A source span, not rendered HTML. Alias text retains whitespace and Markdown.
pub struct Occurrence<'a> {
    pub reference: Reference,
    pub end: usize,
    pub alias: Option<&'a str>,
    pub embed: bool,
}

pub fn occurrences(markdown: &str) -> impl Iterator<Item = Occurrence<'_>> {
    Parser::new_ext(markdown, Options::ENABLE_WIKILINKS)
        .into_offset_iter()
        .filter_map(|(event, range)| {
            // Embeds are references only: do not open files or expand their contents.
            let (dest_url, embed) = match event {
                Event::Start(Tag::Link {
                    link_type: LinkType::WikiLink { .. },
                    dest_url,
                    ..
                }) => (dest_url, false),
                Event::Start(Tag::Image {
                    link_type: LinkType::WikiLink { .. },
                    dest_url,
                    ..
                }) => (dest_url, true),
                _ => return None,
            };
            let alias = markdown
                .get(range.clone())?
                .strip_suffix("]]")?
                .split_once('|')
                .map(|(_, alias)| alias);
            let (name, heading) = match dest_url.split_once('#') {
                Some((name, heading)) => (name, Some(heading.trim().to_owned())),
                None => (dest_url.as_ref(), None),
            };
            let target = key(name);
            (!target.is_empty()).then_some(Occurrence {
                end: range.end,
                alias,
                embed,
                reference: Reference {
                    offset: range.start,
                    target,
                    heading,
                },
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

#[test]
fn transclusions_and_raw_aliases() {
    let md = "参见 ![[基础.MD#^abc| **定义**|更多 ]] 和 [[基础|]] 与 [[基础]]\n\n![正常图片](example.png) `![[忽略]]`\n\n~~~\n![[忽略]]\n~~~";
    let refs: Vec<_> = occurrences(md).collect();
    assert_eq!(refs.len(), 3);
    assert!(refs[0].embed);
    assert_eq!(
        &md[refs[0].reference.offset..refs[0].end],
        "![[基础.MD#^abc| **定义**|更多 ]]"
    );
    assert_eq!(refs[0].reference.target, "基础");
    assert_eq!(refs[0].reference.heading.as_deref(), Some("^abc"));
    assert_eq!(refs[0].alias, Some(" **定义**|更多 "));
    assert_eq!(refs[1].alias, Some(""));
    assert_eq!(refs[2].alias, None);
    assert!(!refs[1].embed && !refs[2].embed);
}

#[test]
fn isolated_notebook_links_accept_only_plain_wikilink_targets() {
    assert_eq!(
        count_plain_wikilinks("参见 [[目标|例子]] 和 [[目标.md]]，不解析 `[链接](a)`"),
        Ok(2)
    );
    for disallowed in [
        "[[目标#标题]]",
        "![[目标]]",
        "[[folder/目标]]",
        "[[../目标]]",
        "[[book:目标]]",
        "[例子](https://example.com)",
        "![图](image.png)",
        "<!-- raw HTML -->",
    ] {
        assert!(count_plain_wikilinks(disallowed).is_err(), "{disallowed}");
    }
}
