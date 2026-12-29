import { Scroll, Text, View, effect, signal } from "nsh";
import { DataTable, TextView, type DataTableRef, type TextViewRef, type TextViewDocument } from "nsh/base";
import type { Doc, Part } from "./sdk";
import { chartColumns, partLabel, quotedRange, sheetData, sheetSeries, wordParagraph, type Sheet } from "./passages";
import { tokens, tabularNums } from "./theme";
import { Icon } from "./Art";
import { Comparison } from "./Comparison";

const row = { flexDirection: "row", alignItems: "center", gap: 8 } as const;
const small = { color: tokens.secondary, fontSize: 12.5 };
const options = { math: true, html: false, images: false };

// Literal file text, Markdown notes and responses share selection and find.
// A document's contents can never supply an action or load a remote image.
export function ReadingText(p: {
  text: string; plain?: boolean; compact?: boolean; focus?: string; document?: TextViewDocument;
  select?: (value: string) => void; link?: (url: string) => void;
  task?: (index: number, checked: boolean) => void;
}) {
  let view: TextViewRef | undefined;
  const matches = () => {
    if (!p.focus) return [];
    const text = p.plain ? p.text : TextView.plainText(TextView.parse(p.text, options));
    const match = quotedRange(text, p.focus);
    return match ? [match] : [];
  };
  const reveal = () => {
    const match = matches()[0];
    if (match) view?.revealRange(match);
  };
  effect(reveal);
  return (
    <TextView
      ref={view}
      document={p.plain ? p.document ?? { blocks: [{ type: "paragraph", content: [{ type: "text", text: p.text }] }] } : undefined}
      markdown={p.plain ? undefined : p.text}
      options={options}
      styles={{
        root: { fontSize: p.compact ? 14 : 16, lineHeight: p.compact ? 23 : 28, color: tokens.ink },
        currentSearchMatch: { backgroundColor: tokens.creamSoft, color: tokens.ink },
      }}
      selectable
      links="report"
      onLinkPress={(e) => p.link?.(e.url)}
      onTaskPress={(e) => p.task?.(e.index, e.checked)}
      onSelectionChange={(e) => { if (!e.dragging) p.select?.(e.text); }}
      searchMatches={matches()}
      currentSearchMatch={matches().length ? 0 : undefined}
      onLayout={reveal}
    />
  );
}

function SheetComparison(p: { sheet: Sheet; columns: string[]; current?: number; select: (i: number) => void }) {
  const column = signal(p.columns[0]), start = signal(1), cursor = signal(0), count = signal(6);
  const total = p.sheet.rows.length;
  const data = () => sheetSeries(p.sheet, column(), start(), count());
  const cell = () => column() + p.sheet.rows[start() + cursor()].index;
  const step = (d: number) => {
    cursor.set(0);
    start.set(start() + d * count());
  };
  effect(() => {
    const selected = Math.max(1, p.current ?? 1) - 1;
    cursor.set(0);
    start.set(1 + Math.floor(selected / count()) * count());
    cursor.set(selected % count());
  });
  return (
    <View style={{ gap: 5 }} onLayout={(e) => count.set(e.bounds.size.width < 480 ? 4 : 6)}>
      <View style={row}>
        <Scroll horizontal style={{ flex: 1, height: 34 }}>
          <View style={row}>
            <Each of={p.columns} key={(key) => key}>
              {(key) => (
                <View role="button" onPress={() => column.set(key())}
                  style={{ paddingVertical: 7, paddingHorizontal: 10, maxWidth: 170, borderRadius: 8,
                    backgroundColor: column() === key() ? tokens.mistBlueSoft : tokens.paperSubtle }}>
                  <Text style={{ ...small, fontWeight: 600, numberOfLines: 1,
                    color: column() === key() ? tokens.mistBlueText : tokens.secondary }}>
                    {key() + " · " + p.sheet.rows[0][key()]}
                  </Text>
                </View>
              )}
            </Each>
          </View>
        </Scroll>
        <If when={total - 1 > count()}>
          <Each of={[-1, 1]} key={(d) => d}>
            {(d) => (
              <View role="button" accessibilityLabel={d() < 0 ? "上一组数据" : "下一组数据"}
                disabled={d() < 0 ? start() === 1 : start() + count() >= total} disabledStyle={{ opacity: 0.3 }}
                style={{ padding: 7 }} onPress={() => step(d())}>
                <Icon name={d() < 0 ? "chevron-left" : "chevron-right"} size={16} color={tokens.secondary} />
              </View>
            )}
          </Each>
        </If>
      </View>
      <Comparison data={data()} index={cursor()} inspect={(i) => cursor.set(i)}
        select={(i) => { cursor.set(i); p.select(start() + i); }} testID="sheet-plot"
        label="工作表列对比，点选下方标签定位该行" />
      <Text style={{ ...small, ...tabularNums, numberOfLines: 1 }}>
        {cell() + "　" + data()[cursor()].display + "　·　点图下标签选择原表中的行"}
      </Text>
    </View>
  );
}

function SheetView(p: { sheet: Sheet; select: (value: string) => void }) {
  const current = signal<number | undefined>(undefined);
  const chartable = chartColumns(p.sheet), compare = signal(false);
  let grid: DataTableRef | undefined;
  function select(index?: number) {
    current.set(index);
    p.select(index === undefined ? "" : p.sheet.quotes[index]);
  }
  const columns = [
    { key: "index", title: "行", width: 55, fixed: true, renderCell: (cell: { text: string }) =>
      <Text style={{ ...small, ...tabularNums, fontWeight: 600 }}>{cell.text}</Text> },
    ...p.sheet.keys.map((key) => ({ key, title: key, width: 118, grow: 1 })),
  ];
  return (
    <View style={{ flex: 1, gap: 8 }}>
      <If when={!!chartable.length}>
        <View style={row}>
          <View role="button" style={{ ...row, padding: 6 }} onPress={() => compare.set(!compare())}>
            <Icon name="chart-no-axes-column" size={15} color={tokens.mistBlueText} />
            <Text style={{ ...small, fontWeight: 600, color: tokens.mistBlueText }}>{compare() ? "收起图表" : "按列对比"}</Text>
          </View>
          <Text style={{ ...small, flex: 1, numberOfLines: 1 }}>{"第 " + p.sheet.rows[0].index + " 行作为列名"}</Text>
        </View>
        <If when={compare()}>
          <SheetComparison sheet={p.sheet} columns={chartable} current={current()}
            select={(i) => { select(i); grid?.scrollToRow(i); }} />
        </If>
      </If>
      <DataTable
        ref={grid}
        testID="sheet-grid"
        accessibilityLabel="工作表，点选一行用于伴读"
        style={{ flex: 1, borderWidth: 1, borderColor: tokens.borderSubtle, borderRadius: 10, overflow: "hidden" }}
        data={p.sheet.rows}
        columns={columns}
        rowHeight={34}
        headerHeight={32}
        fontSize={14}
        stripe
        styles={{
          root: { color: tokens.ink },
          headerCell: { backgroundColor: "#EDF2FC", paddingHorizontal: 10, fontWeight: 600, color: tokens.secondary },
          rowOdd: { backgroundColor: tokens.paperSubtle },
          rowSelected: { backgroundColor: tokens.mistBlueSoft },
          cell: { paddingHorizontal: 10, borderRightWidth: 1, borderBottomWidth: 1, borderColor: tokens.divider },
          selectionOutline: { borderWidth: 1, borderColor: tokens.mistBlue },
        }}
        resizableColumns
        rowSelectable
        selection={current() === undefined ? null : { row: current() }}
        onRowPress={(e) => select(e.row === current() ? undefined : e.row)}
      />
      <Text style={small}>
        {current() === undefined ? "点选一行用于伴读，或切换到原文划选多行。" :
          "已选第 " + p.sheet.rows[current()!].index + " 行，再点一次取消。"}
      </Text>
    </View>
  );
}

function FilePart(p: {
  title: string; part: Part; focus: string; select: (value: string) => void; clearFocus: () => void;
}) {
  const sheet = /\.xlsx$/i.test(p.title) ? sheetData(p.part) : undefined;
  const slide = /\.pptx$/i.test(p.title);
  const raw = signal(false);
  return (
    <View style={{ flex: 1, gap: 12 }}>
      <If when={!!sheet}>
        <View style={row}>
          <Text style={{ ...small, flex: 1 }}>{sheet?.rows.length + " 行 · " + sheet?.keys.length + " 列"}</Text>
          <View role="button" onPress={() => { raw.set(!raw() && !p.focus); p.clearFocus(); p.select(""); }}
            style={{ ...row, padding: 6 }} hoverStyle={{ backgroundColor: tokens.mistBlueSoft }}>
            <Icon name="layout-grid" color={tokens.mistBlueText} size={14} />
            <Text style={{ ...small, color: tokens.mistBlueText }}>{raw() || p.focus ? "表格视图" : "查看原文"}</Text>
          </View>
        </View>
      </If>
      <If when={!!sheet && !raw() && !p.focus} else={
        <Scroll style={{ flex: 1 }}>
          <View style={slide ? {
            borderWidth: 1, borderColor: tokens.borderSubtle, borderRadius: 16,
            padding: 26, minHeight: 244, gap: 20, backgroundImage: tokens.brandGradientSoft,
          } : { gap: 8, paddingVertical: 4 }}>
            <If when={slide}>
              <View style={{ width: 38, height: 4, borderRadius: 2, backgroundImage: tokens.brandGradient }} />
            </If>
            <If when={!!p.part.text.trim()} else={<Text style={small}>此部分没有可读文字。</Text>}>
              <ReadingText plain text={p.part.text} focus={p.focus} select={p.select} />
            </If>
          </View>
        </Scroll>
      }>
        <SheetView sheet={sheet!} select={p.select} />
      </If>
    </View>
  );
}

type ReaderProps = {
  doc: Doc; parts: Part[]; index: number; focus: string; clearFocus: () => void;
  move: (i: number) => void; select: (value: string) => void;
};
const paragraphsPerPage = 24;

function WordPage(p: ReaderProps & { start: number }) {
  const entries = () => p.parts.slice(p.start, p.start + paragraphsPerPage)
    .map((part, i) => ({ part, index: p.start + i }))
    .filter((item) => !item.part.metadata?.hidden);
  return (
    <View style={{ flex: 1, gap: 9 }}>
      <Text style={small}>点段号选择伴读范围，也可直接划选段内文字。</Text>
      <Scroll style={{ flex: 1 }}>
        <View style={{ gap: 5 }}>
          <Each of={entries()} key={(entry) => entry.part.part}>
            {(entry) => (
              <View style={{ ...row, alignItems: "flex-start", borderRadius: 10, paddingVertical: 8, paddingHorizontal: 5,
                backgroundColor: p.index === entry().index ? tokens.paperSubtle : tokens.paper }}>
                <View role="button" accessibilityLabel={"选择第 " + (entry().index + 1) + " 段"}
                  onPress={() => p.move(entry().index)} style={{
                    padding: 6, minWidth: 32, borderRadius: 8, alignItems: "center",
                    backgroundColor: p.index === entry().index ? tokens.mistBlueSoft : tokens.paper,
                  }} hoverStyle={{ backgroundColor: tokens.mistBlueSoft }}>
                  <Text style={{ ...small, ...tabularNums, fontWeight: 550,
                    color: p.index === entry().index ? tokens.mistBlueText : tokens.tertiary }}>
                    {entry().index + 1}
                  </Text>
                </View>
                <View style={{ flex: 1, gap: 4 }}>
                  <If when={!!entry().part.metadata?.cell}>
                    <Text style={small}>{"表格 " + (entry().part.metadata!.cell!.table + 1) + " · " +
                      (entry().part.metadata!.cell!.row + 1) + " 行 " + (entry().part.metadata!.cell!.column + 1) + " 列"}</Text>
                  </If>
                  <ReadingText plain text={entry().part.text} document={wordParagraph(entry().part)}
                    focus={p.index === entry().index ? p.focus : ""}
                    select={(text) => {
                      if (text && entry().index !== p.index) p.move(entry().index);
                      if (text || p.index === entry().index) p.select(text);
                    }} />
                </View>
              </View>
            )}
          </Each>
        </View>
      </Scroll>
    </View>
  );
}

// Keep the index part number separate from the array index. An Office
// document can have gaps in its sheet or slide labels.
export function IndexedReader(p: ReaderProps) {
  const part = () => p.parts[p.index];
  const word = () => /\.docx$/i.test(p.doc.title);
  const size = () => word() ? paragraphsPerPage : 1;
  const start = () => Math.floor(p.index / size()) * size();
  const moves = () => p.parts.length > size();
  return (
    <View style={{ flex: 1, gap: 14 }}>
      <If when={moves() || /\.(docx|pptx|xlsx)$/i.test(p.doc.title)}>
        <View style={{ ...row, gap: 4, backgroundColor: tokens.paperSubtle, padding: 5, borderRadius: 10 }}>
          <Each of={[-1, 1]} key={(step) => step}>
            {(step) => (
              <>
                <If when={step() === 1}>
                  <Text style={{ ...small, ...tabularNums, flex: 1, textAlign: "center", numberOfLines: 1 }}>
                    {partLabel(p.doc.title, part()?.part ?? 0, part()?.label) + "   ·   " + (p.index + 1) + " / " + p.parts.length}
                  </Text>
                </If>
                <If when={moves()}>
                  <View role="button" accessibilityLabel={step() < 0 ? "上一部分" : "下一部分"}
                    disabled={!p.parts[start() + step() * size()]} disabledStyle={{ opacity: 0.32 }}
                    onPress={() => p.move(start() + step() * size())}
                    style={{ paddingVertical: 7, paddingHorizontal: 12, borderRadius: 8 }}
                    hoverStyle={{ backgroundColor: tokens.mistBlueSoft }}>
                    <Text style={{ fontSize: 13, fontWeight: 550, color: tokens.mistBlueText }}>
                      {step() < 0 ? "上一部分" : "下一部分"}
                    </Text>
                  </View>
                </If>
              </>
            )}
          </Each>
        </View>
      </If>
      <Each of={part() ? [start()] : []} key={(offset) => p.doc.id + ":" + p.doc.rev + ":" + offset}>
        {(offset) => (
          <If when={word()} else={
            <FilePart title={p.doc.title} part={part()} focus={p.focus} select={p.select} clearFocus={p.clearFocus} />
          }>
            <WordPage doc={p.doc} parts={p.parts} index={p.index} start={offset()} focus={p.focus}
              move={p.move} select={p.select} clearFocus={p.clearFocus} />
          </If>
        )}
      </Each>
    </View>
  );
}
