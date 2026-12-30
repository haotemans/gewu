import { computed, effect, List, type ListRef, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import type { Box, Page, Word } from "./sdk";
import { rail, Tool, toolFocus } from "./ReaderControls";
import { tabularNums, tokens as t } from "./theme";
import type { PaperProps } from "./Paper";

// Keep the original word indexes. Reflow must never turn a line or a
// character offset into an approximate PDF selection.
type Line = { first: number; line: number; words: Word[] };
export function pdfLines(words: Word[]) {
  const rows: Line[] = [];
  let row: Line | undefined;
  for (let index = 0; index < words.length; ++index) {
    const word = words[index];
    if (!row || row.line !== word.line || row.words.length >= 32) {
      row = { first: index, line: word.line, words: [] };
      rows.push(row);
    }
    row.words.push(word);
  }
  return rows;
}

// Stored PDF rectangles pass through a bottom-up coordinate system. Compare
// with a small tolerance, never by text (a quote can occur several times).
export function markedWords(words: Word[], marks: Box[]) {
  const result = new Set<number>();
  let next = 0;
  for (let i = 0; i < words.length && next < marks.length; ++i) {
    const w = words[i], box = marks[next];
    if (Math.abs(w.top-box.top) < 0.001 && Math.abs(w.left-box.left) < 0.001 &&
        Math.abs(w.bottom-box.bottom) < 0.001 && Math.abs(w.right-box.right) < 0.001) {
      result.add(i);
      next++;
    }
  }
  return result;
}

export function pdfView(page: () => Page | undefined, document: () => string | undefined) {
  const preference = signal<{ id?: string; text: boolean } | undefined>(undefined);
  const available = () => !!page()?.words.length;
  const text = () => {
    if (!available()) return false;
    const choice = preference();
    return choice && choice.id === document() ? choice.text : !!page()?.font_warning;
  };
  const size = signal(17);
  return {
    text, size, available,
    toggle: () => preference.set({ id: document(), text: !text() }),
    adjust: (step: number) => size.set(step ? Math.max(13,Math.min(27,size()+step)) : 17),
  };
}

export type PdfView = ReturnType<typeof pdfView>;

export function PdfMode(p: { view: PdfView; compact?: boolean }) {
  return (
    <If when={p.view.available()}>
      <Tool icon={p.view.text() ? "book-open" : "file-text"} compact
        name={p.view.text() ? "查看原页" : "切换到文字版"}
        label={p.compact ? undefined : p.view.text() ? "原页" : "文字版"}
        tip={p.view.text() ? "返回原页排版" : "按阅读顺序显示文字，可调字号"}
        onPress={p.view.toggle} />
    </If>
  );
}

export function PdfFontSize(p: { view: PdfView }) {
  return (
    <View style={{ ...rail, gap: 0 }}>
      <Tool name="减小文字字号" icon="minus" disabled={p.view.size() <= 13} onPress={() => p.view.adjust(-1)} />
      <Tool name="还原文字字号" label={p.view.size() + " 号"} onPress={() => p.view.adjust(0)} />
      <Tool name="增大文字字号" icon="plus" disabled={p.view.size() >= 27} onPress={() => p.view.adjust(1)} />
    </View>
  );
}

export function PdfText(p: { paper: PaperProps }) {
  let list: ListRef | undefined;
  const lines = computed(() => pdfLines(p.paper.page?.words ?? []));
  const marked = computed(() => markedWords(p.paper.page?.words ?? [], p.paper.highlights));
  const size = () => p.paper.view.size();
  let shown: Page | undefined;
  effect(() => {
    const page = p.paper.page, focus = p.paper.citationFocus;
    if (!page || !lines().length) return;
    const active = focus?.page === page ? focus : undefined;
    if (shown === page && !active) return;
    // A citation jump is transient. It must not overwrite the user's saved
    // pan and zoom. A newly mounted view can resume a selection, too.
    const timer = setTimeout(() => {
      if (!list || page !== p.paper.page || focus !== p.paper.citationFocus) return;
      shown = page;
      const target = p.paper.highlights[0];
      const word = marked().values().next().value;
      const index = word === undefined ? 0 : lines().findIndex((r) => r.first+r.words.length > word);
      list.scrollToIndex({ index: Math.max(0,index), animated: false, viewPosition: 0.28 });
      if (active) p.paper.didReveal(active, target);
    }, 0);
    return () => clearTimeout(timer);
  });
  return (
    <View style={{ flex: 1, borderRadius: 12, borderWidth: 1, borderColor: t.borderSubtle,
      backgroundColor: t.paper, overflow: "hidden" }}>
      <View style={{ ...rail, backgroundColor: t.paperSubtle, paddingHorizontal: 14, paddingVertical: 6 }}>
        <Text style={{ fontSize: 12.5, fontWeight: 650, color: t.mistBlueText }}>文字版</Text>
        <Text style={{ flex: 1, fontSize: 12.5, color: t.secondary, lineHeight: 19 }}>
          点选首尾词块。图片、公式和分栏请查看原页。
        </Text>
        <If when={p.paper.highlights.length > 0}>
          <Tool icon="x" name="取消文字标记" onPress={() => p.paper.pick(-1)} />
        </If>
      </View>
      <List testID="pdf-text" ref={list} each={lines()} keyExtractor={(r) => String(r.first)}
        estimatedItemSize={50} style={{ flex: 1 }} contentStyle={{ paddingVertical: 12 }}>
        {(line) => (
          <View style={{ flexDirection: "row", paddingVertical: 5, paddingHorizontal: 12, gap: 8,
            maxWidth: 880, width: "100%", alignSelf: "center" }}>
            <Text style={{ ...tabularNums, fontSize: 11, width: 32, textAlign: "right",
              lineHeight: Math.ceil(size()*1.6)+2, color: t.tertiary }}>
              {String(line().line+1).padStart(2,"0")}
            </Text>
            <View style={{ flex: 1, minWidth: 0, flexDirection: "row", flexWrap: "wrap", alignItems: "flex-start" }}>
              <Each of={line().words} key="index">
                {(word, i) => {
                  const index = () => line().first + i();
                  const active = () => marked().has(index());
                  return (
                    <Button testID={"pdf-word-" + index()} onPress={() => p.paper.pick(index())}
                      selected={active()} focusVisibleStyle={toolFocus()}
                      style={{ maxWidth: "100%", paddingHorizontal: 2, borderWidth: 1, borderColor: "transparent",
                        borderRadius: 4, backgroundColor: active() ? t.creamSoft : "transparent" }}
                      hoverStyle={{ backgroundColor: active() ? t.creamSoft : t.mistBlueSoft }}>
                      <Text style={{ fontSize: size(), lineHeight: Math.ceil(size()*1.6),
                        color: active() ? t.creamText : t.ink }}>{word().text}</Text>
                    </Button>
                  );
                }}
              </Each>
            </View>
          </View>
        )}
      </List>
    </View>
  );
}
