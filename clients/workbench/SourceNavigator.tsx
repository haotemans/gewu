import { computed, effect, List, type ListRef, platform, signal, Text, View } from "nsh";
import { Button, Checkbox, Input, Toggle, ToggleGroup } from "nsh/base";
import { Icon } from "./Art";
import { documentName, filenameStyle, formatOf } from "./LibraryControls";
import { CheckMark, hint, Tool, toolFocus, rail } from "./ReaderControls";
import type { Doc } from "./sdk";
import { tabularNums, tokens as t, ui } from "./theme";

const types = ["全部","文档","笔记"];
const rowSize = platform.idiom === "desktop" ? 36 : 48;
export function visibleSources(docs: Doc[], query: string, category: string) {
  const q = query.trim().toLowerCase();
  return docs.filter((doc) => {
    if (category === "笔记" && doc.kind !== "note") return false;
    if (category === "文档" && doc.kind !== "file") return false;
    return !q || documentName(doc).toLowerCase().includes(q) || formatOf(doc).toLowerCase().includes(q);
  });
}

// Keep numbered chapters together even in runtimes without Intl.Collator.
// A new reading task captures this order. Existing snapshots stay independent.
export function orderByTitle(docs: Doc[]) {
  const key = (d: Doc) => d.title.toLowerCase().replace(/\d+/g, (n) => n.padStart(16,"0"));
  return docs.map((doc) => ({ doc, name: key(doc) }))
    .sort((a,b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
    .map((v) => v.doc);
}

// The master checkbox affects only the visible set, including a mixed state.
export function changeVisible(docs: Doc[], visible: Doc[], selected: Set<string>, on: boolean) {
  const targets = new Set(visible.map((d) => d.id));
  return docs.filter((d) => targets.has(d.id) ? on : selected.has(d.id)).map((d) => d.id);
}

export function SourceNavigator(p: {
  docs: Doc[]; scope?: string; archive: boolean; query: string; current?: string; chosen: string[];
  byTitle: boolean; sort: () => void;
  setQuery: (text: string) => void; setChosen: (ids: string[]) => void; open: (d: Doc) => void;
  add: () => void; write?: () => void; toggleArchive: () => void; hide: () => void;
  settingsOpen: boolean; settings: () => void;
}) {
  const category = signal("全部");
  const shown = computed(() => visibleSources(p.docs,p.query,category()));
  const picked = computed(() => new Set(p.chosen));
  const count = computed(() => shown().filter((d) => picked().has(d.id)).length);
  const hidden = () => Math.max(0,picked().size-count());
  const all = () => !!shown().length && count() === shown().length;
  const mixed = () => !!count() && !all();
  const filtered = () => !!p.query.trim() || category() !== "全部";
  const action = () => p.scope ? "添加资料" : "新建笔记本";
  let list: ListRef | undefined;
  effect(() => {
    // A restored reader may be far below the first screen in a large notebook.
    const index = shown().findIndex((d) => d.id === p.current);
    if (index >= 0) list?.scrollToIndex({ index, animated: false, viewPosition: 0.4 });
  });
  effect(() => {
    void p.scope;
    void p.archive;
    category.set("全部");
  });
  function clear() {
    p.setQuery("");
    category.set("全部");
  }
  return (
    <View testID="source-surface" style={ui.sidebar}>
      <View style={{ ...ui.panelHeader, borderBottomWidth: 0, paddingRight: 10 }}>
        <Text role="header" style={{ ...ui.section, fontSize: 15 }}>{p.archive ? "已归档" : p.scope ? "资料" : "笔记本"}</Text>
        <Text style={{ ...ui.caption, ...tabularNums }}>{p.docs.length}</Text>
        <View style={{ flex: 1 }} />
        <If when={p.docs.length > 1}>
          <Toggle pressed={p.byTitle} onChange={p.sort} accessibilityLabel="按标题排序"
            tooltip={hint((p.byTitle ? "恢复资料库顺序" : "按标题排序") + " · 已打开的任务保持原顺序")}
            style={{ width: 29, height: 29, borderRadius: 7, alignItems: "center", justifyContent: "center" }}
            hoverStyle={{ backgroundColor: t.hover }} pressedStyle={{ backgroundColor: t.mistBlueSoft }}
            focusVisibleStyle={toolFocus()} activeStyle={{ opacity: 0.7 }}>
            <Icon name="order-name" size={16} color={p.byTitle ? t.mistBlueText : t.secondary} />
          </Toggle>
        </If>
        <Tool icon="panel-left" name="收起资料栏" onPress={p.hide} />
      </View>
      <View style={{ paddingHorizontal: 12, gap: 10 }}>
        <If when={!p.archive}>
          <Tool kind="brand" icon="plus" label={action()} onPress={p.add} />
        </If>
        <View style={{ ...rail, backgroundColor: t.paper, height: ui.field, borderWidth: 1,
          borderColor: t.hairline, borderRadius: ui.radius, paddingLeft: 10, paddingRight: 2, gap: 7 }}>
          <Icon name="search" color={t.secondary} size={14} />
          <Input testID="source-filter" accessibilityLabel={p.scope ? "筛选资料" : "筛选笔记本"}
            style={{ flex: 1, minWidth: 0, height: 30, fontSize: 13, color: t.ink }} focusStyle={{ backgroundColor: t.paperSubtle }}
            placeholder={p.scope ? "搜索资料" : "搜索笔记本"} value={p.query} onChange={(e) => p.setQuery(e.value)} />
          <If when={!!p.query}><Tool icon="x" name="清除搜索" onPress={() => p.setQuery("")} /></If>
        </View>
        <If when={!!p.scope}>
          <ToggleGroup accessibilityLabel="资料类型" style={{ ...rail, gap: 2, padding: 3, borderRadius: 8, backgroundColor: t.track }}>
            <Each of={types} key={(type) => type}>
              {(type) => (
                <Toggle pressed={category() === type()} accessibilityLabel={"筛选" + type()}
                  onChange={() => category.set(type())}
                  style={{ flex: 1, height: 27, alignItems: "center", justifyContent: "center", borderRadius: 6 }}
                  pressedStyle={{ backgroundColor: t.paper, boxShadow: t.lift }} focusVisibleStyle={toolFocus()}
                  hoverStyle={{ backgroundColor: t.glass }} activeStyle={{ opacity: 0.75 }}>
                  <Text style={{ fontSize: 12.5, color: category() === type() ? t.ink : t.secondary,
                    fontWeight: category() === type() ? 600 : 500 }}>{type()}</Text>
                </Toggle>
              )}
            </Each>
          </ToggleGroup>
        </If>
      </View>
      <If when={!p.archive} else={<Text style={{ ...ui.caption, margin: 14 }}>选择一项恢复到列表</Text>}>
        <Checkbox checked={all()} indeterminate={mixed()} disabled={!shown().length}
          testID="check-visible" onChange={(e) => p.setChosen(changeVisible(p.docs,shown(),picked(),e.checked))}
          style={{ ...rail, height: 36, gap: 6, paddingHorizontal: 10, marginHorizontal: 8, marginTop: 6, marginBottom: 2, borderRadius: 7 }}
          focusVisibleStyle={toolFocus()} hoverStyle={{ backgroundColor: t.hover }} disabledStyle={{ opacity: 0.5 }}>
          <Text style={{ ...ui.caption, flex: 1, numberOfLines: 1 }}>
            {filtered() ? "选择筛选结果" : p.scope ? "选择全部资料" : "选择全部笔记本"}
          </Text>
          <Text style={{ ...ui.caption, ...tabularNums, marginRight: 3 }}>{count() + " / " + shown().length}</Text>
          <CheckMark on={all()} mixed={mixed()} />
        </Checkbox>
        <If when={filtered() && hidden() > 0}>
          <Button onPress={clear} accessibilityLabel="显示全部已选范围"
            style={{ ...rail, marginHorizontal: 10, marginBottom: 5, paddingVertical: 5, paddingHorizontal: 8,
              borderRadius: 6, backgroundColor: t.mistBlueSoft }} focusVisibleStyle={toolFocus()}
            hoverStyle={{ backgroundColor: t.mistBlueHover }} activeStyle={{ opacity: 0.75 }}>
            <Text style={{ ...ui.caption, ...tabularNums, flex: 1, color: t.selectionText }}>{"另有 " + hidden() + " 项已选"}</Text>
            <Text style={{ ...ui.caption, fontWeight: 600, color: t.selectionText }}>查看全部</Text>
          </Button>
        </If>
      </If>
      <List ref={list} each={shown()} keyExtractor={(d) => d.id} estimatedItemSize={rowSize}
        style={{ flex: 1 }} contentStyle={{ paddingBottom: 10 }} testID="source-navigation"
        empty={
          <View style={{ alignItems: "center", padding: 16, gap: 8 }}>
            <Text style={ui.caption}>{filtered() ? "没有匹配项" : p.archive ? "暂无归档" : p.scope ? "暂无资料" : "暂无笔记本"}</Text>
            <If when={filtered()}><Tool icon="rotate-ccw" label="清除筛选" onPress={clear} /></If>
          </View>
        }>
        {(doc) => {
          const current = () => p.current === doc().id;
          return (
            <View style={{ height: rowSize, paddingVertical: 1, paddingHorizontal: 8 }}>
              <View style={{ ...rail, flex: 1, gap: 0, borderRadius: 8,
                backgroundColor: current() ? t.selected : "transparent" }}
                hoverStyle={{ backgroundColor: current() ? t.selected : t.hover }}>
                <Button selected={current()} onPress={() => p.open(doc())} accessibilityLabel={doc().title} tooltip={hint(documentName(doc()))}
                  focusVisibleStyle={toolFocus()} activeStyle={{ opacity: 0.7 }}
                  style={{ ...rail, flex: 1, minWidth: 0, paddingLeft: 8, height: rowSize-2, gap: 9, borderRadius: 7 }}>
                  <If when={doc().kind === "book"}><Icon name="notebook-text" size={15} color={t.secondary} /></If>
                  <Text style={{ ...filenameStyle, flex: 1, fontSize: 13.5, lineHeight: 18,
                    fontWeight: current() ? 600 : 450, color: current() ? t.selectionText : t.ink }}>
                    {documentName(doc())}
                  </Text>
                </Button>
                <If when={!p.archive} else={
                  <Tool icon="rotate-ccw" name={"恢复 " + doc().title} onPress={() => p.open(doc())} />
                }>
                  <Checkbox checked={picked().has(doc().id)} accessibilityLabel={"勾选 " + doc().title}
                    style={{ alignItems: "center", justifyContent: "center", width: 36, height: rowSize-4, borderRadius: 7 }}
                    onChange={(e) => p.setChosen(changeVisible(p.docs,[doc()],picked(),e.checked))}
                    focusVisibleStyle={toolFocus()} hoverStyle={{ backgroundColor: t.hover }}>
                    <CheckMark on={picked().has(doc().id)} />
                  </Checkbox>
                </If>
              </View>
            </View>
          );
        }}
      </List>
      <View style={{ ...rail, justifyContent: "space-between", padding: 10, borderTopWidth: 1, borderColor: t.hairline }}>
        <Tool icon={p.archive ? "chevron-left" : "archive"} label={p.archive ? "返回列表" : "归档"} onPress={p.toggleArchive} />
        <If when={!!p.scope && !p.archive && !!p.write}><Tool icon="square-pen" label="写笔记" onPress={() => p.write?.()} /></If>
        <Tool icon="settings" name="工作空间设置" selected={p.settingsOpen} onPress={p.settings} />
      </View>
    </View>
  );
}
