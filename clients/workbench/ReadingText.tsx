import { effect, type TextStyle } from "nsh";
import { TextView, type TextViewRef, type TextViewDocument } from "nsh/base";
import { quotedRange } from "./passages";
import { tokens } from "./theme";

const options = { math: true, html: false, images: false };

// Literal file text, Markdown notes and responses share selection and find.
// A document's contents can never supply an action or load a remote image.
export function ReadingText(p: {
  text: string; plain?: boolean; compact?: boolean; focus?: string; document?: TextViewDocument; face?: TextStyle;
  select?: (value: string) => void; link?: (url: string) => void;
  task?: (index: number, checked: boolean) => void;
}) {
  let view: TextViewRef | undefined, laidOut = false;
  const matches = () => {
    if (!p.focus) return [];
    const text = p.plain ? (p.document ? TextView.plainText(p.document) : p.text)
      : TextView.plainText(TextView.parse(p.text, options));
    const match = quotedRange(text, p.focus);
    return match ? [match] : [];
  };
  const reveal = () => {
    const match = matches()[0];
    if (match && laidOut) view?.revealRange(match);
  };
  effect(reveal);
  return (
    <TextView
      ref={view}
      document={p.plain ? p.document ?? { blocks: [{ type: "paragraph", content: [{ type: "text", text: p.text }] }] } : undefined}
      markdown={p.plain ? undefined : p.text}
      options={options}
      styles={{
        root: { fontSize: p.compact ? 14 : 16, lineHeight: p.compact ? 23 : 28, color: tokens.ink, ...p.face },
        highlight: { backgroundColor: tokens.creamSoft },
        currentSearchMatch: { backgroundColor: tokens.creamSoft, color: tokens.ink },
      }}
      selectable
      links="report"
      onLinkPress={(e) => p.link?.(e.url)}
      onTaskPress={(e) => p.task?.(e.index, e.checked)}
      onSelectionChange={(e) => { if (!e.dragging) p.select?.(e.text); }}
      searchMatches={p.document ? [] : matches()}
      currentSearchMatch={!p.document && matches().length ? 0 : undefined}
      onLayout={() => { laidOut = true; reveal(); }}
    />
  );
}
