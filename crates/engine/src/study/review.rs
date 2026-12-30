//! Extract explicit counts from the user's question alone. Keep a reply
//! usable even when a model ignores them. Never truncate or pad its lists.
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

/// Only constrain the total when an exact count modifies an action list.
/// Avoid confusing source counts, questions, ranges or per-document quotas
/// with a global limit. The preview shows the interpretation before dispatch.
pub(crate) fn requested_tasks(prompt: &str) -> Option<usize> {
    const ACTIONS: &str = "待办 任务 清单 行动 跟进事项 工作安排 复习建议 复习任务 学习任务 复习行动 学习行动 复习清单 办公待办";
    const VERBS: &str = "列 列出 给 给出 给我 生成 整理 整理出 提取 提取出 写 写出 拟 安排 做 设计 制定 包含 需要 共";
    const QUALIFIERS: &str =
        "至少 至多 最多 不要 不用 无需 每份 每个 每篇 每人 分别 各 不少于 不超过";
    const NUMBERS: &[&str] = &[
        "", "一", "二", "三", "四", "五", "六", "七", "八", "九", "十", "十一", "十二",
    ];
    let mut total = None;
    for sentence in prompt.split(['，', ',', '。', '；', ';', '！', '？', '\n']) {
        let text: String = sentence
            .chars()
            .filter(|c| !c.is_whitespace())
            .map(|c| match c {
                '０'..='９' => char::from(b'0' + (c as u32 - '０' as u32) as u8),
                '两' => '二',
                _ => c,
            })
            .collect();
        for (end, unit) in text.match_indices(['项', '条', '个', '件']) {
            let left = &text[..end];
            let prefix = left.trim_end_matches(|c: char| {
                c.is_ascii_digit() || "零一二三四五六七八九十百千".contains(c)
            });
            let digits = &left[prefix.len()..];
            if digits.is_empty() {
                continue;
            }
            let suffix = &text[end + unit.len()..];
            // “三个站点的待办” counts sites, “三项带负责人的待办” counts tasks.
            // Only skip modifiers that describe the contents of each item.
            let object = suffix
                .split_once('的')
                .filter(|(modifier, _)| {
                    ["带", "含", "包含", "附", "具体", "明确", "可执行", "可操作"]
                        .iter()
                        .any(|word| modifier.starts_with(word))
                })
                .map_or(suffix, |(_, noun)| noun);
            let named = ACTIONS
                .split_ascii_whitespace()
                .any(|noun| object.starts_with(noun) && !(unit == "个" && noun.ends_with("清单")));
            let reversed = ACTIONS
                .split_ascii_whitespace()
                .any(|noun| prefix.ends_with(noun))
                && matches!(suffix, "" | "即可" | "就好");
            if !named && !reversed {
                continue;
            }
            if !prefix.is_empty()
                && !reversed
                && !VERBS
                    .split_ascii_whitespace()
                    .any(|word| prefix.ends_with(word))
            {
                return None;
            }
            if QUALIFIERS
                .split_ascii_whitespace()
                .any(|word| prefix.contains(word))
                || [
                    "左右", "以内", "以上", "以下", "或", "到", "至", "～", "~", "–", "-",
                ]
                .iter()
                .any(|word| suffix.contains(word))
            {
                return None;
            }
            let n = digits
                .parse::<usize>()
                .ok()
                .or_else(|| NUMBERS.iter().position(|s| *s == digits))?;
            if !(1..=12).contains(&n) || total.is_some_and(|prev| prev != n) {
                return None;
            }
            total = Some(n);
        }
    }
    total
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

    #[test]
    fn counts_actions_without_using_other_quantities() {
        for (goal, n) in [
            ("根据课件列出两项带负责人和时间的待办。再出一道三选一题", 2),
            ("导入四份资料，列两项具体的学习行动，并出三道题", 2),
            ("请给 ３ 条复习行动", 3),
            ("四选一。清单十二项", 12),
            ("按讲义整理 10 条任务", 10),
            ("一项待办", 1),
        ] {
            assert_eq!(requested_tasks(goal), Some(n), "{goal}");
        }
        for goal in [
            "选两个选项作为练习，再列清单",
            "这三项任务有什么不同？",
            "列出二至四项待办",
            "列 2–3 条任务",
            "列出三个站点的待办",
            "给两个复习清单",
            "列出两项技术的学习任务",
            "每份各列两项待办",
            "至少给三条复习行动",
            "列三项任务或四项待办",
            "给两项待办，写三条复习建议",
            "列 13 条待办",
            "不要列两项待办",
            "清单里有 0 项",
            "给三条任务以内",
            "画两张图再出两道题",
        ] {
            assert_eq!(requested_tasks(goal), None, "{goal}");
        }
    }
}
