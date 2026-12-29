//! Convert a range in one rendered page to the durable PDF citation contract.
use super::*;
use gewu_core::{PdfSelection, Rect};
use gewu_research::page::Page;
pub use gewu_research::page::PdfToolsUnavailable;

/// Layout data stays on the reader bridge, never in an AI request or a
/// search result. Validate ownership and the revision on both sides of I/O.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct OfficeSource {
    book: Uuid,
    id: Uuid,
    rev: i64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct OfficeRange {
    book: Uuid,
    id: Uuid,
    rev: i64,
    part: usize,
    count: usize,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PrintRequest {
    book: Uuid,
    id: Uuid,
    rev: i64,
    index: u32,
    local_print: bool,
}

use std::sync::{Arc, Mutex};
struct Printed {
    source: String,
    pdf: Arc<Vec<u8>>,
}

/// At most one converted document per local workbench session. The PDF is
/// never indexed, persisted as a source or used for original page citations.
#[derive(Clone, Default)]
pub struct OfficeCache(Arc<Mutex<Option<Printed>>>);

impl Engine {
    fn office_document(&self, book: Uuid, id: Uuid, rev: i64) -> Result<Document> {
        let doc = document(&self.db, id, None)?;
        active_book(&self.db, book)?;
        if doc.archived
            || doc.book != book
            || doc.rev != rev
            || !matches!(doc.content, Content::File { .. })
        {
            return Err("Office document changed".into());
        }
        Ok(doc)
    }
    pub fn office_order(&self, request: OfficeSource) -> Result<Value> {
        let doc = self.office_document(request.book, request.id, request.rev)?;
        let bytes = read::bytes(&self.db, &doc)?;
        let order = gewu_research::office::navigation(&doc.title, &bytes)?;
        self.office_document(request.book, request.id, request.rev)?;
        Ok(order)
    }

    pub fn office_view(&self, request: OfficeRange) -> Result<Value> {
        let doc = self.office_document(request.book, request.id, request.rev)?;
        let bytes = read::bytes(&self.db, &doc)?;
        let view = gewu_research::office::display(&doc.title, &bytes, request.part, request.count)?;
        self.office_document(request.book, request.id, request.rev)?;
        Ok(view)
    }

    pub fn office_print(&self, request: PrintRequest, cache: &OfficeCache) -> Result<Value> {
        if !request.local_print || request.index > 100_000 {
            return Err("invalid local print request".into());
        }
        let doc = self.office_document(request.book, request.id, request.rev)?;
        let source = digest(&serde_json::to_vec(&(
            &doc.id,
            &doc.book,
            doc.rev,
            &doc.content,
            &doc.title,
        ))?);
        let pdf = {
            let mut slot = cache.0.try_lock().map_err(|_| "conversion busy")?;
            if let Some(prev) = slot.as_ref().filter(|entry| entry.source == source) {
                prev.pdf.clone()
            } else {
                let bytes = read::bytes(&self.db, &doc)?;
                let pdf = Arc::new(gewu_research::office::print_pdf(&doc.title, &bytes)?);
                *slot = Some(Printed {
                    source,
                    pdf: pdf.clone(),
                });
                pdf
            }
        };
        let view = Page::load(&pdf, request.index)?.render()?;
        self.office_document(request.book, request.id, request.rev)?;
        Ok(view)
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PageRange {
    request: Uuid,
    source: Uuid,
    index: u32,
    token: String,
    first: usize,
    last: usize,
    note: Uuid,
    rev: i64,
}

#[derive(Deserialize)]
struct Word {
    text: String,
    line: usize,
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
}

fn selection(layout: &Value, first: usize, last: usize) -> Result<PdfSelection> {
    let dimension = |k: &str| layout[k].as_f64().ok_or("invalid page");
    let x = dimension("x")?;
    let y = dimension("y")? + dimension("height")?;
    let words = layout["words"]
        .as_array()
        .and_then(|a| a.get(first..=last))
        .filter(|s| !s.is_empty() && s.len() <= 1024)
        .ok_or("invalid word range")?;
    let mut quote = String::new();
    let mut rects = vec![];
    let mut previous = None;
    for w in words {
        let w: Word = serde_json::from_value(w.clone())?;
        if let Some(line) = previous {
            quote.push(if line == w.line { ' ' } else { '\n' })
        }
        previous = Some(w.line);
        quote.push_str(&w.text);
        rects.push(Rect {
            left: x + w.left,
            right: x + w.right,
            top: y - w.top,
            bottom: y - w.bottom,
        });
    }
    Ok(PdfSelection {
        page_index: serde_json::from_value(layout["index"].clone())?,
        quote,
        rects,
    })
}

impl Engine {
    fn layout(&self, id: Uuid, index: u32, restore: Option<(Uuid, i64)>) -> Result<Page> {
        let doc = document(&self.db, id, None)?;
        active_book(&self.db, doc.book)?;
        if doc.archived {
            return Err("archived source".into());
        }
        if restore.is_some_and(|expected| expected != (doc.book, doc.rev)) {
            return Err("PDF reading position is stale".into());
        }
        let data = read::bytes(&self.db, &doc)?;
        let mut page = if restore.is_some() {
            Page::resume(&data, index)?
        } else {
            Page::load(&data, index)?
        };
        let token = digest(&serde_json::to_vec(&(
            doc.id,
            doc.rev,
            doc.content,
            &page.layout,
        ))?);
        page.layout["token"] = json!(token);
        Ok(page)
    }
    pub fn pdf_page(&self, id: Uuid, index: u32) -> Result<Value> {
        self.layout(id, index, None)?.render()
    }
    /// Restore a local position pinned to a book and file revision. Rendering
    /// runs outside a write lock; check again before returning the page.
    pub fn resume_pdf(&self, id: Uuid, index: u32, book: Uuid, rev: i64) -> Result<Value> {
        let page = self.layout(id, index, Some((book, rev)))?.render()?;
        let head = document(&self.db, id, None)?;
        active_book(&self.db, book)?;
        if head.archived || (head.book, head.rev) != (book, rev) {
            return Err("PDF changed while rendering".into());
        }
        Ok(page)
    }
    pub fn cite_range(&mut self, range: PageRange) -> Result<Value> {
        let page = self.layout(range.source, range.index, None)?;
        if page.layout["token"] != range.token {
            return Err("page changed; select again".into());
        }
        let selection = selection(&page.layout, range.first, range.last)?;
        let req = Request {
            request: range.request,
            command: Command::Apply {
                change: Change::Cite {
                    id: range.note,
                    rev: range.rev,
                    source: range.source,
                    selection,
                },
            },
        };
        self.run(req)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn transforms_range_to_pdf_space() -> Result<()> {
        let layout = json!({"x":10,"y":-30,"height":300,"index":2,"words":[
 {"text":"x","line":0,"left":1,"top":15,"right":5,"bottom":30},
 {"text":"= 1","line":0,"left":8,"top":15,"right":15,"bottom":30},
 {"text":"证明","line":1,"left":1,"top":32,"right":12,"bottom":40}]});
        let picked = selection(&layout, 0, 2)?;
        assert_eq!(picked.quote, "x = 1\n证明");
        assert_eq!(picked.page_index, 2);
        assert_eq!(
            picked.rects[0],
            Rect {
                left: 11.,
                right: 15.,
                bottom: 240.,
                top: 255.
            }
        );
        assert!(selection(&layout, 2, 0).is_err());
        assert!(selection(&layout, 0, 3).is_err());
        Ok(())
    }
}
