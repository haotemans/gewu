import { token, Clipboard, computed, effect, Image, Scroll, signal, Text, View, type ScrollRef, type TextStyle } from "nsh";
import { Button, Table, TableBody, TableCell, TableRow } from "nsh/base";
import { blocks, type Entry, type Block, type WordView } from "./office";
import { ReadingText } from "./ReadingText";
import { Tool, hint, rail, toolFocus } from "./ReaderControls";
import { wordParagraph } from "./passages";
import type { Part } from "./sdk";
import { tokens as t, tabularNums } from "./theme";

type Props = {
  parts: Part[]; start: number; end: number; index: number; view?: WordView;
  plain: boolean; jump: number; zoom: number; focus: string; move: (index: number) => void; select: (value: string) => void;
};
const small = () => ({ fontSize: 12.5, color: t.secondary, lineHeight: 18 });
const row = { ...rail, alignItems: "flex-start" } as const;

function face(entry: Entry, zoom: number): TextStyle {
  const style = entry.style;
  const table = entry.part.metadata?.cell;
  const heading = style?.level ?? 0;
  const size = style?.size ? style.size * 4/3 : heading ? Math.max(16,28-3*heading) : table ? 14 : 16;
  const px = Math.max(12,Math.min(52,size)) * zoom;
  return {
    fontSize: px, lineHeight: Math.round(px * (table || heading ? 1.36 : 1.66)),
    fontWeight: style?.bold || heading ? 650 : 400,
    fontStyle: style?.italic ? "italic" : "normal",
    color: style?.color ?? token("document-ink"),
  };
}

function Paragraph(p: { reader: Props; entry: Entry; width: number }) {
  const style = () => p.entry.style;
  const selected = () => p.reader.index === p.entry.index;
  const table = () => p.entry.part.metadata?.cell;
  const marker = () => style()?.marker;
  const number = () => p.entry.part.part + 1;
  const label = () => "选择第 " + number() + " 段";
  const images = () => style()?.pictures ?? [];
  const focus = () => selected() ? p.reader.focus : "";
  const rich = computed(() => wordParagraph(p.entry.part,style(),focus()));
  const displayMath = () => rich().blocks[0]?.type === "math";
  const pictureWidth = (px?: number) => Math.min(px ? px * p.reader.zoom : 360, Math.max(40,p.width-55));
  function select(text: string) {
    if (text && !selected()) p.reader.move(p.entry.index);
    if (text || selected()) p.reader.select(text);
  }
  return (
    <View style={{ ...row, gap: 5, paddingTop: table() ? 0 : Math.min(style()?.before ?? 3,22),
      paddingBottom: table() ? 0 : Math.min(style()?.after ?? 5,17) }}>
      <If when={!table()}>
        <Button accessibilityLabel={label()} selected={selected()} testID={"word-paragraph-" + number()}
          onPress={() => p.reader.move(p.entry.index)}
          tooltip={hint("选中这一段作为伴读、笔记或 Agent 的原文")}
          style={{ minWidth: 27, paddingHorizontal: 3, marginTop: 1, height: 24, borderRadius: 6,
            alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: "transparent" }}
          focusVisibleStyle={toolFocus()} activeStyle={{ opacity: 0.7 }} hoverStyle={{ backgroundColor: token("document-selected") }}
          selectedStyle={{ backgroundColor: token("document-selected") }}>
          <Text style={{ ...small(), ...tabularNums, color: selected() ? token("document-primary") : token("document-secondary"),
            fontSize: 11.5, fontWeight: selected() ? 650 : 450 }}>{number()}</Text>
        </Button>
      </If>
      <View style={{ ...row, flex: 1, marginLeft: table() ? 0 : Math.min(65, style()?.indent ?? (style()?.depth ?? 0) * 18),
        backgroundColor: style()?.fill ?? "transparent", borderRadius: style()?.fill ? 6 : 0,
        paddingHorizontal: style()?.fill ? 10 : 2, paddingVertical: style()?.fill ? 7 : 0 }}>
        <If when={!!marker()}>
          <Text style={{ ...face(p.entry,p.reader.zoom), minWidth: 18, textAlign: "center" }}>{marker()}</Text>
        </If>
        <View style={{ flex: 1, gap: 5,
          backgroundColor: focus() && displayMath() ? token("document-highlight") : "transparent" }}>
          <If when={!!p.entry.part.text || !images().length && !table()}>
            <ReadingText text={p.entry.part.text || " "} plain document={rich()}
              face={displayMath() ? { fontSize: 19*p.reader.zoom, lineHeight: 31*p.reader.zoom, color: token("document-ink") } :
                face(p.entry,p.reader.zoom)} focus={focus()} select={select} />
          </If>
          <Each of={images()} key="index">
            {(pic) => (
              <Image src={p.reader.view?.assets[pic().asset] ?? ""} fadeDuration={0} accessibilityLabel={pic().alt || "文档插图"}
                style={{ alignSelf: style()?.align === "right" ? "flex-end" : style()?.align === "center" ? "center" : "flex-start",
                  width: pictureWidth(pic().width), objectFit: "contain",
                  height: Math.min(640, pictureWidth(pic().width) * ((pic().height || 180) / (pic().width || 320))) }} />
            )}
          </Each>
        </View>
      </View>
    </View>
  );
}

function Matrix(p: { block: Block; reader: Props; width: number }) {
  const width = () => Math.max(160,p.width-35,(p.block.columns ?? 1)*86);
  return (
    <View style={{ marginLeft: 32, marginVertical: 7 }}>
      <Scroll horizontal>
        <Table accessibilityLabel="文档表格" testID={"word-table-" + p.block.key}
          style={{ width: width(), borderWidth: 1, borderRadius: 6, overflow: "hidden", borderColor: token("document-line") }}>
          <TableBody>
            <Each of={p.block.rows ?? []} key={(r) => r.number}>
              {(r, i) => (
                <TableRow style={{ flexDirection: "row", alignItems: "stretch" }}>
                  <Each of={r().cells} key={(cell) => cell.column}>
                    {(cell, j) => (
                      <TableCell style={{
                        flexGrow: cell().weight, flexBasis: 0, minWidth: 0,
                        borderColor: token("document-line"), borderRightWidth: j() < r().cells.length-1 ? 1 : 0,
                        borderBottomWidth: !cell().continued && i()+1 < p.block.rows!.length ? 1 : 0,
                        backgroundColor: cell().entries[0].style?.cellFill ?? (r().number ? token("document") : token("document-header")),
                      }}>
                        <Each of={cell().entries} key={(e) => e.index}>
                          {(entry) => (
                            <Button onPress={() => p.reader.move(entry().index)}
                              accessibilityLabel={"选择第 " + (entry().part.part+1) + " 段"}
                              tooltip={hint("第 " + (r().number+1) + " 行 · 第 " + (cell().column+1) + " 列")}
                              style={{ flexGrow: 1, justifyContent: "center", paddingVertical: 7, paddingHorizontal: 8,
                                borderWidth: 1.5, borderColor: "transparent", minHeight: 27 }}
                              selected={p.reader.index === entry().index} selectedStyle={{ borderColor: t.mistBlue }}
                              focusVisibleStyle={toolFocus()} hoverStyle={{ borderColor: t.mistBlueBorder }}>
                              <Paragraph reader={p.reader} entry={entry()} width={width() * cell().span / (p.block.columns ?? 1)} />
                            </Button>
                          )}
                        </Each>
                      </TableCell>
                    )}
                  </Each>
                </TableRow>
              )}
            </Each>
          </TableBody>
        </Table>
      </Scroll>
    </View>
  );
}

export function WordDocument(p: Props) {
  const width = signal(560);
  const sections = computed(() => blocks(p.parts,p.start,p.end,p.view,p.plain));
  const mathWarning = computed(() => {
    if (p.plain) return false;
    const original = new Map(p.parts.slice(p.start,p.end).map((v) => [v.part,v.metadata]));
    return Array.from(original.values()).some((meta) => meta?.flat_math) ||
      p.view?.paragraphs.some((v) => v.runs.some((run) => run.math) && !original.get(v.part)?.runs?.some((r) => r.math));
  });
  const copyStatus = signal("");
  const formula = computed(() => {
    const part = p.parts[p.index];
    if (!part?.metadata?.runs?.some((r) => r.math)) return;
    return part.text;
  });
  effect(() => { void p.index; copyStatus.set(""); });
  async function copy() {
    const text = formula();
    if (!text) return;
    const result = await Clipboard.writeText(text).catch(() => "failed");
    if (text === formula()) copyStatus.set(result === "written" ? "已复制，可粘贴到 Markdown 笔记。" :
      result === "requested" ? "已请求复制。请在粘贴后核对。" : "未能复制，可切换到原文后手动选择。");
  }
  const origins = new Map<number,number>();
  let scroll: ScrollRef | undefined;
  let seenJump = 0;
  function reveal() {
    const current = sections().find((b) => b.entry?.index === p.index ||
      b.rows?.some((r) => r.cells.some((cell) => cell.entries.some((entry) => entry.index === p.index))));
    const y = current ? origins.get(current.key) : undefined;
    if (y !== undefined) scroll?.scrollTo({ y: Math.max(0,y-32), animated: false });
  }
  effect(() => {
    // Scrolling on every paragraph selection disorients the reader. Only
    // explicit outline jumps and incoming quotations move the viewport.
    if (p.jump !== seenJump || p.focus) {
      seenJump = p.jump;
      reveal();
    }
  });
  return (
    <View style={{ flex: 1, gap: 7 }}>
      <View style={{ flex: 1, borderWidth: 1, borderColor: t.divider, borderRadius: 12,
        backgroundColor: token("page-surround"), overflow: "hidden" }}>
        <Scroll ref={scroll} testID="word-scroll" style={{ flex: 1 }}>
          <View style={{ paddingVertical: 14, paddingHorizontal: 10, alignItems: "center" }}>
            <View style={{ width: "100%", maxWidth: 848, borderRadius: 3, paddingVertical: 32, paddingLeft: 11,
              paddingRight: 22, backgroundColor: token("document"), boxShadow: t.pageShadow }}>
              <View onLayout={(e) => width.set(e.bounds.size.width)}>
                <Each of={sections()} key={(b) => b.key}>
                  {(b) => (
                    <View onLayout={(e) => {
                      const y = e.bounds.origin.y;
                      if (origins.get(b().key) === y) return;
                      origins.set(b().key,y);
                      if (p.focus || p.index !== p.start && (b().key === p.index || b().rows?.some((r) =>
                        r.cells.some((c) => c.entries.some((a) => a.index === p.index))))) reveal();
                    }}>
                      <If when={!!b().entry} else={<Matrix block={b()} reader={p} width={width()} />}>
                        <Paragraph reader={p} entry={b().entry!} width={width()} />
                      </If>
                    </View>
                  )}
                </Each>
              </View>
            </View>
          </View>
        </Scroll>
      </View>
      <If when={mathWarning()}>
        <Text style={{ ...small(), color:t.creamText }}>部分公式只有索引文字，请用打印预览或原件核对结构。</Text>
      </If>
      <If when={!!formula()} else={
        <Text style={{ ...small(), numberOfLines: 1 }}>
          {p.plain ? "点段号选取原文，也可以划选文字。" : "点段号或单元格选取原文，也可以划选文字。"}
        </Text>
      }>
        <View style={rail}>
          <Text style={{ ...small(), flex: 1, numberOfLines: 2 }}>{copyStatus() || "已选含公式的段落，复制后可直接粘贴到笔记。"}</Text>
          <Tool label="复制含公式原文" icon="file-text" kind="subtle" onPress={() => void copy()} />
        </View>
      </If>
    </View>
  );
}

export function WordOutline(p: { view: WordView; parts: Part[]; move: (index: number) => void; close: () => void }) {
  const items = computed(() => {
    const positions = new Map(p.parts.map((part,i) => [part.part,i]));
    return p.view.outline.map((pin) => ({ ...pin, index: positions.get(pin.part) ?? -1 }))
      .filter((v) => v.index >= 0 && p.parts[v.index].text.trim());
  });
  return (
    <View style={{ gap: 4 }}>
      <View style={rail}>
        <Text style={{ flex: 1, fontSize: 14, fontWeight: 600, color: t.ink }}>文档目录</Text>
        <Tool name="收起目录" icon="x" onPress={p.close} />
      </View>
      <Scroll style={{ maxHeight: 165 }}>
        <Each of={items()} key={(item) => item.part}>
          {(item) => (
            <Button onPress={() => { p.move(item().index); p.close(); }}
              style={{ ...rail, paddingVertical: 6, borderRadius: 6, paddingLeft: item().level*10 }}
              hoverStyle={{ backgroundColor: t.paperSubtle }} focusVisibleStyle={toolFocus()}>
              <Text style={{ ...small(), flex: 1, color: t.ink, numberOfLines: 1 }}>{p.parts[item().index].text}</Text>
              <Text style={small()}>{"第 " + (item().part+1) + " 段"}</Text>
            </Button>
          )}
        </Each>
      </Scroll>
    </View>
  );
}
