//! A model can emit a well-formed question that ignores the requested
//! number of alternatives. Keep the rest of that pack usable. Never drop
//! alternatives, reorder them or guess a replacement key.
use super::*;

pub(crate) fn requested(prompt: &str) -> Option<usize> {
    let compact: String = prompt.split_whitespace().collect();
    let mut candidates = [
        (2, ["二选一", "两选一", "两个选项"]),
        (3, ["三选一", "三个选项", "三选1"]),
        (4, ["四选一", "四个选项", "四选1"]),
        (5, ["五选一", "五个选项", "五选1"]),
    ]
    .into_iter()
    .filter_map(|(n, terms)| {
        let digit = char::from(b'0' + n as u8);
        let numeric = compact.match_indices(digit).any(|(i, _)| {
            let rest = &compact[i + 1..];
            !compact[..i].ends_with(|c: char| c.is_ascii_digit())
                && (rest.starts_with("选一")
                    || rest.starts_with("个选项")
                    || rest
                        .strip_prefix("选1")
                        .is_some_and(|s| !s.starts_with(|c: char| c.is_ascii_digit())))
        });
        (numeric || terms.iter().any(|s| compact.contains(s))).then_some(n)
    });
    let count = candidates.next()?;
    candidates.next().is_none().then_some(count)
}

// Project the hint from the same saved question on reopen, including for
// older pending packs. The prompt is not copied into the Studio queue.
pub(crate) fn drafts(db: &Connection, book: Uuid) -> Result<Value> {
    let mut queue = adaptive::drafts(db, book)?;
    let Some(items) = queue.as_array_mut().filter(|rows| !rows.is_empty()) else {
        return Ok(queue);
    };
    let mut pending = items
        .iter_mut()
        .filter_map(|row| {
            let id = row["draft"].as_str()?.to_owned();
            Some((id, row))
        })
        .collect::<std::collections::HashMap<_, _>>();
    let mut stmt = db.prepare_cached(
        "SELECT d.id,json_extract(j.body,'$.prompt') FROM activity_drafts d
         JOIN study_questions q ON d.id=q.id JOIN jobs j ON q.pack=j.id
         WHERE d.book=? AND d.state='pending' AND j.state='done'",
    )?;
    let mut rows = stmt.query([book.to_string()])?;
    while let Some(row) = rows.next()? {
        let id: String = row.get(0)?;
        if let Some(item) = pending.get_mut(&id)
            && let Some(prompt) = row.get::<_, Option<String>>(1)?
            && let Some(expected) = requested(&prompt)
            && item["activity"]["exercise"]["choices"]
                .as_array()
                .is_some_and(|a| a.len() != expected)
        {
            item["requested_choices"] = json!(expected);
        }
    }
    Ok(queue)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn distinguish_choice_count_from_question_count() {
        assert_eq!(requested("请出两道三选一的考研阅读题"), Some(3));
        assert_eq!(requested("生成 4选1 单选题"), Some(4));
        assert_eq!(requested("请给我一道五选一题"), Some(5));
        assert_eq!(requested("每道题设置 3 个选项"), Some(3));
        assert_eq!(requested("15 个选项"), None);
        assert_eq!(requested("请出三道题"), None);
        assert_eq!(requested("三选一和四选一各出一题"), None);
    }
}
