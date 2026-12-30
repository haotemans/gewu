import { cleanup, computed, signal, Text, View } from "nsh";
import { Toolbar } from "nsh/base";
import { api, type Doc, type Page, type Part } from "./sdk";
import { Paper } from "./Paper";
import { pdfView, PdfMode, PdfFontSize } from "./PdfText";
import { Icon } from "./Art";
import { Meter, Rule, Tool, rail } from "./ReaderControls";
import { printedMatch } from "./office";
import { partLabel } from "./passages";
import { tabularNums, tokens as t } from "./theme";

const small = () => ({ fontSize: 12.5, color: t.secondary, lineHeight: 20 });
export function OfficePrint(p: {
  doc: Doc; parts: Part[]; close: () => void; locate: (index: number, text: string) => void;
}) {
  const page = signal<Page | undefined>(undefined), busy = signal(false), issue = signal("");
  const whole = signal(true), zoom = signal<number | undefined>(undefined);
  const range = signal<number[]>([]);
  const display = pdfView(page, () => p.doc.id);
  const words = () => range().length ? page()?.words.slice(Math.min(...range()),Math.max(...range())+1) ?? [] : [];
  const target = computed(() => printedMatch(p.parts, words()));
  let closed = false;
  cleanup(() => { closed = true; });
  async function show(index: number) {
    if (busy() || closed || index < 0) return;
    busy.set(true);
    issue.set("");
    try {
      const rendered = await api.print(p.doc,index);
      if (!closed) { range.set([]); page.set({ ...rendered, token: "" }); }
    } catch (e) {
      if (!closed) issue.set(String(e));
    } finally { if (!closed) busy.set(false); }
  }
  function fit() { zoom.set(undefined); whole.set(!whole()); }
  function step(delta: number) {
    zoom.set(Math.max(50,Math.min(300,(zoom() ?? 100) + delta)));
    whole.set(false);
  }
  function locate() {
    const result = target();
    if (result) p.locate(result.index,result.quote);
  }
  return (
    <View style={{ flex: 1, gap: 10 }}>
      <View style={{ ...rail, flexWrap: "wrap" }}>
        <Tool icon="chevron-left" label="返回阅读" onPress={p.close} />
        <If when={!!page()}>
          <Toolbar accessibilityLabel="预览页导航" style={{ ...rail, flexGrow: 1, justifyContent: "center" }}>
            <Tool name="上一预览页" icon="chevron-left" disabled={busy() || !page()?.index}
              onPress={() => void show(page()!.index - 1)} />
            <Text style={{ ...small(), ...tabularNums }}>{(page()!.index+1) + " / " + page()!.pages}</Text>
            <Tool name="下一预览页" icon="chevron-right" disabled={busy() || page()!.index+1 >= page()!.pages}
              onPress={() => void show(page()!.index+1)} />
          </Toolbar>
          <Toolbar accessibilityLabel="预览页大小" style={rail}>
            <PdfMode view={display} />
            <If when={display.text()} else={
              <>
                <Tool name="缩小预览" icon="minus" disabled={zoom() === 50} onPress={() => step(-25)} />
                <Tool name="切换预览缩放" label={zoom() ? zoom() + "%" : whole() ? "整页" : "适宽"} onPress={fit} />
                <Tool name="放大预览" icon="plus" disabled={zoom() === 300} onPress={() => step(25)} />
              </>
            }>
              <PdfFontSize view={display} />
            </If>
            <Rule />
            <Tool icon="x" name="清除选区" disabled={!range().length} onPress={() => range.set([])} />
          </Toolbar>
        </If>
      </View>
      <If when={busy()}><Meter label="正在生成本地预览" value={0} pending /></If>
      <If when={!!issue()}><Text style={{ ...small(), color: t.creamText }}>{issue()}</Text></If>
      <If when={!!page()} else={
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 12 }}>
          <View style={{ maxWidth: 425, gap: 14, alignItems: "center" }}>
            <Icon name="file-text" size={32} color={t.mistBlueText} />
            <Text style={{ fontSize: 19, fontWeight: 650, color: t.ink }}>打印预览</Text>
            <Text style={{ ...small(), fontSize: 14, lineHeight: 22 }}>
              格物会调用这台电脑上的 LibreOffice 和 Poppler，按页显示排版。请只预览你信任的文件。原件保持不变，转换结果仅在本机临时使用。
            </Text>
            <Text style={small()}>分页受本机字体和打印设置影响。带外链、宏或公式等动态内容的文件请用内置阅读器。</Text>
            <Tool label={busy() ? "正在生成…" : "生成本地预览"} kind="solid" icon="maximize-2" disabled={busy()}
              onPress={() => void show(0)} />
          </View>
        </View>
      }>
        <Paper view={display} page={page()!} whole={whole()} zoom={zoom()} toggleZoom={fit}
          viewOrigin={() => ({})} moved={() => undefined} didReveal={() => undefined}
          highlights={words()} pick={(i) => range.set(i < 0 ? [] : range().length === 1 ? [range()[0],i] : [i])} />
        <View style={rail}>
          <Text style={{ ...small(), flex: 1, numberOfLines: 2 }}>
            {range().length ? target()?.quote ?? "未找到唯一原文。可缩短选区，或回到阅读模式选取。" :
              "点选首尾文字可在原文中查找。预览页码仅用于翻页。"}
          </Text>
          <If when={!!target()}>
            <Tool kind="subtle" icon="arrow-up-right"
              label={"定位" + partLabel(p.doc.title,p.parts[target()!.index].part,p.parts[target()!.index].label)}
              onPress={locate} />
          </If>
        </View>
      </If>
    </View>
  );
}
