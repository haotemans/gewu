//! Local-only selection. Each result is a continuous substring of a real
//! index part. Never concatenate unrelated paragraphs into a made-up source.
use super::*;
use std::collections::HashSet;

#[derive(Serialize, Deserialize, Debug)]
#[serde(deny_unknown_fields)]
pub struct StudyDocument {
    id: Uuid,
    rev: i64,
}

struct Window {
    part: usize,
    start: usize, // byte offsets into the immutable passage
    end: usize,
    chars: usize,
    score: usize,
    hit: Option<usize>,
}

struct Index {
    doc: Document,
    parts: usize,
    chars: usize,
    windows: Vec<Window>,
}

fn keywords(focus: &str) -> Vec<String> {
    let mut words = Vec::new();
    for word in focus.split(|c: char| !c.is_alphanumeric()) {
        let lower = word.to_lowercase();
        let letters: Vec<_> = lower.chars().take(50).collect();
        if letters.len() >= 2 {
            words.push(lower);
            // Chinese search terms need not be separated by spaces.
            if !word.is_ascii() && letters.len() > 2 {
                for pair in letters.windows(2) {
                    words.push(pair.iter().collect());
                }
            }
        }
        if words.len() >= 32 {
            break;
        }
    }
    let mut seen = HashSet::new();
    words.retain(|s| seen.insert(s.clone()));
    words.truncate(32);
    words
}

fn rank(text: &str, words: &[String]) -> (usize, Option<usize>) {
    if words.is_empty() {
        return (0, None);
    }
    let lower = text.to_ascii_lowercase();
    let mut score = 0;
    let mut hit = None;
    for word in words {
        if let Some(i) = lower.find(word) {
            score += word.chars().count();
            hit.get_or_insert(i);
        }
    }
    (score, hit)
}

impl Index {
    fn push(&mut self, part: usize, text: &str, words: &[String]) {
        if text.trim().is_empty() {
            return;
        }
        self.parts += 1;
        let mut at = 0;
        while at < text.len() {
            let tail = &text[at..];
            let end = match tail.char_indices().nth(8000) {
                Some((end, _)) => tail[..end]
                    .rfind(['\n', '。', '！', '？', '.', '!', '?'])
                    .filter(|&i| i > end / 2)
                    .map(|i| i + tail[i..].chars().next().unwrap().len_utf8())
                    .unwrap_or(end),
                None => tail.len(),
            };
            let raw = &tail[..end];
            let excerpt = raw.trim();
            if !excerpt.is_empty() {
                let start = at + raw.len() - raw.trim_start().len();
                let chars = excerpt.chars().count();
                self.chars += chars;
                let (score, hit) = rank(excerpt, words);
                self.windows.push(Window {
                    part,
                    start,
                    end: start + excerpt.len(),
                    chars,
                    score,
                    hit,
                });
            }
            at += end;
        }
    }

    fn collect(
        db: &Connection,
        book: Uuid,
        source: StudyDocument,
        words: &[String],
    ) -> Result<Self> {
        let doc = document(db, source.id, None)?;
        if doc.book != book || doc.rev != source.rev || doc.archived {
            return Err("study source unavailable or changed".into());
        }
        let mut index = Index {
            doc,
            parts: 0,
            chars: 0,
            windows: vec![],
        };
        match &index.doc.content {
            Content::Note { text } => index.push(0, &text.clone(), words),
            Content::File { .. } => {
                let mut stmt =
                    db.prepare_cached("SELECT part,body FROM extracted WHERE doc=? ORDER BY part")?;
                let mut rows = stmt.query([source.id.to_string()])?;
                while let Some(row) = rows.next()? {
                    index.push(row.get(0)?, row.get_ref(1)?.as_str()?, words);
                }
            }
            _ => return Err("select a file or a note".into()),
        }
        Ok(index)
    }

    fn choose(&self, count: usize) -> Vec<&Window> {
        let len = self.windows.len();
        if count >= len {
            return self.windows.iter().collect();
        }
        if count == 0 {
            return vec![];
        }
        let mut picked = Vec::new();
        // Reserve space for strong matches and sample the remaining range,
        // including both ends. Do not let one repeated keyword win every slot.
        let mut hits: Vec<_> = self
            .windows
            .iter()
            .enumerate()
            .filter(|(_, w)| w.score > 0)
            .collect();
        hits.sort_by_key(|(_, w)| std::cmp::Reverse(w.score));
        for (i, _) in hits.into_iter().take(count.div_ceil(2)) {
            picked.push(i);
        }
        let rest = count - picked.len();
        if rest > 0 {
            let available: Vec<_> = (0..len).filter(|i| !picked.contains(i)).collect();
            for n in 0..rest {
                let i = if rest == 1 {
                    available.len() - 1
                } else {
                    n * (available.len() - 1) / (rest - 1)
                };
                picked.push(available[i]);
            }
        }
        picked.sort_unstable();
        picked.into_iter().map(|i| &self.windows[i]).collect()
    }
}

// Max-min fair allocation. Short files give back unused space so longer ones
// can use the remainder. Order is the reader's selection order.
fn split_budget(mut size: usize, wants: &[usize]) -> Vec<usize> {
    let mut order: Vec<_> = (0..wants.len()).collect();
    order.sort_by_key(|&i| wants[i]);
    let mut allocation = vec![0; wants.len()];
    for (n, i) in order.into_iter().enumerate() {
        let grant = wants[i].min(size / (wants.len() - n));
        allocation[i] = grant;
        size -= grant;
    }
    allocation
}

fn trim_to(raw: &str, limit: usize, hit: Option<usize>) -> &str {
    let chars = raw
        .char_indices()
        .map(|(n, _)| n)
        .chain([raw.len()])
        .collect::<Vec<_>>();
    if chars.len() <= limit + 1 {
        return raw;
    }
    let mid = hit.and_then(|i| chars.binary_search(&i).ok()).unwrap_or(0);
    let start = mid.saturating_sub(limit / 3).min(chars.len() - 1 - limit);
    let text = &raw[chars[start]..chars[start + limit]];
    let floor = chars[start + limit * 2 / 3] - chars[start];
    let cut = text
        .rfind(['\n', '。', '！', '？'])
        .filter(|&n| n >= floor)
        .map_or(text.len(), |i| {
            i + text[i..].chars().next().unwrap().len_utf8()
        });
    text[..cut].trim()
}

pub(crate) fn sources(
    db: &Connection,
    book: Uuid,
    documents: Vec<StudyDocument>,
    focus: String,
    limit: usize,
) -> Result<Value> {
    let mut ids = HashSet::new();
    if !(1..=16).contains(&documents.len())
        || !(documents.len()..=64).contains(&limit)
        || documents.iter().any(|d| !ids.insert(d.id))
        || focus.chars().count() > 2000
    {
        return Err("select distinct study documents".into());
    }
    let tx = db.unchecked_transaction()?;
    active_book(&tx, book)?;
    let budget = library::settings(&tx, Some(book))?.context_chars;
    let words = keywords(&focus);
    let docs = documents
        .into_iter()
        .map(|d| Index::collect(&tx, book, d, &words))
        .collect::<Result<Vec<_>>>()?;
    let shares = split_budget(budget, &docs.iter().map(|d| d.chars).collect::<Vec<_>>());
    let slots = split_budget(
        limit,
        &docs
            .iter()
            .zip(&shares)
            .map(|(d, chars)| {
                if *chars >= d.chars {
                    return d.windows.len();
                }
                let average = d.chars.checked_div(d.windows.len()).unwrap_or(0);
                let min = average.clamp(24, 180);
                d.windows.len().min((chars / min).max(1))
            })
            .collect::<Vec<_>>(),
    );
    let mut excerpts = vec![];
    let mut coverage = vec![];
    for ((index, share), count) in docs.iter().zip(shares).zip(slots) {
        let windows = index.choose(count);
        let sizes = split_budget(share, &windows.iter().map(|w| w.chars).collect::<Vec<_>>());
        let mut parts = HashSet::new();
        let mut used = 0;
        let mut current = None;
        let mut body = String::new();
        for (w, size) in windows.into_iter().zip(sizes) {
            if current != Some(w.part) {
                body = gewu_context::passage(&tx, &index.doc, w.part)?;
                current = Some(w.part);
            }
            let quote = trim_to(&body[w.start..w.end], size, w.hit);
            if !quote.is_empty() {
                parts.insert(w.part);
                used += quote.chars().count();
                excerpts.push(Selection {
                    id: index.doc.id,
                    rev: index.doc.rev,
                    part: w.part,
                    quote: Some(quote.into()),
                });
            }
        }
        coverage.push(json!({"id":index.doc.id,"parts":index.parts,"included":parts.len(),"chars":index.chars,"used":used}));
    }
    tx.commit()?;
    Ok(json!({"sources":excerpts,"coverage":coverage,"budget":budget}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn short_documents_yield_space_and_limits_do_not_exclude_later_files() {
        assert_eq!(split_budget(12, &[6, 1, 18, 3]), [4, 1, 4, 3]);
        assert_eq!(split_budget(64, &[1, 2, 0]), [1, 2, 0]);
        assert_eq!(split_budget(4, &[0, 40, 21, 3]), [0, 2, 1, 1]);
        assert_eq!(split_budget(0, &[0, 1]), [0, 0]);
    }

    #[test]
    fn focus_uses_original_unicode_byte_offsets_and_whole_passages() {
        let words = keywords("解释样本量和标准误的关系，分组 SE");
        let text = format!(
            "{}样本量变为四倍，标准误减半。{}",
            "个".repeat(8100),
            "尾".repeat(8150)
        );
        let doc = Document {
            id: Uuid::new_v4(),
            book: Uuid::new_v4(),
            title: "复习".into(),
            archived: false,
            rev: 1,
            content: Content::Note { text: text.clone() },
        };
        let mut index = Index {
            doc,
            parts: 0,
            chars: 0,
            windows: vec![],
        };
        index.push(0, &text, &words);
        assert_eq!(index.parts, 1);
        assert_eq!(index.chars, text.chars().count());
        let window = index.choose(1)[0];
        let selected = trim_to(&text[window.start..window.end], 48, window.hit);
        assert!(text.contains(selected) && selected.contains("样本量变为四倍，标准误减半。"));
        assert!(selected.chars().count() <= 48);
        assert_eq!(trim_to("第一条", 0, None), "");
        assert_eq!(rank("sE", &words).1, Some(0));
    }
}
