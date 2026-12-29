import { Button, Toolbar, ToolbarSeparator, TextView, type TextViewBlock } from "nsh/base";
import { Scroll, Text, View, type InputRef } from "nsh";
import { Icon } from "./Art";
import { hint, toolFocus } from "./ReaderControls";
import { tokens as t } from "./theme";

type Selection = { start: number; end: number };
const code = String.fromCharCode(96);
const formats = [
  { label: "二级标题", mark: "H2", line: true, prefix: "## ", example: "小标题" },
  { label: "加粗", mark: "B", prefix: "**", suffix: "**", example: "重点" },
  { label: "无序列表", mark: "列表", icon: "list", line: true, prefix: "- ", example: "要点" },
  { label: "任务清单", mark: "清单", icon: "list-checks", line: true, prefix: "- [ ] ", example: "待复习" },
  { label: "引用文字", mark: "引用", icon: "quote", line: true, prefix: "> ", example: "原文" },
  { label: "行内代码", mark: "</>", prefix: code, suffix: code, example: "code" },
  { label: "行内公式", mark: "ƒx", prefix: "$", suffix: "$", example: "x^2" },
];

// Use the native editor's edit operation to preserve its undo history and
// run exactly the same onChange/draft flow as a typed or pasted edit.
export function MarkdownTools(p: {
  editor: () => InputRef | undefined; selection: () => Selection | undefined; text: string;
  disabled: boolean; composing: () => boolean; onComposing: () => void;
}) {
  function format(f: (typeof formats)[number]) {
    if (p.disabled || !p.editor()) return;
    if (p.composing()) {
      p.onComposing();
      return;
    }
    const input = p.editor()!;
    const sel = p.selection() ?? { start: p.text.length, end: p.text.length };
    const a = Math.min(sel.start, sel.end), b = Math.max(sel.start, sel.end);
    const before = (f.line && a > 0 && p.text[a - 1] !== "\n" ? "\n" : "") + f.prefix;
    const value = (p.text.slice(a, b) || f.example).split("\n").join(f.line ? "\n" + f.prefix : "\n");
    input.focus();
    input.setSelection(a, b);
    input.insertText(before + value + (f.suffix ?? ""));
    input.setSelection(a + before.length, a + before.length + value.length);
  }
  return (
    <Scroll horizontal style={{ height: 36, flexShrink: 0 }}>
      <Toolbar accessibilityLabel="Markdown 格式" style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
        <Each of={formats} key={(f) => f.label}>
          {(f, i) => (
            <>
              <If when={i() === 2 || i() === 5}>
                <ToolbarSeparator style={{ width: 1, height: 17, backgroundColor: t.hairline, marginHorizontal: 4 }} />
              </If>
              <Button tooltip={hint(f().label)} focusVisibleStyle={toolFocus()} activeStyle={{ backgroundColor: t.pressed }}
                accessibilityLabel={f().label} onPress={() => format(f())} disabled={p.disabled} disabledStyle={{ opacity: 0.45 }}
                style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 4,
                  minWidth: 31, height: 31, borderRadius: 6, paddingHorizontal: 6 }}
                hoverStyle={{ backgroundColor: t.mistBlueSoft }}>
                <If when={!!f().icon}><Icon name={f().icon!} size={14} color={t.secondary} /></If>
                <Text style={{ fontSize: 13, color: t.ink, fontWeight: f().mark === "B" ? 800 : 550 }}>{f().mark}</Text>
              </Button>
            </>
          )}
        </Each>
      </Toolbar>
    </Scroll>
  );
}

function taskStates(markdown: string) {
  const doc = TextView.parse(markdown, { math: true, html: false, images: false });
  const states: boolean[] = [];
  function walk(blocks: TextViewBlock[]) {
    for (const block of blocks) {
      if (block.type === "list") {
        for (const item of block.items) {
          if (typeof item.checked === "boolean") states.push(item.checked);
          walk(item.children);
        }
      } else if (block.type === "blockquote" || block.type === "details") walk(block.children);
    }
  }
  walk(doc.blocks);
  for (const footnote of doc.footnotes ?? []) walk(footnote.children);
  return states;
}

// NSH reports a rendered task index. Check the actual parsed task states
// before applying a single-character change to the user's Markdown. This
// protects fenced examples and never re-serializes the original document.
export function toggleMarkdownTask(text: string, index: number, checked: boolean) {
  const before = taskStates(text);
  if (before[index] !== !checked) return;
  const candidates = text.matchAll(/^([ \t>]*(?:[-+*]|\d+[.)])[ \t]+\[)([ xX])\](?=[ \t]|$)/gm);
  let position = 0, tries = 0;
  for (const match of candidates) {
    if (position++ < index || (match[2] !== " ") === checked) continue;
    if (++tries > 8) break;
    const at = match.index! + match[1].length;
    const updated = text.slice(0, at) + (checked ? "x" : " ") + text.slice(at + 1);
    const after = taskStates(updated);
    if (after.length === before.length && after.every((value, i) => value === (i === index ? checked : before[i])))
      return updated;
  }
}
