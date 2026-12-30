import { signal, Scroll, Text, View } from "nsh";
import { Button } from "nsh/base";
import { Icon } from "./Art";
import { rail, toolFocus } from "./ReaderControls";
import type { StudyPack } from "./sdk";
import type { EvidenceActions } from "./StudyVisuals";
import { tabularNums, tokens as t, ui } from "./theme";

const caption = () => ({ ...ui.caption, ...tabularNums, fontSize: 12.5, lineHeight: 19 });

export function elapsed(seconds: number) {
  if (seconds < 1) return "不足 1 秒";
  const minutes = Math.floor(seconds / 60);
  return (minutes ? minutes + " 分 " : "") + (seconds % 60) + " 秒";
}

// Count approved excerpt ordinals, not the number of nodes or bars using
// the same passage. A locally inspected alternate metric isn't a model cite.
export function sourcesByDocument(pack: StudyPack) {
  const cited = new Set([...pack.points, ...(pack.chart?.items ?? [])].map((item) => item.source));
  const groups = new Map<string, { id: string; title: string; inputs: number[]; refs: number[] }>();
  pack.sources.forEach((row, index) => {
    let group = groups.get(row.id);
    if (!group) {
      group = { id: row.id, title: row.title, inputs: [], refs: [] };
      groups.set(row.id, group);
    }
    group.inputs.push(index + 1);
    if (cited.has(index + 1)) group.refs.push(index + 1);
  });
  return Array.from(groups.values());
}

export function StudyInfo(p: EvidenceActions & { pack: StudyPack; groups: ReturnType<typeof sourcesByDocument> }) {
  const open = signal("");
  const source = (n: number) => p.pack.sources[n - 1];
  return (
    <View style={{ backgroundColor: t.paperSubtle, borderRadius: 10, gap: 8, padding: 12 }}>
      <If when={!p.pack.local && !!p.pack.model}>
        <View style={{ ...rail, flexWrap: "wrap", gap: 6 }}>
          <Text style={{ ...ui.section, flexGrow: 1, flexShrink: 1 }}>{p.pack.model}</Text>
          <If when={p.pack.elapsed_seconds != null}>
            <Text style={caption()}>{"用时 " + elapsed(p.pack.elapsed_seconds!)}</Text>
          </If>
        </View>
        <View selectable>
          <Text style={{ ...caption(), color: t.ink, fontSize: 14, lineHeight: 22 }}>{p.pack.prompt}</Text>
        </View>
      </If>
      <Text style={caption()}>{"共选入 " + p.pack.sources.length + " 段。展开资料可回看选段，包括未被引用的原文。"}</Text>
      <Each of={p.groups} key={(g) => g.id}>
        {(group) => (
          <View style={{ borderRadius: 9, backgroundColor: t.paper, overflow: "hidden" }}>
            <Button
              accessibilityLabel={"查看选段 " + group().title}
              style={{ ...rail, padding: 9, gap: 7, flexWrap: "wrap" }}
              hoverStyle={{ backgroundColor: t.hover }}
              focusVisibleStyle={toolFocus()}
              onPress={() => open.set(open() === group().id ? "" : group().id)}
            >
              <Icon name={open() === group().id ? "chevron-up" : "chevron-down"} size={14} color={t.secondary} />
              <Text style={{ ...ui.section, flex: 1, fontSize: 13, numberOfLines: 2 }}>{group().title}</Text>
              <Text style={{ ...caption(), color: group().refs.length ? t.mistBlueText : t.secondary }}>
                {group().inputs.length +
                  " 段 · " +
                  (group().refs.length ? "引用 " + group().refs.length + " 段" : "未引用")}
              </Text>
            </Button>
            <If when={open() === group().id}>
              <Scroll style={{ maxHeight: 230 }}>
                <Each of={group().inputs}>
                  {(n) => (
                    <Button
                      accessibilityLabel={"回看选段 " + n() + " " + p.name(n())}
                      testID={"pack-source-" + n()}
                      style={{ padding: 10, gap: 5, borderTopWidth: 1, borderColor: t.divider }}
                      hoverStyle={{ backgroundColor: t.hover }}
                      focusVisibleStyle={toolFocus()}
                      onPress={() => p.locate({ source: n(), label: group().title, quote: source(n()).quote })}
                    >
                      <View style={{ ...rail, gap: 6 }}>
                        <Text style={{ ...caption(), color: t.mistBlueText, flex: 1, numberOfLines: 2 }}>
                          {n() + "  " + p.name(n())}
                        </Text>
                        <If when={group().refs.includes(n())}>
                          <Text style={{ ...caption(), color: t.emeraldText }}>已引用</Text>
                        </If>
                        <Icon name="arrow-up-right" size={14} color={t.mistBlueText} />
                      </View>
                      <Text style={{ ...caption(), color: t.ink, numberOfLines: 2 }}>{source(n()).quote}</Text>
                    </Button>
                  )}
                </Each>
              </Scroll>
            </If>
          </View>
        )}
      </Each>
    </View>
  );
}
