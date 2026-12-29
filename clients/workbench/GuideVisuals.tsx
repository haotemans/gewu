import { token, Storage, Text, View, signal } from "nsh";
import { Button, Checkbox, Progress, Tab, Tabs } from "nsh/base";
import { toolFocus } from "./ReaderControls";
import { Comparison } from "./Comparison";
import { Icon } from "./Art";
import { ReadingText } from "./IndexedReader";
import { quantities } from "./passages";
import type { ReadingGuide } from "./sdk";
import { segmentedActiveStyle, segmentedTrackStyle, tabularNums, tokens as t } from "./theme";

const row = { flexDirection: "row", alignItems: "center", gap: 8 } as const;
const caption = () => ({ fontSize: 12.5, color: t.secondary });
const rule = () => ({ backgroundColor: token("connector"), height: 1.5 } as const);

// The renderer only reads typed text, numbers and local state. A point
// selects an existing source quote, never a model-supplied URL or action.
export function GuideVisuals(p: {
  guide: Pick<ReadingGuide,"id" | "book" | "local" | "layout" | "initial_checks" | "points" | "title">;
  onSource: (quote: string, index: number) => void; onChecks?: (checked: number[]) => void;
  sourceName?: (index: number) => string; onChoose?: (index: number) => void;
  canLocate?: (index: number) => boolean;
}) {
  const { points, id, book, layout } = p.guide;
  const data = quantities(points);
  const diagram = layout === "steps" ? "步骤图" : "要点图";
  const checklist = layout === "checklist" ? "行动清单" : "复习清单";
  const tabs = data.length ? [diagram, checklist, "数值对比"] : [diagram, checklist];
  const index = signal(0);
  const tab = signal(layout === "checklist" ? checklist : data.length && layout !== "steps" ? "数值对比" : diagram);
  const point = () => points[index()];
  const compact = signal(false);
  const key = "gewu.guide." + book + "." + id;
  const done = signal(0), temporary = signal(false);
  const checked = (i: number) => !!(done() & (1 << i));
  const count = () => points.filter((_, i) => checked(i)).length;
  function update(mask: number) {
    done.set(mask);
    p.onChecks?.(points.map((_, i) => i).filter(checked));
  }
  update((p.guide.initial_checks ?? []).reduce((mask, i) => mask | (1 << i), 0));
  let changed = false;
  void Storage.getItem(key).then((value) => {
    const n = Number(value);
    if (!changed && value != null && Number.isInteger(n) && n >= 0 && n < 1 << points.length) update(n);
  }, () => temporary.set(true));
  function choose(i: number) {
    index.set(i);
    p.onChoose?.(i);
  }
  function toggle(i: number) {
    changed = true;
    choose(i);
    update(done() ^ (1 << i));
    void Storage.setItem(key, String(done())).catch(() => temporary.set(true));
  }
  return (
    <View style={{ gap: 12 }} onLayout={(e) => compact.set(e.bounds.size.width < 450)}>
      <Tabs accessibilityLabel="切换图解视图" style={segmentedTrackStyle()}>
        <Each of={tabs} key={(name) => name}>
          {(name) => (
            <Tab selected={tab()===name()} onPress={() => tab.set(name())} accessibilityLabel={name()}
              focusVisibleStyle={toolFocus()} hoverStyle={{backgroundColor:t.glassStrong}}
              style={{
                ...row, flex: 1, gap: 5, justifyContent: "center", borderRadius: 999, paddingVertical: 8,
                ...(tab() === name() ? segmentedActiveStyle() : {}),
              }}>
              <Icon name={name() === diagram ? "network" : name() === checklist ? "list-checks" : "chart-no-axes-column"}
                size={14} color={tab() === name() ? t.mistBlueText : t.secondary} />
              <Text style={{ ...caption(), fontWeight: tab() === name() ? 650 : 500,
                color: tab() === name() ? t.ink : t.secondary }}>{name()}</Text>
            </Tab>
          )}
        </Each>
      </Tabs>
      <If when={tab() === diagram && (layout === "steps" || (compact() && points.length > 3))}>
        <View style={{ gap: 0 }}>
          <Each of={points} key={(a) => a.label}>
            {(item, i) => (
              <>
                <If when={i() > 0}><View style={{ ...rule(), width: 2, marginLeft: 22, height: 8 }} /></If>
                <Button focusVisibleStyle={toolFocus()} hoverStyle={{borderColor:t.mistBlue}} testID={"guide-node-" + i()} onPress={() => choose(i())}
                  accessibilityLabel={"要点 " + item().label}
                  style={{ ...row, minHeight: 40, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 10,
                    backgroundColor: index() === i() ? t.mistBlueSoft : t.paperSubtle, borderWidth: 1,
                    borderColor: index() === i() ? t.mistBlue : t.borderSubtle }}>
                  <View style={{ width: 24, height: 24, borderRadius: 12, alignItems: "center", justifyContent: "center",
                    backgroundColor: index() === i() ? t.mistBlue : t.borderSubtle }}>
                    <Text style={{ ...caption(), fontWeight: 650, color: index() === i() ? t.paper : t.secondary }}>{i()+1}</Text>
                  </View>
                  <Text style={{ fontSize: 14, color: t.ink, flex: 1, fontWeight: 600 }}>
                    {p.guide.local ? item().label.replace(/^\d+ · /, "") : item().label}
                  </Text>
                  <Icon name="chevron-right" size={14} color={t.tertiary} />
                </Button>
              </>
            )}
          </Each>
        </View>
      </If>
      <If when={tab() === "要点图" && !(compact() && points.length > 3)}>
        <View style={{ paddingTop: 3 }}>
          <View style={{
            alignSelf: "center", maxWidth: "88%", paddingHorizontal: 15, paddingVertical: 8,
            borderRadius: 10, backgroundColor: t.lavenderSoft, backgroundImage: t.brandGradientSoft,
            borderWidth: 1, borderColor: t.lavenderBorder,
          }}>
            <Text style={{ fontSize: 14, fontWeight: 650, color: t.lavenderText, numberOfLines: 2, textAlign: "center" }}>
              {p.guide.title}
            </Text>
          </View>
          <View style={{ ...rule(), alignSelf: "center", width: 1.5, height: 12 }} />
          <View style={{ flexDirection: "row", alignItems: "flex-start" }}>
            <Each of={points} key={(a) => a.label}>
              {(item, i) => (
                <View style={{ flex: 1, minWidth: 0, alignItems: "center" }}>
                  <View style={{ flexDirection: "row", width: "100%" }}>
                    <View style={{ ...rule(), flex: 1, opacity: i() === 0 ? 0 : 1 }} />
                    <View style={{ ...rule(), flex: 1, opacity: i() === points.length - 1 ? 0 : 1 }} />
                  </View>
                  <View style={{ ...rule(), width: 1.5, height: 11 }} />
                  <Button focusVisibleStyle={toolFocus()} accessibilityLabel={"要点 " + item().label}
                    onPress={() => choose(i())} testID={"guide-node-" + i()}
                    style={{
                      width: "94%", minHeight: 48, padding: 6, borderWidth: 1, justifyContent: "center",
                      backgroundColor: index() === i() ? t.mistBlueSoft : t.paperSubtle,
                      borderColor: index() === i() ? t.mistBlue : t.borderStrong, borderRadius: 10,
                    }} hoverStyle={{ borderColor: t.mistBlue }}>
                    <Text style={{
                      fontSize: 13.5, lineHeight: 18, fontWeight: 600, textAlign: "center", numberOfLines: 3,
                      color: index() === i() ? t.mistBlueText : t.ink,
                    }}>{item().label}</Text>
                  </Button>
                </View>
              )}
            </Each>
          </View>
        </View>
      </If>
      <If when={tab() === "数值对比"}>
        <Comparison data={data} index={index()} inspect={(i) => index.set(i)} select={choose}
          testID="guide-plot" label="原文数值对比，左右移动查看对应引文" />
      </If>
      <If when={tab() === checklist}>
        <View style={{ gap: 5 }}>
          <View style={row}>
            <Text style={{ ...caption(), flex: 1 }}>{temporary() ? "本次打开期间保留勾选" : "勾选进度保存在本机"}</Text>
            <Text style={{ ...caption(), ...tabularNums, fontWeight: 600, color: t.emeraldText }}>
              {(layout === "checklist" ? "已完成 " : "已复习 ") + count() + " / " + points.length}
            </Text>
          </View>
          <Progress accessibilityLabel="清单完成情况" value={count()/points.length*100}
            trackStyle={{height:4,backgroundColor:t.borderSubtle,borderRadius:2,overflow:"hidden"}}
            indicatorStyle={{height:4,borderRadius:2,backgroundColor:t.emerald}} />
          <Each of={points} key={(a) => a.label}>
            {(item, i) => (
              <View style={{ ...row, gap: 0, backgroundColor: i() === index() ? t.paperSubtle : t.paper, borderRadius: 9 }}>
                <Checkbox checked={checked(i())} accessibilityLabel={(layout === "checklist" ? "完成 " : "复习 ") + item().label}
                  onChange={() => toggle(i())} style={{ padding: 10 }} testID={"guide-check-" + i()}>
                  <View style={{
                    width: 19, height: 19, borderRadius: 6, borderWidth: 1, alignItems: "center", justifyContent: "center",
                    borderColor: checked(i()) ? t.emeraldText : t.tertiary,
                    backgroundColor: checked(i()) ? t.emeraldText : t.paper,
                  }}>
                    <If when={checked(i())}><Icon size={13} color={t.paper} name="check" /></If>
                  </View>
                </Checkbox>
                <Button focusVisibleStyle={toolFocus()} onPress={() => choose(i())} style={{ ...row, flex: 1, padding: 9 }}>
                  <Text style={{ fontSize: 14, flex: 1, color: checked(i()) ? t.emeraldText : t.ink }}>{item().label}</Text>
                  <Icon name="chevron-right" color={t.tertiary} size={14} />
                </Button>
              </View>
            )}
          </Each>
        </View>
      </If>
      <View style={{ gap: 8, padding: 13, backgroundColor: t.paperSubtle, borderRadius: 12 }}>
        <View style={row}>
          <Text style={{ fontSize: 14, lineHeight: 21, fontWeight: 650, flex: 1, color: t.mistBlueText }}>
            {point().label}
          </Text>
          <Button focusVisibleStyle={toolFocus()} accessibilityLabel="定位原文" disabled={p.canLocate?.(index()) === false} disabledStyle={{opacity:0.4}} onPress={() => p.onSource(point().quote,index())}
            style={{ ...row, gap: 4, padding: 5, borderRadius: 6 }} hoverStyle={{ backgroundColor: t.mistBlueSoft }}>
            <Icon name="quote" size={13} color={t.mistBlueText} />
            <Text style={{ ...caption(), color: t.mistBlueText }}>定位原文</Text>
          </Button>
        </View>
        <If when={!!p.sourceName}>
          <Text style={{ ...caption(), numberOfLines: 1 }}>{p.sourceName?.(index())}</Text>
        </If>
        <If when={!p.guide.local}>
          <ReadingText compact text={point().detail} />
        </If>
        <View style={{ borderLeftWidth: 3, borderColor: t.mistBlueBorder, paddingLeft: 10 }}>
          <View selectable><Text style={{ color: t.secondary, fontSize: 14, lineHeight: 22 }}>{point().quote}</Text></View>
        </View>
      </View>
    </View>
  );
}
