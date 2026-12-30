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
    <View testID="studio-shelf" style={{ gap: 5, paddingBottom: 12, borderBottomWidth: 1, borderColor: t.hairline }}>
      <View style={{ ...rail, gap: 7 }}>
        <Text role="header" style={{ ...ui.section, flex: 1 }}>交互学习包</Text>
        <Tool
          label={p.available ? "根据资料生成" : "导入资料"}
          icon={p.available ? "sparkles" : "plus"}
          tip={p.available ? "核对选文后，生成带出处的图解、清单和自测" : "导入文件，开始制作学习包"}
          kind="subtle"
          compact
          testID="studio-generate"
          disabled={p.busy}
          onPress={p.available ? p.start : p.upload}
        />
      </View>
      <Text style={ui.caption}>
        {p.count ? "已选 " + p.count + " 份资料 · 图解、清单与自测" : "选取原文，生成图解、清单与自测。"}
      </Text>
      <Each of={p.items.slice(0, limit())} key={(d) => d.id}>
        {(d) => (
          <Button
            accessibilityLabel={"打开" + d().title}
            onPress={() => p.open(d())}
            disabled={p.busy}
            style={{ ...rail, gap: 9, minHeight: 36, paddingHorizontal: 8, borderRadius: 7 }}
            hoverStyle={{ backgroundColor: t.hover }}
            focusVisibleStyle={toolFocus()}
          >
            <Icon name="network" size={16} color={t.lavenderText} />
            <Text style={{ ...ui.text, flex: 1, numberOfLines: 2 }}>{d().title.replace(/^学习包 · /, "")}</Text>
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
