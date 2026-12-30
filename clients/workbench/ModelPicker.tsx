import { computed, signal, Text, View } from "nsh";
import { Checkbox, Input } from "nsh/base";
import { Icon } from "./Art";
import { CheckMark, hint, rail, Tool, toolFocus } from "./ReaderControls";
import type { ModelCatalog } from "./sdk";
import { tokens as t, ui } from "./theme";

const perPage = 5;

// Keep selections outside the paged view. Checking a row must not reset a
// search or re-filter a large service catalog when viewing the full list.
export function ModelPicker(p: {
  catalog: ModelCatalog; current: string; checked: string[]; image: boolean; legacy: boolean;
  toggle: (id: string, on: boolean) => void; use: (id: string) => void; close: () => void;
}) {
  const query = signal(""), page = signal(0), only = signal(false);
  const picked = computed(() => new Set(p.checked));
  const matches = computed(() => {
    const term = query().trim().toLowerCase();
    const all = only() ? p.checked : p.catalog.models;
    return term ? all.filter((id) => id.toLowerCase().includes(term)) : all;
  });
  const pages = () => Math.ceil(matches().length / perPage);
  const index = () => Math.min(page(), Math.max(0, pages() - 1));
  const rows = () => matches().slice(index() * perPage, (index() + 1) * perPage);
  return (
    <View style={{ gap: 3, padding: 8, borderWidth: 1, borderColor: t.hairline,
      backgroundColor: t.paper, borderRadius: 10 }}>
      <View style={{ ...rail, gap: 5, flexWrap: "wrap" }}>
        <View style={{ ...rail, flex: 1, minWidth: 118, height: 32, paddingHorizontal: 8,
          backgroundColor: t.paperSubtle, borderRadius: 7 }}>
          <Icon name="search" size={14} color={t.secondary} />
          <Input testID="ai-model-search" value={query()} placeholder="搜索模型 ID"
            onChange={(e) => { page.set(0); query.set(e.value); }}
            style={{ flex: 1, minWidth: 0, height: 30, fontSize: 13, color: t.ink }} focusStyle={toolFocus()} />
          <If when={!!query()}>
            <Tool compact icon="x" name="清空模型搜索" onPress={() => { page.set(0); query.set(""); }} />
          </If>
        </View>
        <Tool compact name="只看已选模型" label={"已选 " + p.checked.length} selected={only()}
          tip={only() ? "查看全部模型" : "只看已选模型"} onPress={() => { page.set(0); only.set(!only()); }} />
        <Tool icon="x" name="收起模型列表" compact onPress={p.close} />
      </View>
      <If when={rows().length > 0} else={
        <Text style={{ ...ui.caption, padding: 8 }}>{only() && !p.checked.length ? "尚未勾选模型" : "没有匹配的模型"}</Text>
      }>
        <Each of={rows()} key={(id) => id}>
          {(id) => (
            <View style={{ ...rail, gap: 4, height: 33, borderRadius: 7, paddingRight: 5 }}
              hoverStyle={{ backgroundColor: t.hover }}>
              <Checkbox accessibilityLabel={"勾选模型 " + id()} checked={picked().has(id())}
                onChange={(e) => p.toggle(id(), e.checked)} tooltip={hint(id())}
                style={{ ...rail, flex: 1, minWidth: 0, gap: 9, height: 33, paddingHorizontal: 8, borderRadius: 7 }}
                focusVisibleStyle={toolFocus()} activeStyle={{ opacity: 0.7 }}>
                <CheckMark on={picked().has(id())} />
                <Text style={{ ...ui.text, fontSize: 13, flex: 1, minWidth: 0, numberOfLines: 1,
                  textOverflow: "ellipsis-middle", color: p.current === id() ? t.mistBlueText : t.ink }}>{id()}</Text>
              </Checkbox>
              <If when={picked().has(id())}>
                <If when={p.current === id()} else={
                  <Tool compact name={"使用模型 " + id()} label="使用" onPress={() => p.use(id())} />
                }>
                  <Text style={{ ...ui.caption, paddingHorizontal: 7, color: t.mistBlueText }}>当前</Text>
                </If>
              </If>
            </View>
          )}
        </Each>
      </If>
      <View style={{ ...rail, justifyContent: "space-between", flexWrap: "wrap", paddingLeft: 6 }}>
        <Text style={{ ...ui.caption, fontSize: 11.5 }}>{query().trim() ? "匹配 " + matches().length + " 个" :
          (p.catalog.catalog_id ? "已获取 " : p.legacy ? "可选 " : "已保存 ") + p.catalog.models.length + " 个模型"}</Text>
        <If when={pages() > 1}>
          <View style={rail}>
            <Tool compact icon="chevron-left" name="上一页模型" disabled={!index()} onPress={() => page.set(index() - 1)} />
            <Text style={ui.caption}>{index() + 1} / {pages()}</Text>
            <Tool compact icon="chevron-right" name="下一页模型" disabled={index() + 1 >= pages()} onPress={() => page.set(index() + 1)} />
          </View>
        </If>
      </View>
      <Text style={{ ...ui.caption, paddingHorizontal: 6, fontSize: 11.5 }}>
        {(p.catalog.truncated ? "仅显示部分结果。" : "") + (p.image ? "请勾选支持生图的模型。" : "保存后，对话框只显示已勾选的模型。")}
      </Text>
    </View>
  );
}
