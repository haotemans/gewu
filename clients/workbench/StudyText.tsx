import { computed, Text, type TextStyle } from "nsh";
import { TextView, type TextViewDocument, type TextViewInline } from "nsh/base";

// Only the two inline forms used in study questions are meaningful here.
// Even in a model response, links, images, tasks and HTML remain literal.
// Evidence is always displayed separately as an exact plain-text quotation.
export function studySentence(text: string): TextViewDocument | undefined {
  const content: TextViewInline[] = [];
  const marks = /`([^`\r\n]{1,120})`|\$([^$\r\n]{1,160})\$/g;
  let start = 0;
  for (const match of text.matchAll(marks)) {
    const at = match.index!;
    const end = at + match[0].length;
    const mark = text[at];
    if (text[at - 1] === "\\" || text[at - 1] === mark || text[end] === mark) continue;
    const [, code, tex] = match;
    if (tex && (tex.trim() !== tex || !/[a-zA-Z\\^_=+\-*/]/.test(tex) || /[\u3400-\u9fff]/.test(tex))) continue;
    if (at > start) content.push({ type: "text", text: text.slice(start, at) });
    content.push(code ? { type: "code", code } : { type: "math", tex });
    start = end;
  }
  if (!content.length) return;
  if (start < text.length) content.push({ type: "text", text: text.slice(start) });
  return { blocks: [{ type: "paragraph", content }] };
}

export function StudyText(p: { text: string; style: TextStyle; heading?: boolean; choice?: boolean }) {
  const doc = computed(() => studySentence(p.text));
  return (
    <If
      when={!!doc()}
      else={
        <Text role={p.heading ? "header" : undefined} style={p.style}>
          {p.text}
        </Text>
      }
    >
      <TextView
        document={doc()}
        role={p.heading ? "header" : undefined}
        styles={{ root: p.style }}
        selectable={!p.choice}
        links="report"
      />
    </If>
  );
}
