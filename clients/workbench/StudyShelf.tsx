import { signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { Icon } from "./Art";
import { rail, Tool, toolFocus } from "./ReaderControls";
import type { Doc } from "./sdk";
import { tokens as t, ui } from "./theme";

export function StudyShelf(p: {
  items: Doc[];
  count: number;
  available: boolean;
  busy: boolean;
  all: boolean;
  open: (doc: Doc) => void;
  start: () => void;
  upload: () => void;
}) {
  const expanded = signal(false);
  const limit = () => (p.all || expanded() ? p.items.length : 2);
  return (
    <View style={{ gap: 9 }}>
      <View
        style={{
          gap: 10,
          padding: 13,
          borderRadius: 12,
          borderColor: t.mistBlueBorder,
          borderWidth: 1,
          backgroundColor: t.mistBlueSoft,
        }}
      >
        <View style={{ ...rail, gap: 7 }}>
          <Icon name="sparkles" color={t.mistBlueText} size={17} />
          <Text style={{ ...ui.section, flex: 1, color: t.mistBlueText }}>我的交互学习包</Text>
          <If when={p.count > 0}>
            <Text style={{ ...ui.caption, color: t.mistBlueText }}>{"已选 " + p.count + " 份"}</Text>
          </If>
        </View>
        <Text style={ui.text}>
          {p.available
            ? "让 Agent 生成图解、图表、清单和自测，带着出处存进笔记。"
            : "添加 Word、PPT、Excel 或 PDF，按原文生成图解、清单和题目。"}
        </Text>
        <Tool
          label={p.available ? "根据资料生成" : "导入资料"}
          icon={p.available ? "arrow-right" : "plus"}
          kind="brand"
          testID="studio-generate"
          disabled={p.busy}
          onPress={p.available ? p.start : p.upload}
        />
      </View>
      <Each of={p.items.slice(0, limit())} key={(d) => d.id}>
        {(d) => (
          <Button
            accessibilityLabel={"打开" + d().title}
            onPress={() => p.open(d())}
            disabled={p.busy}
            style={{ ...rail, gap: 10, padding: 10, borderRadius: 10, borderColor: t.hairline, borderWidth: 1 }}
            hoverStyle={{ backgroundColor: t.hover }}
            focusVisibleStyle={toolFocus()}
          >
            <View
              style={{
                width: 30,
                height: 30,
                borderRadius: 8,
                backgroundColor: t.lavenderSoft,
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <Icon name="network" size={16} color={t.lavenderText} />
            </View>
            <Text style={{ ...ui.section, flex: 1, numberOfLines: 2 }}>{d().title.replace(/^学习包 · /, "")}</Text>
            <Icon name="chevron-right" size={15} />
          </Button>
        )}
      </Each>
      <If when={!p.all && p.items.length > 2}>
        <Tool
          label={expanded() ? "收起学习包" : "全部学习包 · " + p.items.length}
          onPress={() => expanded.set(!expanded())}
        />
      </If>
    </View>
  );
}
