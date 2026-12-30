import { computed, signal, Text, View } from "nsh";
import { Button, Input } from "nsh/base";
import { Icon } from "./Art";
import { rail, Tool, toolFocus } from "./ReaderControls";
import type { ModelCatalog } from "./sdk";
import { tokens as t, ui } from "./theme";

const perPage = 5;

// A service can return thousands of IDs. Only mount one page, even during search.
// Keep gateway aliases selectable when their name doesn't describe the modality.
export function ModelPicker(p: {
  catalog: ModelCatalog; selected: string; image: boolean; pick: (id: string) => void; close: () => void;
}) {
  const query = signal(""), page = signal(0);
  const matches = computed(() => {
    const term = query().trim().toLowerCase();
    return p.catalog.models.filter((id) => id.toLowerCase().includes(term));
  });
  const pages = () => Math.ceil(matches().length / perPage);
  const rows = () => matches().slice(page() * perPage, (page() + 1) * perPage);
  return (
    <View style={{ gap: 4, padding: 8, borderWidth: 1, borderColor: t.mistBlueBorder,
      backgroundColor: t.paper, borderRadius: 10 }}>
      <View style={{ ...rail, flexWrap: "wrap" }}>
        <View style={{ ...rail, flex: 1, minWidth: 118, height: 32, paddingHorizontal: 8,
          backgroundColor: t.paperSubtle, borderRadius: 7 }}>
          <Icon name="search" size={14} color={t.secondary} />
          <Input testID="ai-model-search" value={query()} placeholder="搜索模型 ID"
            onChange={(e) => { page.set(0); query.set(e.value); }}
            style={{ flex: 1, minWidth: 0, height: 30, fontSize: 13, color: t.ink }} focusStyle={toolFocus()} />
        </View>
        <Text style={ui.caption}>{query().trim() ? "匹配 " + matches().length + " 个" :
          (p.catalog.catalog_id ? "已获取 " : "已保存 ") + p.catalog.models.length + " 个模型"}</Text>
        <Tool icon="x" name="收起模型列表" compact onPress={p.close} />
      </View>
      <If when={rows().length > 0} else={
        <Text style={{ ...ui.caption, padding: 8 }}>没有匹配的模型，可在上方手动填写模型 ID。</Text>
      }>
        <Each of={rows()} key={(id) => id}>
          {(id) => (
            <Button accessibilityLabel={"选择模型 " + id()} selected={p.selected === id()} onPress={() => p.pick(id())}
              style={{ ...rail, minHeight: 32, paddingHorizontal: 9, paddingVertical: 4, borderRadius: 7,
                backgroundColor: p.selected === id() ? t.mistBlueSoft : "transparent" }}
              hoverStyle={{ backgroundColor: t.hover }} activeStyle={{ opacity: 0.7 }} focusVisibleStyle={toolFocus()}>
              <Text style={{ ...ui.text, flex: 1, minWidth: 0, color: p.selected === id() ? t.mistBlueText : t.ink }}>{id()}</Text>
              <If when={p.selected === id()}><Icon name="check" size={15} color={t.mistBlueText} /></If>
            </Button>
          )}
        </Each>
      </If>
      <View style={{ ...rail, justifyContent: "space-between", flexWrap: "wrap", paddingLeft: 5 }}>
        <Text style={{ ...ui.caption, flex: 1, minWidth: 96, fontSize: 11.5 }}>
          {p.catalog.truncated ? "仅显示部分结果，可手动填写 ID。" :
            p.image ? "请选择支持生图的模型。" : "选择后可测试当前接口。"}
        </Text>
        <If when={pages() > 1}>
          <View style={rail}>
            <Tool compact icon="chevron-left" name="上一页模型" disabled={!page()} onPress={() => page.set(page() - 1)} />
            <Text style={ui.caption}>{page() + 1} / {pages()}</Text>
            <Tool compact icon="chevron-right" name="下一页模型" disabled={page() + 1 >= pages()} onPress={() => page.set(page() + 1)} />
          </View>
        </If>
      </View>
    </View>
  );
}
