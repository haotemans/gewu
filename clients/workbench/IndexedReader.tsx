import { token, cleanup, computed, Scroll, Text, View, effect, signal } from "nsh";
import { Button, DataTable, Select, Tab, Tabs, Toolbar, type DataTableRef, type DataTableCell } from "nsh/base";
import { api, type Doc, type Part } from "./sdk";
import { columnWidth, displayCell, sheetLocation, slideHeadings, wordWindows, type SheetLocation, type OfficeView, type SheetView, type WordView } from "./office";
import { WordDocument, WordOutline } from "./WordDocument";
import { SlideDocument } from "./SlideDocument";
import { Meter, Modes, Rule, Tool, rail, toolFocus } from "./ReaderControls";
import { chartColumns, partLabel, sheetData, sheetSeries, type Sheet } from "./passages";
import { tokens, tabularNums } from "./theme";
import { Icon } from "./Art";
export { ReadingText } from "./ReadingText";
import { ReadingText } from "./ReadingText";
import { Comparison } from "./Comparison";

const row = { flexDirection: "row", alignItems: "center", gap: 8 } as const;
const small = () => ({ color: tokens.secondary, fontSize: 12.5 });

function SheetComparison(p: { sheet: Sheet; columns: string[]; current?: number; activeColumn?: string; select: (i: number) => void }) {
  const column = signal(p.columns[0]), start = signal(1), cursor = signal(0), count = signal(6);
  const total = p.sheet.rows.length;
  effect(() => {
    const active = p.activeColumn;
    if (active && p.columns.includes(active)) column.set(active);
  });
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
          <Tabs accessibilityLabel="对比数据列" style={row}>
            <Each of={p.columns} key={(key) => key}>
              {(key) => (
                <Tab selected={column() === key()} onPress={() => column.set(key())}
                  style={{ paddingVertical: 6, paddingHorizontal: 10, maxWidth: 170, borderRadius: 8,
                    borderWidth: 1, borderColor: "transparent",
                    backgroundColor: column() === key() ? tokens.mistBlueSoft : tokens.paperSubtle }}
                  focusVisibleStyle={toolFocus()} hoverStyle={{ borderColor: tokens.mistBlueBorder }} activeStyle={{ opacity: 0.72 }}>
                  <Text style={{ ...small(), fontWeight: 600, numberOfLines: 1,
                    color: column() === key() ? tokens.mistBlueText : tokens.secondary }}>
                    {key() + " · " + p.sheet.rows[0][key()]}
                  </Text>
                </Tab>
              )}
            </Each>
          </Tabs>
        </Scroll>
        <If when={total - 1 > count()}>
          <Each of={[-1, 1]} key={(d) => d}>
            {(d) => (
              <Tool name={d() < 0 ? "上一组数据" : "下一组数据"} icon={d() < 0 ? "chevron-left" : "chevron-right"}
                disabled={d() < 0 ? start() === 1 : start() + count() >= total} onPress={() => step(d())} />
            )}
          </Each>
        </If>
      </View>
      <Comparison data={data()} index={cursor()} inspect={(i) => cursor.set(i)}
        select={(i) => { cursor.set(i); p.select(start() + i); }} testID="sheet-plot"
        label="工作表列对比，点选下方标签定位该行" />
      <Text style={{ ...small(), ...tabularNums, numberOfLines: 1 }}>
        {cell() + "　" + data()[cursor()].display + "　·　点图下标签选择原表中的行"}
      </Text>
    </View>
  );
}

function Worksheet(p: { sheet: Sheet; view?: SheetView; locate?: SheetLocation; select: (value: string, issue?: string) => void }) {
  const current = signal<number | undefined>(undefined), column = signal<number | undefined>(undefined);
  const compare = signal(false), cellLabel = signal("");
  let grid: DataTableRef | undefined;
  const data = computed(() => ({
    ...p.sheet, rows: p.sheet.rows.map((r) => {
      const row = { ...r };
      for (const key of p.sheet.keys) row[key] = displayCell(p.view,key+r.index,r[key] ?? "").text;
      return row;
    }),
  }));
  const chartable = computed(() => chartColumns(data()));
  function select(index?: number, col?: number, restore = false) {
    if (index !== undefined && !p.sheet.rows[index]) return;
    current.set(index);
    column.set(col && col>0 ? col : undefined);
    cellLabel.set("");
    const key = col && p.sheet.keys[col-1];
    if (index === undefined) return p.select("");
    if (!key) return restore ? undefined : p.select(p.sheet.quotes[index]);
    const r = p.sheet.rows[index], address = key + r.index;
    const raw = r[key];
    const formatted = displayCell(p.view,address,raw ?? "");
    const quote = address + "=" + (raw ?? "");
    const known = raw !== undefined && p.sheet.quotes[index].includes(quote.trim());
    const merge = p.view?.merged.find((range) => range.startsWith(address+":"));
    cellLabel.set((merge ?? address) + "   " + (formatted.text || "空白") +
      (formatted.formula ? "   ·   " + (raw ? "公式缓存值" : "没有缓存结果") : "") +
      (known && raw && formatted.text !== raw ? "   ·   原值 " + raw : ""));
    if (restore) return;
    // An empty/missing cell must never silently widen the selection to
    // its neighbouring cells when opening Notes, Guide or Agent.
    if (!known || !raw?.trim()) {
      const issue = "此单元格没有可引用的值。请另选单元格，或点行号选择整行。";
      cellLabel.set(cellLabel() + " · " + issue);
      p.select("",issue);
    }
    else p.select(quote.trim());
  }
  function reveal() {
    const location = p.locate;
    if (!location) return;
    grid?.scrollToRow(location.row,false);
    if (location.column) grid?.scrollToColumn(p.sheet.keys[location.column-1],false);
  }
  effect(() => {
    const location = p.locate;
    if (location) { select(location.row,location.column,true); reveal(); }
  });
  function chooseCell(cell: DataTableCell) {
    grid?.focus();
    // Row selection is reserved for the explicit row number. A second
    // click on a value must not switch to sending its neighbours.
    if (!cell.column && current() === cell.row && column() === undefined) select();
    else select(cell.row,cell.column);
  }
  const columns = () => [
    { key: "index", title: "行", width: 51, fixed: true, renderCell: (cell: DataTableCell) =>
      <Button focusable={false} accessibilityLabel={"选择第 " + cell.text + " 行"}
        onPress={() => chooseCell(cell)} style={{ flex: 1, height: 35, justifyContent: "center", alignItems: "center" }}
        hoverStyle={{ backgroundColor: tokens.mistBlueSoft }}>
        <Text style={{ ...small(), ...tabularNums, fontWeight: 600 }}>{cell.text}</Text>
      </Button> },
    ...p.sheet.keys.map((key) => ({
      key, title: key, width: columnWidth(p.view,key), grow: 1,
      renderCell: (cell: DataTableCell) => {
        const r = p.sheet.rows[cell.row];
        if (!r) return null;
        const { style, formula } = displayCell(p.view, key + r.index, r[key] ?? "");
        return (
          <Button focusable={false} accessibilityLabel={"选择单元格 " + key + r.index} onPress={() => chooseCell(cell)}
            style={{ flex: 1, height: 35, justifyContent: "center", alignItems: "stretch", paddingHorizontal: 9,
              backgroundColor: cell.selected ? tokens.mistBlueSoft : style?.fill ?? (style?.color ? token("document") : "transparent") }}
            hoverStyle={{ boxShadow: "inset 0 0 0 1px " + token("handle") }}>
            <Text style={{ ...tabularNums, fontSize: 13.5, numberOfLines: 1, textAlign: style?.align ?? (p.view?.cells[key+r.index]?.kind === "number" ? "right" : "left"),
              color: cell.selected ? tokens.ink : style?.color ?? (style?.fill ? token("document-ink") : formula ? tokens.mistBlueText : tokens.ink),
              fontWeight: style?.bold ? 650 : 400 }}>{cell.text}</Text>
          </Button>
        );
      },
    })),
  ];
  return (
    <View style={{ flex: 1, gap: 8 }}>
      <View style={{ ...rail, flexWrap: "wrap" }}>
        <Text style={{ ...small(), ...tabularNums, flex: 1, numberOfLines: 1 }}>
          {p.sheet.rows.length + " 行 · " + p.sheet.keys.length + " 列" + (p.view?.merged.length ? " · 合并范围按左上角取值" : "")}
        </Text>
        <If when={!!chartable().length}>
          <Tool icon="chart-no-axes-column" kind="subtle" onPress={() => compare.set(!compare())}
            label={compare() ? "收起图表" : "按列对比"} tip="首行作为列名，点图下标签可选择原表行" />
        </If>
      </View>
      <If when={!!chartable().length && compare()}>
        <SheetComparison sheet={data()} columns={chartable()} current={current()} activeColumn={p.sheet.keys[(column() ?? 0)-1]}
          select={(i) => { select(i); grid?.scrollToRow(i); }} />
      </If>
      <DataTable ref={grid} onLayout={reveal} testID="sheet-grid" accessibilityLabel="工作表，点选单元格或按行号选择整行"
        style={{ flex: 1, borderWidth: 1, borderColor: tokens.borderSubtle, borderRadius: 10, overflow: "hidden" }}
        data={data().rows} columns={columns()} rowHeight={36} headerHeight={32} fontSize={14} stripe
        styles={{
          root: { color: tokens.ink },
          headerCell: { backgroundColor: token("sheet-heading"), paddingHorizontal: 10, fontWeight: 600, color: tokens.secondary },
          rowOdd: { backgroundColor: tokens.paperSubtle },
          rowSelected: { backgroundColor: tokens.mistBlueSoft },
          cell: { paddingHorizontal: 0, borderRightWidth: 1, borderBottomWidth: 1, borderColor: tokens.divider },
          selectionOutline: { borderWidth: 1.5, borderColor: tokens.mistBlueText },
        }}
        resizableColumns cellSelectable rowSelectable rowHeader={false}
        selection={current() === undefined ? null : { row: current(), column: column() }}
        onSelectionChange={(e) => select(e.selection?.row ?? undefined, e.selection?.column ?? undefined)}
      />
      <Text style={{ ...small(), numberOfLines: 2 }}>
        {current() === undefined ? "点单元格选取原值，点行号选择整行。" :
          column() ? cellLabel() : "已选第 " + p.sheet.rows[current()!].index + " 行，再点一次取消。"}
      </Text>
    </View>
  );
}

type ReaderProps = {
  doc: Doc; parts: Part[]; index: number; focus: string; clearFocus: () => void;
  move: (i: number) => void; select: (value: string, issue?: string) => void; print?: () => void;
};

function FileText(p: { part: Part; focus: string; select: (text: string) => void }) {
  return (
    <Scroll style={{ flex: 1 }}>
      <View style={{ gap: 8, padding: 10 }}>
        <If when={!!p.part.text.trim()} else={<Text style={small()}>此部分没有索引文字。</Text>}>
          <ReadingText plain text={p.part.text} focus={p.focus} select={p.select} />
        </If>
      </View>
    </Scroll>
  );
}

// One keyed instance per layout window. Late image data from a previous
// revision, slide or workbook can never replace the active page.
function OfficePage(p: ReaderProps & {
  start: number; end: number; pages: number[]; zoom: number; setZoom: (value: number) => void;
  raw: boolean; setRaw: (value: boolean) => void; word: boolean; excel: boolean; office: boolean;
}) {
  const part = () => p.parts[p.index];
  const sheet = p.excel ? sheetData(part()) : undefined;
  const view = signal<OfficeView | undefined>(undefined), pending = signal(p.office), failed = signal(false);
  const outline = signal(false), width = signal(700), jump = signal(0);
  let closed = false;
  cleanup(() => { closed = true; });
  if (p.office) {
    const id = p.doc.id, rev = p.doc.rev, first = p.parts[p.start].part;
    void api.office(p.doc, first, p.end - p.start).then((value) => {
      if (closed || p.doc.id !== id || p.doc.rev !== rev || value?.part !== first) return;
      view.set(value);
    }).catch(() => { if (!closed) failed.set(true); }).finally(() => { if (!closed) pending.set(false); });
  }
  const wordView = () => view()?.kind === "word" ? view() as WordView : undefined;
  const slide = () => {
    const data = view();
    return data?.kind === "slide" && data.shapes.length ? data : undefined;
  };
  const sheetView = () => { const data = view(); return data?.kind === "sheet" ? data : undefined; };
  const cell = computed(() => sheet && sheetLocation(sheet,p.focus));
  const raw = computed(() => {
    if (p.raw || p.word || !p.focus) return p.raw;
    if (p.focus.trim() === part().text.trim() || cell()) return false;
    // Show the graphical view when a citation has an exact visual target.
    // Arbitrary substrings still open in text view for precise highlighting.
    return !slide()?.shapes.some((shape) => shape.lines.map((l) => l.text).join("\n").includes(p.focus));
  });
  const choose = (text: string, issue?: string) => {
    p.clearFocus();
    p.select(text,issue);
  };
  const current = () => view()?.tabs?.find((v) => v.part === part().part);
  const order = computed(() => {
    if (!view()?.tabs?.length) return p.pages;
    const positions = new Map(p.parts.map((v,i) => [v.part,i]));
    return view()!.tabs!.map((v) => positions.get(v.part)).filter((n): n is number => n !== undefined);
  });
  const choices = computed(() => {
    if (!view()?.tabs?.length) return [];
    const names = new Map(view()!.tabs!.map((tab) => [tab.part,tab.label]));
    const headings = p.excel ? [] : slideHeadings(p.parts);
    return order().map((i) => {
      const item = p.parts[i], name = names.get(item.part) ?? item.label;
      const heading = headings[i];
      return { value: String(i), title: !heading ? name : name + "  ·  " + heading.slice(0,40) };
    });
  });
  const pos = () => order().indexOf(p.start);
  const adjacent = (step: number) => order()[pos()+step];
  const label = () => current()?.label ?? partLabel(p.doc.title,part()?.part ?? 0,part()?.label);
  const count = () => p.word ? (p.start+1) + "–" + p.end + " / " + p.parts.length :
    (pos()+1) + " / " + p.parts.length;
  const switchRaw = (value: boolean) => { p.setRaw(value); p.clearFocus(); p.select(""); outline.set(false); };
  const native = () => p.word ? "排版" : p.excel ? "表格" : "幻灯片";
  const tabs = () => view()?.tabs?.slice(Math.max(0,pos()-5),Math.max(0,pos()-5)+16) ?? [];
  return (
    <View style={{ flex: 1, gap: 10 }} onLayout={(e) => width.set(e.bounds.size.width)}>
      <If when={p.office || p.pages.length > 1}>
        <View style={{ ...rail, gap: width() < 560 ? 3 : 7, flexWrap: "wrap" }}>
          <Toolbar accessibilityLabel="文档导航" style={{ ...rail, flexGrow: 1 }}>
            <If when={p.pages.length > 1}>
              <Tool icon="chevron-left" name="上一部分" tip={p.word ? "前一组段落" : "上一部分"}
                disabled={adjacent(-1) === undefined} onPress={() => p.move(adjacent(-1))} />
            </If>
            <If when={choices().length > 1} else={
              <Text style={{ ...small(), color: tokens.ink, ...tabularNums, fontWeight: 600, numberOfLines: 1, flexShrink: 1 }}>
                {p.word && width() < 550 ? label() : label() + "   ·   " + count()}
              </Text>
            }>
              <Select accessibilityLabel={p.excel ? "跳转工作表" : "跳转幻灯片"} items={choices()} value={String(p.start)}
                onChange={({value}) => { if (value !== null) p.move(Number(value)); }}
                searchable={choices().length > 6} searchPlaceholder={p.excel ? "搜索工作表" : "搜索标题或页码"}
                searchAccessibilityLabel="搜索文档位置" offset={5}
                searchStyle={{ ...small(), padding: 10, color: tokens.ink, backgroundColor: tokens.paperSubtle, borderRadius: 7 }}
                popupStyle={{ maxWidth: Math.min(420,width()-10), padding: 5, gap: 5, borderRadius: 11,
                  backgroundColor: tokens.paper, borderWidth: 1, borderColor: tokens.borderStrong, boxShadow: tokens.raised }}
                itemClass="focus:bg-accent selected:text-primary"
                itemStyle={{ fontSize: 13, color: tokens.ink, paddingVertical: 9, paddingHorizontal: 12, borderRadius: 7 }}
                empty={<Text style={{ ...small(), padding: 12 }}>没有匹配项</Text>}
                trigger={
                  <View style={{ ...rail, paddingHorizontal: 6, minHeight: 32, maxWidth: Math.min(224,width()*0.5),
                    borderRadius: 7, borderColor: "transparent", borderWidth: 1 }}
                    hoverStyle={{ backgroundColor: tokens.mistBlueSoft }} focusVisibleStyle={toolFocus()}>
                    <Text style={{ ...small(), color: tokens.ink, ...tabularNums, fontWeight: 600, flexShrink: 1, numberOfLines: 1 }}>
                      {label() + "   ·   " + count()}
                    </Text>
                    <Icon name="chevron-down" size={14} />
                  </View>
                } />
            </If>
            <If when={p.pages.length > 1}>
              <Tool icon="chevron-right" name="下一部分" tip={p.word ? "后一组段落" : "下一部分"}
                disabled={adjacent(1) === undefined} onPress={() => p.move(adjacent(1))} />
            </If>
            <If when={!!wordView()?.outline.length && !raw()}>
              <Rule />
              <Tool icon="list-checks" label={width() < 410 ? undefined : "目录"} name="目录" selected={outline()} onPress={() => outline.set(!outline())} />
            </If>
          </Toolbar>
          <If when={!raw() && (p.word || !!slide())}>
            <Toolbar accessibilityLabel="调整阅读大小" style={rail}>
              <Tool name="缩小文档" icon="minus" disabled={p.zoom<=0.7} onPress={() => p.setZoom(Math.max(0.7,p.zoom-0.15))} />
              <Tool name="还原文档大小" label={Math.round(p.zoom*100) + "%"} onPress={() => p.setZoom(1)} />
              <Tool name="放大文档" icon="plus" disabled={p.zoom>=2.5} onPress={() => p.setZoom(Math.min(2.5,p.zoom+0.15))} />
            </Toolbar>
          </If>
          <If when={p.office && !!p.print}>
            <Tool icon="printer" label={width() > 650 ? "打印预览" : undefined} name="打印预览"
              tip="用本机 LibreOffice 和 Poppler 查看打印版式" onPress={() => p.print?.()} />
          </If>
          <If when={p.word || !!sheet || !!slide()}>
            <Modes options={[native(),"原文"]} active={raw() ? "原文" : native()} onChange={(v) => switchRaw(v === "原文")} />
          </If>
        </View>
        <If when={outline() && !!wordView()}>
          <WordOutline view={wordView()!} parts={p.parts}
            move={(i) => { p.move(i); jump.set(jump()+1); }} close={() => outline.set(false)} />
        </If>
        <If when={pending() && !raw()}><Meter label="正在读取文档版式" value={0} pending /></If>
        <If when={failed() && !raw()}>
          <Text style={small()}>未载入增强版式，正在使用本地索引。</Text>
        </If>
        <If when={!!view()?.omitted && !raw()}>
          <Text style={small()}>有部分图片或图形未显示，可切到原文核对文字。</Text>
        </If>
      </If>
      <If when={p.word}>
        <WordDocument parts={p.parts} start={p.start} end={p.end} index={p.index} view={raw() ? undefined : wordView()}
          plain={raw()} jump={jump()} zoom={raw() ? 1 : p.zoom} focus={p.focus} move={p.move} select={p.select} />
      </If>
      <If when={!p.word && (p.raw || !pending() && (raw() || !sheet && !slide()))}>
        <FileText part={part()} focus={p.focus} select={p.select} />
      </If>
      <If when={!!sheet && !raw()}>
        <Worksheet sheet={sheet!} view={sheetView()} locate={cell()} select={choose} />
      </If>
      <If when={!!slide() && !raw()}>
        <SlideDocument page={slide()!} text={part().text} zoom={p.zoom} focus={p.focus}
          select={choose} openText={() => switchRaw(true)} />
      </If>
      <If when={p.excel && tabs().length > 1}>
        <Scroll horizontal style={{ height: 36, flexShrink: 0 }}>
          <Toolbar accessibilityLabel="切换工作表" style={rail}>
            <Each of={tabs()} key={(v) => v.part}>
              {(v) => <Tool icon="layout-grid" label={v().label} selected={v().part === part().part}
                onPress={() => p.move(p.parts.findIndex((item) => item.part===v().part))} />}
            </Each>
          </Toolbar>
        </Scroll>
      </If>
    </View>
  );
}

export function IndexedReader(p: ReaderProps) {
  const word = () => /\.docx$/i.test(p.doc.title);
  const office = () => /\.(docx|pptx|xlsx)$/i.test(p.doc.title);
  const pages = computed(() => word() ? wordWindows(p.parts) : p.parts.map((_,i) => i));
  const first = () => pages().findLast((offset) => offset <= p.index) ?? 0;
  const end = () => pages().find((offset) => offset > p.index) ?? p.parts.length;
  const zoom = signal(1), raw = signal(false);
  effect(() => { void p.doc.id; void p.doc.rev; zoom.set(1); raw.set(false); });
  return (
    <Each of={p.parts[p.index] ? [first()] : []} key={(offset) => p.doc.id + ":" + p.doc.rev + ":" + offset}>
      {(start) => (
        <OfficePage doc={p.doc} parts={p.parts} index={p.index} start={start()} end={end()} pages={pages()}
          focus={p.focus} word={word()} excel={/\.xlsx$/i.test(p.doc.title)} office={office()}
          move={p.move} select={p.select} clearFocus={p.clearFocus} print={p.print}
          zoom={zoom()} setZoom={(value) => zoom.set(value)} raw={raw()} setRaw={(value) => raw.set(value)} />
      )}
    </Each>
  );
}
