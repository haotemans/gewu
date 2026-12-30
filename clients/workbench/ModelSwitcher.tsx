import { cleanup, computed, signal, Text, View } from "nsh";
import { Button, Input, Popover } from "nsh/base";
import { Icon } from "./Art";
import { chatOptions, providers, protocols, type ChatOption } from "./modelProfiles";
import { hint, rail, Tool, toolFocus } from "./ReaderControls";
import { api, type ModelSelection } from "./sdk";
import { tokens as t, ui } from "./theme";

const perPage = 5;

export function ModelSwitcher(p: {
  model: string; inBook: boolean; busy: boolean; maxWidth: number;
  select: (option: ModelSelection) => Promise<void>; configure: () => void;
}) {
  const open = signal(false), loading = signal(false), saving = signal(false), problem = signal("");
  const options = signal<ChatOption[]>([]), query = signal(""), page = signal(0);
  const matches = computed(() => {
    const term = query().trim().toLowerCase();
    return !term ? options() : options().filter((v) =>
      (v.model + " " + providers[v.provider] + " " + v.provider).toLowerCase().includes(term));
  });
  const pages = () => Math.ceil(matches().length / perPage);
  const multiple = computed(() => new Set(options().map((v) => v.provider)).size > 1);
  const rows = () => matches().slice(page() * perPage, (page() + 1) * perPage);
  let revision = 0;
  cleanup(() => { revision++; });
  function close() {
    revision++;
    open.set(false);
  }
  async function show() {
    if (p.busy || saving()) return;
    const current = ++revision;
    query.set(""); page.set(0); problem.set(""); options.set([]);
    loading.set(true); open.set(true);
    try {
      // The local host owns profiles. Opening this menu never polls a provider.
      const status = await api.aiConfig.choices();
      if (current === revision) options.set(chatOptions(status));
    } catch {
      if (current === revision) problem.set("无法读取已保存的模型，请重新打开列表。");
    } finally {
      if (current === revision) loading.set(false);
    }
  }
  async function choose(option: ChatOption) {
    if (p.busy || saving()) return;
    if (option.active) { close(); return; }
    const current = revision;
    saving.set(true); problem.set("");
    try {
      await p.select(option);
      if (current === revision) close();
    } catch (e) {
      if (current === revision) problem.set(e instanceof Error ? e.message : "切换失败，请重试。");
    } finally {
      saving.set(false);
    }
  }
  return (
    <Popover open={open()} onOpenChange={(e) => e.open ? void show() : close()}
      placement="top" align="start" margin={8} offset={8}
      popupStyle={{ width: 272, padding: 6, gap: 2, borderWidth: 1, borderColor: t.hairline,
        backgroundColor: t.paper, borderRadius: 12, boxShadow: t.raised }}
      trigger={<View testID="composer-model" accessibilityLabel="切换对话模型"
        tooltip={hint(p.model + (p.inBook ? " · 切换对话模型" : " · 进入笔记本后可用，跨本仅本地检索"))}
        style={{ ...rail, height: 32, gap: 5, minWidth: 0, maxWidth: p.maxWidth, paddingHorizontal: 7,
          borderRadius: 8, opacity: p.busy ? 0.55 : 1, backgroundColor: open() ? t.track : "transparent" }}
        hoverStyle={{ backgroundColor: t.hover }} focusVisibleStyle={toolFocus()}>
        <Icon name="sparkles" size={15} color={t.lavenderText} />
        <Text style={{ ...ui.caption, color: t.ink, fontSize: 13, fontWeight: 550, flexShrink: 1, numberOfLines: 1,
          textOverflow: "ellipsis-middle" }}>{p.model}</Text>
        <Icon name={open() ? "chevron-up" : "chevron-down"} size={13} color={t.secondary} />
      </View>}>
      <If when={options().length > perPage}>
        <View style={{ ...rail, backgroundColor: t.paperSubtle, borderRadius: 8, paddingHorizontal: 9, height: 34 }}>
          <Icon name="search" size={15} color={t.secondary} />
          <Input testID="quick-model-search" accessibilityLabel="搜索已保存的模型" placeholder="搜索模型或服务商"
            value={query()} onChange={(e) => { page.set(0); query.set(e.value); }}
            style={{ flex: 1, minWidth: 0, height: 32, fontSize: 13, color: t.ink }} focusStyle={toolFocus()} />
          <Text style={ui.caption}>{matches().length + " 个"}</Text>
        </View>
      </If>
      <If when={!!problem()}>
        <Text style={{ ...ui.caption, color: t.dangerText, padding: 7 }}>{problem()}</Text>
      </If>
      <If when={!problem() && !rows().length}>
        <Text style={{ ...ui.caption, padding: 9 }}>{loading() ? "读取中…" :
          query().trim() ? "没有匹配的模型" : "在模型设置里勾选并保存常用模型。"}</Text>
      </If>
      <Each of={rows()} key={(v) => v.provider + ":" + v.model}>
        {(item) => (
          <Button accessibilityLabel={"切换至 " + providers[item().provider] + " · " + item().model}
            selected={item().active} disabled={p.busy || saving()} onPress={() => void choose(item())}
            tooltip={hint(item().model + "\n" + providers[item().provider] + " · " + protocols[item().protocol ?? "chat"]
              + (item().base_url ? "\n" + item().base_url : ""))}
            style={{ ...rail, height: 36, gap: 7, paddingHorizontal: 9, borderRadius: 7,
              backgroundColor: item().active ? t.mistBlueSoft : "transparent" }}
            hoverStyle={{ backgroundColor: t.hover }} focusVisibleStyle={toolFocus()} activeStyle={{ opacity: 0.75 }}>
            <Text style={{ fontSize: 13.5, flex: 1, minWidth: 0, fontWeight: item().active ? 600 : 450,
              numberOfLines: 1, textOverflow: "ellipsis-middle",
              color: item().active ? t.mistBlueText : t.ink }}>{item().model}</Text>
            <If when={multiple()}>
              <Text style={{ ...ui.caption, numberOfLines: 1, fontSize: 11.5 }}>{providers[item().provider]}</Text>
            </If>
            <If when={item().active}><Icon name="check" size={16} color={t.mistBlueText} /></If>
          </Button>
        )}
      </Each>
      <View style={{ ...rail, justifyContent: "space-between", borderTopWidth: 1, borderColor: t.hairline, paddingTop: 5 }}>
        <Tool compact label="模型设置" icon="settings" disabled={p.busy || saving()}
          onPress={() => { close(); p.configure(); }} />
        <If when={pages() > 1}>
          <View style={rail}>
            <Tool compact icon="chevron-left" name="上一页对话模型" disabled={!page()} onPress={() => page.set(page() - 1)} />
            <Text style={ui.caption}>{page() + 1} / {pages()}</Text>
            <Tool compact icon="chevron-right" name="下一页对话模型" disabled={page() + 1 >= pages()} onPress={() => page.set(page() + 1)} />
          </View>
        </If>
      </View>
    </Popover>
  );
}
