import { signal, Text, View } from "nsh";
import { Button, Input, Popover } from "nsh/base";
import { Icon } from "./Art";
import { documentName, filenameStyle } from "./LibraryControls";
import { ModelSwitcher } from "./ModelSwitcher";
import { hint, rail, Tool, toolFocus } from "./ReaderControls";
import type { Doc, ModelSelection } from "./sdk";
import type { WorkspaceMode } from "./WorkspaceModes";
import { tokens as t, ui } from "./theme";

// Both layouts edit the same draft. Only the active pane mounts an editor.
export function WorkspaceComposer(p: {
  mode: WorkspaceMode;
  side?: boolean; model?: string | null; modelInMenu?: boolean; value: string; setValue: (v: string) => void;
  busy: boolean; selected: Doc[]; send: (q: string) => void;
  guide?: () => void; agent?: () => void; sources: () => void; remove: (id: string) => void;
  add: () => void; inBook: boolean; configure?: () => void; diagram?: () => void;
  switchModel: (option: ModelSelection) => Promise<void>;
}) {
  const width = signal(p.side ? 300 : 620), height = signal(24);
  const focused = signal(false), menu = signal(false), composing = signal(false);
  const enabled = () => !p.busy && !composing() && !!p.selected.length && !!p.value.trim();
  const label = () => p.model && p.inBook ? "预览提问" : "本地检索";
  const showTools = () => !p.side && width() > 520 && !!p.guide && !!p.agent;
  const placeholder = () => !p.selected.length ? (p.inBook ? "添加资料，或勾选左栏内容…" : "选择笔记本，搜索资料…")
    : p.mode === "research" ? p.model && p.inBook ? "对照已选文献提问…" : "检索已选文献…"
    : p.mode === "work" ? p.model && p.inBook ? "总结文档、整理要点…" : "查找文件和笔记…"
    : p.model && p.inBook ? "想了解什么？" : "搜索已选内容…";
  const maxChips = () => width() > 490 ? 3 : width() > 310 ? 2 : 1;
  const chipWidth = () => Math.floor((width() - 24 - (p.selected.length > maxChips() ? 50 : 0)) / maxChips()) - 5;
  function send(q: string) {
    if (!p.busy && !composing() && p.selected.length && q.trim()) p.send(q.trim());
  }
  function run(action?: () => void) {
    menu.set(false);
    action?.();
  }
  return (
    <View testID={p.side ? "side-composer" : "workspace-composer"}
      style={{ flexShrink: 0, marginHorizontal: p.side ? 10 : 16, marginBottom: p.side ? 11 : 15,
        borderRadius: 20, borderCurve: "continuous", backgroundColor: t.paper, borderWidth: 1,
        paddingHorizontal: 9, paddingTop: 11, paddingBottom: 8, gap: 9,
        borderColor: focused() ? t.mistBlueBorder : t.hairline, boxShadow: t.pageShadow }}
      onLayout={(e) => width.set(e.bounds.size.width)}>
      <If when={p.selected.length > 0}>
        <View style={{ ...rail, gap: 5, paddingHorizontal: 2 }}>
          <Each of={p.selected.slice(0, maxChips())} key={(d) => d.id}>
            {(doc) => (
              <View style={{ ...rail, maxWidth: chipWidth(), minWidth: 0, flexShrink: 1, padding: 4,
                gap: 2, borderRadius: 10, backgroundColor: t.paperSubtle }}>
                <View accessibilityLabel={"查看资料 · " + doc().title}
                  style={{ ...rail, minWidth: 0, flexShrink: 1, gap: 6, borderRadius: 6 }}
                  tooltip={hint(documentName(doc()))}>
                  <Text style={{ ...ui.caption, ...filenameStyle, paddingLeft: 5, color: t.ink, flexShrink: 1 }}>{documentName(doc())}</Text>
                </View>
                <Button onPress={() => p.remove(doc().id)} accessibilityLabel={"取消选用 " + doc().title}
                  tooltip={hint("从本次提问移除")} disabled={p.busy}
                  style={{ width: 21, height: 23, alignItems: "center", justifyContent: "center", borderRadius: 6 }}
                  hoverStyle={{ backgroundColor: t.hover }} focusVisibleStyle={toolFocus()}>
                  <Icon name="x" size={13} color={t.secondary} />
                </Button>
              </View>
            )}
          </Each>
          <If when={p.selected.length > maxChips()}>
            <Tool compact label={"+" + (p.selected.length - maxChips())} name="查看已选资料"
              tip={"已选 " + p.selected.length + " 项"} onPress={p.sources} />
          </If>
        </View>
      </If>
      <Input testID={p.side ? "side-question" : "workspace-question"} accessibilityLabel={p.side ? "侧栏问题" : "问题或关键词"}
        multiline submitBehavior="submit" readonly={p.busy}
        style={{ fontSize: p.side ? 14 : 15, lineHeight: 22, height: Math.min(132,Math.max(30,height()+4)),
          color: t.ink, paddingHorizontal: 5, paddingVertical: 2 }}
        placeholder={placeholder()} value={p.value} onContentSizeChange={(e) => height.set(Math.ceil(e.size.height))}
        onCompositionChange={(e) => composing.set(e.composing)}
        onChange={(e) => p.setValue(e.value)} onSubmit={(e) => send(e.text)}
        onFocus={() => focused.set(true)} onBlur={() => focused.set(false)} />
      <View style={{ ...rail, gap: 3 }}>
        <Popover open={menu()} onOpenChange={(e) => menu.set(e.open)} placement="top" align="start" margin={8} offset={8}
          popupStyle={{ width: 194, padding: 6, gap: 3, backgroundColor: t.paper, borderWidth: 1,
            borderColor: t.hairline, borderRadius: 13, boxShadow: t.raised }}
          trigger={<View accessibilityLabel="添加资料与工具" tooltip={hint("添加资料与工具")}
            style={{ width: 32, height: 32, alignItems: "center", justifyContent: "center", borderRadius: 16 }}
            hoverStyle={{ backgroundColor: t.hover }} focusVisibleStyle={toolFocus()}>
            <Icon name="plus" size={21} color={t.ink} />
          </View>}>
          <Tool icon={p.inBook ? "folder-open" : "plus"} label={p.inBook ? "导入资料" : "新建笔记本"}
            disabled={p.busy} onPress={() => run(p.add)} />
          <Tool icon="layers" label={p.inBook ? "选择资料" : "选择笔记本"} onPress={() => run(p.sources)} />
          <If when={!!p.diagram}>
            <Tool icon="image" label="生成讲解图" disabled={p.busy} onPress={() => run(p.diagram)} />
          </If>
          <If when={!!p.guide}><Tool icon="sparkles" label="交互伴读" onPress={() => run(p.guide)} /></If>
          <If when={!!p.agent}><Tool icon="network" label={p.mode === "research" ? "研读" : "Agent"} onPress={() => run(p.agent)} /></If>
        </Popover>
        <If when={!!p.model && !!p.configure} else={
          <Button accessibilityLabel={p.configure ? "配置对话模型" : label()} disabled={!p.configure || p.busy}
            tooltip={hint(p.model ? p.model + " · 发送前核对选文" : p.inBook ? "本地检索 · 点击配置模型" : "在笔记本内可使用模型问答")}
            onPress={() => p.configure?.()} focusVisibleStyle={toolFocus()} hoverStyle={{ backgroundColor: t.hover }}
            style={{ ...rail, minWidth: 0, flexShrink: 1, paddingHorizontal: 6, height: 32, borderRadius: 8 }}>
            <Icon name={p.model ? "sparkles" : "search"} size={15} color={p.model ? t.lavenderText : t.secondary} />
            <Text style={{ ...ui.caption, color: t.ink, fontWeight: 550, fontSize: 13, flexShrink: 1, numberOfLines: 1 }}>
              {p.model || "本地检索"}
            </Text>
            <If when={!!p.configure}><Icon name="settings" size={13} color={t.secondary} /></If>
          </Button>
        }>
          <ModelSwitcher model={p.modelInMenu === false ? "对话模型" : p.model!} busy={p.busy} inBook={p.inBook} select={p.switchModel}
            configure={p.configure!} maxWidth={Math.max(75, width() - (showTools() ? 308 : 105))} />
        </If>
        <View style={{ flex: 1, minWidth: 0 }} />
        <If when={showTools()}>
          <Tool icon="sparkles" label="交互伴读" onPress={() => p.guide?.()} />
          <Tool icon="network" label="Agent" name="用已选资料启动 Agent" onPress={() => p.agent?.()} />
        </If>
        <Button testID="composer-send" accessibilityLabel={label()} disabled={!enabled()}
          tooltip={hint(label() + " · Enter 提交，Shift+Enter 换行")} onPress={() => send(p.value)}
          style={{ width: 33, height: 33, borderRadius: 17, alignItems: "center", justifyContent: "center",
            backgroundColor: enabled() ? t.mistBlueText : t.track }}
          focusVisibleStyle={toolFocus()} hoverStyle={{ opacity: 0.86 }} activeStyle={{ opacity: 0.7 }}>
          <Icon name="arrow-up" size={20} color={enabled() ? t.paper : t.tertiary} />
        </Button>
      </View>
    </View>
  );
}
