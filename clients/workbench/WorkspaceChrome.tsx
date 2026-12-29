import { computed, keymap, reduceMotion, signal, Text, View } from "nsh";
import { Button, Command, type CommandItem, Dialog, Popover, Toggle } from "nsh/base";
import { Icon } from "./Art";
import { FileBadge, formatOf } from "./LibraryControls";
import { hint, Meter, rail, Tool, toolFocus } from "./ReaderControls";
import type { Doc, Progress } from "./sdk";
import { tabularNums, tokens as t, ui } from "./theme";

export function PanelSwitch(p: { side: "left" | "right"; on: boolean; disabled?: boolean; toggle: () => void }) {
  const label = p.side === "left" ? "切换左栏" : "切换右栏";
  const name = p.side === "left" ? "资料与笔记" : "对话与 Studio";
  return (
    <Toggle pressed={p.on} disabled={p.disabled} onChange={p.toggle}
      accessibilityLabel={label} tooltip={hint((p.on ? "收起" : "显示") + name)}
      style={{ width: 30, height: 30, alignItems: "center", justifyContent: "center", borderRadius: 7 }}
      hoverStyle={{ backgroundColor: t.hover }} pressedStyle={{ backgroundColor: t.track }}
      focusVisibleStyle={toolFocus()} activeStyle={{ backgroundColor: t.pressed }} disabledStyle={{ opacity: 0.4 }}>
      <Icon name={"panel-" + p.side} size={17} color={p.on ? t.ink : t.secondary} />
    </Toggle>
  );
}

export function ProgressMenu(p: {
  inBook: boolean; count: number; done: number; total: number; stats: Progress;
  understood: number; diagrams: number; percent: number; compact: boolean;
}) {
  const open = signal(false);
  return (
    <Popover open={open()} onOpenChange={(e) => open.set(e.open)}
      placement="bottom" align="end" margin={8} offset={8}
      popupStyle={{ width: 276, padding: 16, gap: 11, backgroundColor: t.paper, borderWidth: 1,
        borderColor: t.hairline, borderRadius: 12, boxShadow: t.raised }}
      trigger={
        <View accessibilityLabel="查看学习进度" tooltip={hint("查看学习进度明细")}
          style={{ ...rail, height: 31, paddingHorizontal: 8, borderRadius: 7, gap: 7,
            backgroundColor: open() ? t.track : "transparent" }}
          focusVisibleStyle={toolFocus()} hoverStyle={{ backgroundColor: t.hover }}>
          <Icon name="chart-no-axes-column" color={t.mistBlueText} size={16} />
          <If when={!p.compact}>
            <Text style={{ ...ui.caption, fontWeight: 600, color: t.ink, ...tabularNums }}>
              学习进度
            </Text>
          </If>
        </View>
      }>
      <View style={{ ...rail, justifyContent: "space-between" }}>
        <Text role="header" style={ui.section}>学习进度概览</Text>
        <Text style={ui.caption}>{p.inBook ? "当前笔记本" : "全局汇总"}</Text>
      </View>
      <View style={{ ...rail, justifyContent: "space-between", marginTop: 3 }}>
        <Text style={ui.text}>Studio 练习完成</Text>
        <Text style={{ ...ui.section, color: t.mistBlueText, ...tabularNums }}>{p.done + " / " + p.total}</Text>
      </View>
      <Meter label="练习完成比例" value={p.percent} />
      <Each of={[
        [p.inBook ? "资料与笔记" : "笔记本数量", p.count + (p.inBook ? " 份" : " 本")],
        ["交互图解已理解", p.understood + " / " + p.diagrams],
        ["累计练习", p.stats.attempts + " 次"],
        ["累计得分", p.stats.earned + " / " + p.stats.possible],
      ]}>
        {(item) => (
          <View style={{ ...rail, justifyContent: "space-between" }}>
            <Text style={{ ...ui.text, color: t.secondary }}>{item()[0]}</Text>
            <Text style={{ ...ui.text, fontWeight: 600, ...tabularNums }}>{item()[1]}</Text>
          </View>
        )}
      </Each>
      <View style={{ alignItems: "flex-end", paddingTop: 6, borderTopWidth: 1, borderColor: t.divider }}>
        <Tool icon="x" label="关闭" onPress={() => open.set(false)} />
      </View>
    </Popover>
  );
}

export type WorkspaceAction = {
  id: string; label: string; icon: string; run: () => void; shortcut?: string; keywords?: string[];
};

function KeyCap(p: { text: string }) {
  return (
    <View style={{ paddingHorizontal: 6, paddingVertical: 1, borderRadius: 5,
      backgroundColor: t.paper, borderWidth: 1, borderColor: t.hairline }}>
      <Text style={{ fontSize: 11, lineHeight: 16, fontWeight: 550, color: t.secondary }}>{p.text}</Text>
    </View>
  );
}

// The launcher is local. Selection is resolved against the current snapshot,
// so a command from an earlier notebook cannot open a stale item by index.
export function WorkspaceSearch(p: {
  width: number; height: number; open: boolean; setOpen: (value: boolean) => void;
  docs: Doc[]; threads: Doc[]; actions: WorkspaceAction[];
  read: (doc: Doc) => void; reopen: (doc: Doc) => void;
  lookup?: (text: string) => void;
}) {
  const query = signal("");
  const compact = () => p.width < 940;
  const short = () => p.height < 535;
  const entries = computed(() => {
    const index = new Map<string, { item: CommandItem; doc?: Doc; icon?: string }>();
    if (!p.open) return index;
    for (const action of p.actions) {
      const { id, label, keywords, shortcut, icon } = action;
      index.set(id, { icon, item: { id, label, group: "快捷操作", keywords, shortcut } });
    }
    for (const d of [...p.docs, ...p.threads]) {
      const id = "doc/" + d.id;
      const group = d.kind === "book" ? "笔记本" : d.kind === "chat" ? "对话与伴读" : "资料与笔记";
      const keywords = [formatOf(d)?.[1] ?? "", group, d.kind === "note" ? "笔记" : ""];
      index.set(id, { doc: d, item: { id, group, label: d.title, keywords } });
    }
    return index;
  });
  const items = computed(() => {
    const list = Array.from(entries().values(), (v) => v.item);
    const q = query().trim();
    if (q && p.lookup) list.push({ id: "lookup", label: "在所选内容中检索「" + q + "」", group: "本地检索" });
    return list;
  });
  function close() {
    p.setOpen(false);
    query.set("");
  }
  function run(id: string) {
    if (!p.open) return;
    const value = entries().get(id), q = query().trim(), lookup = p.lookup;
    const action = p.actions.find((a) => a.id === id);
    close();
    if (id === "lookup" && q) lookup?.(q);
    else if (value?.doc) {
      if (value.doc.kind === "chat") p.reopen(value.doc);
      else p.read(value.doc);
    } else if (value && action) action.run();
  }
  return (
    <View style={{ flex: 1, minWidth: compact() ? 32 : 144, alignItems: compact() ? "flex-end" : "center" }}>
      <Button onPress={() => p.setOpen(true)} accessibilityLabel="搜索资料或执行操作"
        tooltip={hint("快捷搜索 · " + keymap.label("mod+k"))}
        style={{ ...rail, height: 32, width: compact() ? 32 : "100%", maxWidth: 364,
          justifyContent: "center", paddingHorizontal: compact() ? 0 : 9, borderRadius: ui.radius, gap: 8,
          backgroundColor: compact() ? "transparent" : t.paperSubtle,
          borderWidth: 1, borderColor: compact() ? "transparent" : t.divider }}
        hoverStyle={{ backgroundColor: t.track }} focusVisibleStyle={toolFocus()} activeStyle={{ opacity: 0.75 }}>
        <Icon name="search" size={15} color={t.secondary} />
        <If when={!compact()}>
          <Text style={{ flex: 1, color: t.secondary, fontSize: 12.5, numberOfLines: 1 }}>搜索资料或执行操作</Text>
          <KeyCap text={keymap.label("mod+k")} />
        </If>
      </Button>
      <Dialog open={p.open} animation={reduceMotion() ? "none" : "fade"} accessibilityLabel="快捷搜索"
        onOpenChange={(e) => { if (!e.open) close(); }} backdropStyle={{ backgroundColor: t.scrim }}
        style={{ marginHorizontal: "auto", marginTop: short() ? 10 : Math.min(136,Math.round(p.height * 0.13)),
          width: Math.min(584,Math.max(220,p.width-26)), maxWidth: "94%" }}>
        <Command items={items()} query={query()} onQueryChange={(e) => query.set(e.query)}
          onSelect={(e) => run(e.id)} onCancel={close} autoFocus
          accessibilityLabel="资料、对话与操作" searchAccessibilityLabel="搜索命令或标题"
          placeholder={p.actions.length ? "输入标题、文件类型或操作…" : "查找标题或文件类型…"}
          style={{ backgroundColor: t.paper, borderWidth: 1, borderColor: t.hairline,
            borderRadius: 14, overflow: "hidden", boxShadow: t.raised }}
          searchBarStyle={{ ...rail, paddingHorizontal: 14, gap: 10, borderBottomWidth: 1, borderColor: t.divider }}
          searchStyle={{ flex: 1, height: 52, fontSize: 15, color: t.ink }}
          searchPrefix={<Icon name="search" size={19} color={t.mistBlueText} />}
          searchSuffix={<Tool icon="x" name="关闭快捷搜索" onPress={close} />}
          listStyle={{ maxHeight: Math.max(96,Math.min(390,p.height - (short() ? 116 : 235))), padding: 6 }}
          groupStyle={{ height: 32, paddingHorizontal: 10, justifyContent: "center", color: t.secondary, fontSize: 12, fontWeight: 600 }}
          separatorStyle={{ height: 1, marginVertical: 6, backgroundColor: t.divider }}
          itemClass="focus:bg-accent active:bg-pressed-accent"
          itemStyle={{ ...rail, height: 41, paddingHorizontal: 10, borderRadius: 7 }}
          empty={<Text style={{ padding: 24, textAlign: "center", color: t.secondary, fontSize: 14 }}>未找到匹配的标题或操作</Text>}
          renderItem={(entry) => {
            const obj = entries().get(entry.id);
            return (
              <View style={{ ...rail, flex: 1, gap: 10 }}>
                <If when={!!obj?.doc && obj.doc.kind !== "chat"} else={
                  <View style={{ width: 25, alignItems: "center" }}>
                    <Icon name={obj?.icon ?? (entry.id === "lookup" ? "search" : "message-square")} size={16} color={t.secondary} />
                  </View>
                }>
                  <FileBadge doc={obj!.doc!} small />
                </If>
                <Text style={{ ...ui.text, flex: 1, numberOfLines: 1 }}>{entry.label}</Text>
                <If when={!!entry.shortcutLabel}><KeyCap text={entry.shortcutLabel!} /></If>
              </View>
            );
          }}
          footer={
            <View style={{ ...rail, gap: 12, height: 36, paddingHorizontal: 15, backgroundColor: t.paperSubtle,
              borderTopWidth: 1, borderColor: t.divider }}>
              <Text style={ui.caption}>↑ ↓  选择</Text>
              <Text style={ui.caption}>Enter  打开</Text>
              <Text style={ui.caption}>{query() ? "Esc  清空" : "Esc  返回"}</Text>
            </View>
          } />
      </Dialog>
    </View>
  );
}
