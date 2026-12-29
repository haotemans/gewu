import { signal, Text, View } from "nsh";
import { Button, Input, Toolbar } from "nsh/base";
import { Icon } from "./Art";
import { hint, rail, Tool, toolFocus } from "./ReaderControls";
import { tabularNums, tokens as t, ui } from "./theme";

// The central composer and the one in the inspector share a draft. The
// visible action says whether Enter searches locally or prepares a preview.
export function WorkspaceComposer(p: {
  side?: boolean; model?: string | null; value: string; setValue: (v: string) => void;
  busy: boolean; count: number; send: (q: string) => void;
  guide?: () => void; agent?: () => void; sources?: () => void;
}) {
  const width = signal(p.side ? 285 : 680);
  const focused = signal(false);
  const enabled = () => !p.busy && !!p.count && !!p.value.trim();
  const label = () => p.model ? "预览提问" : "本地检索";
  const placeholder = () => !p.count ? "先勾选要使用的资料" : p.model ?
    p.side ? "结合本笔记本资料提问…" : "基于已选资料提问…" :
    p.side ? "搜索已选内容…" : "输入关键词，搜索已选内容…";
  function send(q: string) {
    if (!p.busy && p.count && q.trim()) p.send(q);
  }
  return (
    <View style={{ marginHorizontal: p.side ? 0 : 16, marginBottom: p.side ? 0 : 15,
      borderRadius: 12, backgroundColor: t.paper, borderWidth: 1, padding: 9, gap: 6,
      borderColor: focused() ? t.mistBlueText : t.hairline, boxShadow: focused() ? t.focusHalo : t.lift }}
      onLayout={(e) => width.set(e.bounds.size.width)}>
      <Input testID={p.side ? "side-question" : "workspace-question"} accessibilityLabel={p.side ? "侧栏问题" : "问题或关键词"}
        style={{ fontSize: p.side ? 13.5 : 15, minHeight: 33, color: t.ink, paddingHorizontal: 5 }}
        placeholder={placeholder()} value={p.value}
        onChange={(e) => p.setValue(e.value)} onSubmit={(e) => send(e.text)}
        onFocus={() => focused.set(true)} onBlur={() => focused.set(false)} />
      <View style={{ ...rail, flexWrap: "wrap", gap: 6 }}>
        <If when={!!p.sources} else={
          <Text style={{ ...ui.caption, ...tabularNums, paddingLeft: 4 }}>{"已选 " + p.count + " 项"}</Text>
        }>
          <Button accessibilityLabel="查看已选资料" onPress={() => p.sources?.()} tooltip={hint("在左栏调整选中的资料")}
            style={{ ...rail, minHeight: 30, borderRadius: 6, paddingHorizontal: 5 }}
            hoverStyle={{ backgroundColor: t.hover }} activeStyle={{ opacity: 0.72 }} focusVisibleStyle={toolFocus()}>
            <Icon name="layers" size={14} color={t.mistBlueText} />
            <Text style={{ ...ui.caption, color: t.mistBlueText, fontWeight: 600, ...tabularNums }}>
              {"已选 " + p.count + " 项"}
            </Text>
          </Button>
        </If>
        <If when={!!p.model && !p.side && width() > 545}>
          <Text style={{ ...ui.caption, numberOfLines: 1, maxWidth: Math.min(220,width()-425) }}>{p.model}</Text>
        </If>
        <View style={{ flex: 1, minWidth: 0 }} />
        <If when={!p.side && !!p.agent && !!p.guide}>
          <Toolbar style={rail} accessibilityLabel="用已选资料学习">
            <Tool icon="sparkles" label={width() > 365 ? "交互伴读" : undefined} name="交互伴读" onPress={() => p.guide?.()} />
            <Tool icon="network" label={width() > 320 ? "Agent" : undefined} name="用已选资料启动 Agent"
              kind="subtle" onPress={() => p.agent?.()} />
          </Toolbar>
        </If>
        <Tool name={label()} icon={p.model ? "arrow-up" : "search"} label={width() > 430 || p.side ? label() : undefined}
          compact kind="brand" disabled={!enabled()} onPress={() => send(p.value)} />
      </View>
    </View>
  );
}
