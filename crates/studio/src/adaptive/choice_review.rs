//! Flag likely references to missing alternatives without guessing an answer.
//! A letter alone can also be a variable, a unit or part of a proper name.
use super::{Activity, Exercise};
use std::collections::BTreeSet;

impl Activity {
    pub fn unlisted_choices(&self) -> Vec<char> {
        match &self.exercise {
            Exercise::Multiple { choices, .. } => missing(&self.explanation, choices.len()),
            _ => vec![],
        }
    }
}

pub(super) fn missing(text: &str, count: usize) -> Vec<char> {
    let mut named = BTreeSet::new();
    let mut clauses = BTreeSet::new();
    let word = |c: char| c.is_ascii_alphanumeric() || c == '_';
    for (offset, ch) in text.char_indices() {
        let letter = match ch {
            'A'..='Z' => ch,
            'Ａ'..='Ｚ' => (b'A' + (ch as u32 - 'Ａ' as u32) as u8) as char,
            _ => continue,
        };
        let before = &text[..offset];
        let after = &text[offset + ch.len_utf8()..];
        if before.ends_with(word) || after.starts_with(word) {
            continue;
        }
        let left = before.trim_end().trim_end_matches(['(', '（']).trim_end();
        let right = after
            .trim_start()
            .trim_start_matches([')', '）'])
            .trim_start();
        let term = left
            .rsplit(|c: char| !c.is_ascii_alphabetic())
            .next()
            .unwrap_or("");
        let explicit = ["选项", "正确答案是", "答案为", "答案是", "应选", "应选择"]
            .iter()
            .any(|s| left.ends_with(s))
            || ["option", "choice", "answer"]
                .iter()
                .any(|s| term.eq_ignore_ascii_case(s))
            || right.starts_with("选项")
            || right.starts_with('项');
        if explicit {
            named.insert(letter);
        }
        // Accept implicit labels only when several distinct in-range
        // labels establish a list. This covers "选项 B …。A …，C …，D …"
        // while ignoring lone "D 触发器", cell B3, C51 and code spans.
        let start = left.is_empty()
            || left.ends_with([
                '。', '；', '，', '：', '、', '.', ',', ';', ':', '！', '？', '!', '?',
            ])
            || before.trim_end_matches([' ', '\t']).ends_with(['\r', '\n']);
        if explicit || (start && !right.starts_with(['=', '+', '-', '*', '/', '^', '(', '（'])) {
            clauses.insert(letter);
        }
    }
    let listed = |c: char| (c as usize - 'A' as usize) < count;
    if clauses.iter().filter(|&&c| listed(c)).count() >= 2 {
        named.extend(clauses);
    }
    named.into_iter().filter(|&c| !listed(c)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reviews_explicit_and_contextual_labels_without_making_up_choices() {
        let english = "原文限定为部分且可能，选项 B 准确对应。A 扩大了范围，C 扩大了范围且语气未加强，D 扩大了范围且加强了语气。";
        assert_eq!(missing(english, 3), ['D']);
        assert!(missing(english, 4).is_empty());
        assert_eq!(missing("选项（Ｄ）不对，D 项也有问题。", 3), ['D']);
        assert_eq!(
            missing("Choice D is incorrect. Option (E) is weaker.", 3),
            ['D', 'E']
        );
        assert_eq!(missing("A 正确。B 错。D 错。", 2), ['D']);
        assert_eq!(missing("应选 C。", 2), ['C']);
    }

    #[test]
    fn does_not_treat_identifiers_or_isolated_units_as_alternatives() {
        for s in [
            "实验班 B2 是 37。D 触发器有一个输入。",
            "核对 PDF、PPTX、XLSX 和 C51。",
            "答案是 DATA。参照 ID、LED 和 x_D。",
            "`D` 是变量。使用维生素 D 补充剂。",
            "A 有误，B 正确。D = 3，E + F = 42。",
            "D、E 是坐标轴。",
            "The answer is in Table D.",
        ] {
            assert!(missing(s, 3).is_empty(), "{s}");
        }
    }
}
