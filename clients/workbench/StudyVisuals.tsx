import { computed, signal, Text, token, View } from "nsh";
import { Button, Tab, Tabs } from "nsh/base";
import { Icon } from "./Art";
import { maximumLabel, pointMetrics } from "./StudyInfo";
import { StudyText } from "./StudyText";
import { Comparison } from "./Comparison";
import { Tool, rail, toolFocus } from "./ReaderControls";
import type { StudyChart, StudyItem, StudyPack } from "./sdk";
import { tabularNums, tokens as t } from "./theme";

export type EvidenceActions = {
  name: (number: number) => string;
  locate: (item: StudyItem) => void;
};
const caption = () => ({ fontSize: 12.5, lineHeight: 19, color: t.secondary });
const title = () => ({ color: t.ink, fontSize: 16, fontWeight: 650, lineHeight: 24 }) as const;
const link = () => ({ backgroundColor: token("connector") });

export function Evidence(p: EvidenceActions & { item: StudyItem }) {
  return (
    <View style={{ borderLeftWidth: 3, borderColor: t.mistBlueBorder, paddingLeft: 10, gap: 5 }}>
      <View selectable>
        <Text style={{ fontSize: 14, lineHeight: 22, color: t.secondary }}>{p.item.quote}</Text>
      </View>
      <Button
        accessibilityLabel={"定位来源 " + p.item.source}
        onPress={() => p.locate(p.item)}
        style={{
          ...rail,
          gap: 7,
          minHeight: 32,
          paddingHorizontal: 8,
          paddingVertical: 4,
          backgroundColor: t.mistBlueSoft,
          borderRadius: 8,
        }}
        hoverStyle={{ backgroundColor: t.mistBlueHover }}
        focusVisibleStyle={toolFocus()}
      >
        <Icon name="quote" size={14} color={t.mistBlueText} />
        <Text style={{ ...caption(), flex: 1, numberOfLines: 2, color: t.mistBlueText, fontWeight: 600 }}>
          {p.item.source + "  " + p.name(p.item.source)}
        </Text>
        <Icon name="arrow-up-right" size={15} color={t.mistBlueText} />
      </Button>
    </View>
  );
}

// Parent indices are one-based and always earlier in the approved array.
// Only the selected branch is expanded. Ancestors stay visible above it.
export function branches(points: StudyPack["points"], selected: number) {
  const path = [selected];
  while (path[0] > 0 && path.length <= points.length) {
    const parent = (points[path[0]]?.parent ?? 0) - 1;
    if (parent < 0 || parent >= path[0]) break;
    path.unshift(parent);
  }
  return [-1, ...path]
    .map((parent, level) => ({
      parent,
      active: path[level] ?? -1,
      children: points.map((item, i) => ({ ...item, i })).filter((item) => (item.parent || 0) === parent + 1),
    }))
    .filter((row) => row.children.length);
}

type Branch = ReturnType<typeof branches>[number];

// Pair siblings around a central line. A final, unpaired node sits directly
// below it. In a narrow reader a left-aligned tree keeps long labels legible.
export function branchRows(level: Branch, narrow: boolean) {
  const stride = narrow ? 1 : 2;
  return level.children
    .filter((_, i) => i % stride === 0)
    .map((left, i) => ({
      left,
      right: narrow ? undefined : level.children[i * stride + 1],
      last: (i + 1) * stride >= level.children.length,
    }));
}

function Topic(p: { label: string; index: number; active: boolean; count: number; choose: (index: number) => void }) {
  return (
    <Button
      testID={"study-node-" + p.index}
      accessibilityLabel={"展开要点 " + p.label}
      selected={p.active}
      onPress={() => p.choose(p.index)}
      focusVisibleStyle={toolFocus()}
      activeStyle={{ opacity: 0.75 }}
      hoverStyle={{ borderColor: t.mistBlue }}
      selectedStyle={{ backgroundColor: t.mistBlueSoft, borderColor: t.mistBlue }}
      style={{
        ...rail,
        flex: 1,
        gap: 8,
        minHeight: 46,
        padding: 10,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: t.borderStrong,
        backgroundColor: t.paper,
      }}
    >
      <Text style={{ ...caption(), ...tabularNums, fontWeight: 650, color: p.active ? t.mistBlueText : t.secondary }}>
        {String(p.index + 1).padStart(2, "0")}
      </Text>
      <Text
        style={{
          flex: 1,
          color: p.active ? t.mistBlueText : t.ink,
          fontWeight: 600,
          fontSize: 14,
          lineHeight: 21,
          numberOfLines: 3,
        }}
      >
        {p.label}
      </Text>
      <If
        when={p.count > 0}
        else={
          <If when={p.active}>
            <Icon name="check" size={14} color={t.mistBlueText} />
          </If>
        }
      >
        <Icon name="network" size={14} color={t.lavenderText} />
        <Text style={{ ...caption(), ...tabularNums, color: t.lavenderText }}>{p.count}</Text>
      </If>
    </Button>
  );
}

function BranchRows(p: { level: Branch; points: StudyPack["points"]; narrow: boolean; choose: (index: number) => void }) {
  const count = (n: number) => p.points.filter((pt) => pt.parent === n + 1).length;
  return (
    <View style={{ width: "100%", alignItems: p.narrow ? "flex-start" : "center" }}>
      <If when={p.level.parent >= 0}>
        <View style={{ ...rail, paddingVertical: 6, maxWidth: "94%" }}>
          <Icon name="network" size={14} color={t.lavenderText} />
          <Text style={{ ...caption(), color: t.lavenderText, fontWeight: 600, flexShrink: 1, numberOfLines: 2 }}>
            {p.points[p.level.parent].label + " 的分支"}
          </Text>
        </View>
      </If>
      <View style={{ ...link(), width: 1.5, height: 8, marginLeft: p.narrow ? 11 : 0 }} />
      <Each of={branchRows(p.level, p.narrow)} key={(row) => row.left.i}>
        {(row) => (
          <View style={{ ...rail, gap: 0, width: p.narrow || row().right ? "100%" : "75%" }}>
            <If when={p.narrow}>
              <View style={{ alignSelf: "stretch", width: 17, marginLeft: 11 }}>
                <View style={{ ...link(), width: 1.5, flex: 1 }} />
                <View style={{ ...link(), height: 1.5 }} />
                <View style={{ ...link(), width: 1.5, flex: 1, opacity: row().last ? 0 : 1 }} />
              </View>
            </If>
            <View style={{ ...rail, flex: 1, paddingTop: p.narrow || row().right ? 4 : 0, paddingBottom: 4 }}>
              <Topic
                index={row().left.i}
                label={row().left.label}
                active={p.level.active === row().left.i}
                count={count(row().left.i)}
                choose={p.choose}
              />
            </View>
            <If when={!!row().right}>
              <View style={{ alignSelf: "stretch", width: 24, alignItems: "center" }}>
                <View style={{ ...link(), flex: 1, width: 1.5 }} />
                <View style={{ ...link(), height: 1.5, width: "100%" }} />
                <View style={{ ...link(), flex: 1, width: 1.5, opacity: row().last ? 0 : 1 }} />
              </View>
              <View style={{ ...rail, flex: 1, paddingVertical: 4 }}>
                <Topic
                  index={row().right!.i}
                  label={row().right!.label}
                  active={p.level.active === row().right!.i}
                  count={count(row().right!.i)}
                  choose={p.choose}
                />
              </View>
            </If>
          </View>
        )}
      </Each>
    </View>
  );
}

export function StudyMap(p: EvidenceActions & { pack: StudyPack; index: number; choose: (index: number) => void }) {
  const points = p.pack.points;
  const selected = () => points[p.index];
  const levels = computed(() => branches(points, p.index));
  const compact = signal(false);
  const number = (n: number) => String(n + 1).padStart(2, "0");
  return (
    <View style={{ gap: 14 }} onLayout={(e) => compact.set(e.bounds.size.width < 405)}>
      <If
        when={p.pack.layout === "steps"}
        else={
          <View style={{ alignItems: compact() ? "flex-start" : "center" }}>
            <View
              style={{
                paddingHorizontal: 15,
                paddingVertical: 9,
                borderRadius: 10,
                maxWidth: "95%",
                backgroundColor: t.lavenderSoft,
                borderWidth: 1,
                borderColor: t.lavenderBorder,
              }}
            >
              <Text style={{ ...title(), fontSize: 14.5, textAlign: "center", color: t.lavenderText }}>{p.pack.title}</Text>
            </View>
            <Each of={levels()} key={(row) => row.parent}>
              {(level) => <BranchRows level={level()} points={points} narrow={compact()} choose={p.choose} />}
            </Each>
          </View>
        }
      >
        <View>
          <Each of={points} key={(item) => item.label}>
            {(point, i) => (
              <>
                <If when={i() > 0}>
                  <View style={{ ...link(), height: 8, width: 1.5, marginLeft: 23 }} />
                </If>
                <Button
                  style={{ ...rail, gap: 11, padding: 8, borderWidth: 1, borderRadius: 10, borderColor: t.borderSubtle }}
                  focusVisibleStyle={toolFocus()}
                  hoverStyle={{ borderColor: t.mistBlue }}
                  testID={"study-node-" + i()}
                  selected={i() === p.index}
                  selectedStyle={{ backgroundColor: t.mistBlueSoft, borderColor: t.mistBlue }}
                  onPress={() => p.choose(i())}
                  accessibilityLabel={"查看步骤 " + point().label}
                >
                  <Text
                    style={{
                      ...tabularNums,
                      fontWeight: 650,
                      fontSize: 14,
                      color: t.mistBlueText,
                      minWidth: 27,
                      textAlign: "center",
                    }}
                  >
                    {number(i())}
                  </Text>
                  <Text style={{ ...title(), fontSize: 14, flex: 1 }}>{point().label}</Text>
                  <Icon name="chevron-right" size={15} />
                </Button>
              </>
            )}
          </Each>
        </View>
      </If>
      <View style={{ gap: 8 }}>
        <View style={rail}>
          <Text style={{ ...title(), flex: 1 }}>{selected().label}</Text>
          <Tool icon="chevron-left" name="上个要点" onPress={() => p.choose(p.index - 1)} disabled={p.index === 0} />
          <Tool
            icon="chevron-right"
            name="下个要点"
            onPress={() => p.choose(p.index + 1)}
            disabled={p.index === points.length - 1}
          />
        </View>
        <If when={!p.pack.local}>
          <View selectable>
            <StudyText text={selected().detail} style={{ color: t.ink, fontSize: 15, lineHeight: 24 }} />
          </View>
        </If>
        <If when={!p.pack.local && !!pointMetrics(p.pack, selected().source).length}>
          <View style={{ padding: 10, gap: 4, borderRadius: 9, backgroundColor: t.paperSubtle }}>
            <Text style={{ ...caption(), fontWeight: 600 }}>对照原表 · 保存笔记时可修订这个要点</Text>
            <Each of={pointMetrics(p.pack, selected().source)} key={(m) => m.column}>
              {(m) => (
                <Text style={{ ...caption(), ...tabularNums, color: t.ink }}>
                  {m().column + "　" + m().chart.title + "　" + maximumLabel(m().chart)}
                </Text>
              )}
            </Each>
          </View>
        </If>
        <Evidence item={selected()} name={p.name} locate={p.locate} />
      </View>
    </View>
  );
}

// The engine admits only bounded signed decimals. Keep every approved
// digit for differences such as 99999999999999.01 minus 99999999999999.
export function difference(value: string, base: string) {
  const places = (s: string) => s.split(".")[1]?.length ?? 0;
  const scale = Math.max(places(value), places(base));
  const integer = (s: string) => BigInt(s.replace(".", "") + "0".repeat(scale - places(s)));
  const n = integer(value) - integer(base);
  if (!n) return "0";
  const digits = n
    .toString()
    .replace("-", "")
    .padStart(scale + 1, "0");
  const result = scale ? (digits.slice(0, -scale) + "." + digits.slice(-scale)).replace(/\.?0+$/, "") : digits;
  return (n < 0 ? "-" : "+") + result;
}

export function chartState() {
  return { index: signal(0), mode: signal("柱状"), base: signal<number | undefined>(undefined) };
}

export function StudyData(p: EvidenceActions & { chart: StudyChart; state: ReturnType<typeof chartState> }) {
  const data = p.chart.items.map((d) => ({ ...d, value: Number(d.number), display: d.number + p.chart.unit }));
  const { index, mode, base } = p.state;
  const selected = () => data[index()];
  const diff = () => difference(selected().number, data[base()!].number);
  const differenceUnit = /^(%|％)$/.test(p.chart.unit) ? " 个百分点" : p.chart.unit;
  return (
    <View style={{ gap: 12 }}>
      <View style={{ ...rail, flexWrap: "wrap", gap: 8 }}>
        <Text style={{ ...title(), flexGrow: 1, flexShrink: 1 }}>{p.chart.title}</Text>
        <Tabs accessibilityLabel="图表形式" style={rail}>
          {["柱状", "折线", "表格"].map((label) => (
            <Tab
              selected={mode() === label}
              onPress={() => mode.set(label)}
              accessibilityLabel={label}
              focusVisibleStyle={toolFocus()}
              hoverStyle={{ backgroundColor: t.hover }}
              style={{
                paddingVertical: 6,
                paddingHorizontal: 9,
                borderRadius: 7,
                backgroundColor: mode() === label ? t.mistBlueSoft : t.paper,
              }}
            >
              <Text style={{ fontSize: 13, fontWeight: 600, color: mode() === label ? t.mistBlueText : t.secondary }}>
                {label}
              </Text>
            </Tab>
          ))}
        </Tabs>
      </View>
      <View style={{ padding: 12, borderRadius: 12, backgroundColor: t.paperSubtle, gap: 4 }}>
        <View style={{ ...rail, flexWrap: "wrap" }}>
          <Text style={{ ...caption(), flex: 1, fontWeight: 600 }}>{selected().label}</Text>
          <Tool
            label={base() === index() ? "取消基准" : "设为基准"}
            compact
            kind="subtle"
            onPress={() => base.set(base() === index() ? undefined : index())}
          />
        </View>
        <Text style={{ fontSize: 25, fontWeight: 650, color: t.ink, ...tabularNums }}>{selected().display}</Text>
        <If when={base() !== undefined}>
          <Text style={{ ...caption(), ...tabularNums, color: t.mistBlueText }}>
            {index() === base()
              ? "选择其他项查看差值"
              : "相对 " + data[base()!].label + "　" + diff() + differenceUnit + "（本地计算）"}
          </Text>
        </If>
      </View>
      <If
        when={mode() === "表格"}
        else={
          <Comparison
            data={data}
            index={index()}
            line={mode() === "折线"}
            testID="study-chart"
            label={p.chart.title}
            select={(i) => index.set(i)}
          />
        }
      >
        <View style={{ borderWidth: 1, borderRadius: 9, borderColor: t.hairline, overflow: "hidden" }}>
          <Each of={data} key={(d) => d.label}>
            {(item, i) => (
              <Button
                accessibilityLabel={"查看数据 " + item().label}
                onPress={() => index.set(i())}
                style={{ ...rail, padding: 11, borderBottomWidth: 1, borderColor: t.divider }}
                hoverStyle={{ backgroundColor: t.hover }}
                selected={i() === index()}
                selectedStyle={{ backgroundColor: t.mistBlueSoft }}
                focusVisibleStyle={toolFocus()}
              >
                <Text style={{ ...caption(), color: t.ink, flex: 1 }}>{item().label}</Text>
                <Text style={{ fontSize: 14, color: t.mistBlueText, ...tabularNums, fontWeight: 650 }}>
                  {item().display}
                </Text>
                <Icon name="chevron-right" size={14} />
              </Button>
            )}
          </Each>
        </View>
      </If>
      <Evidence item={selected()} name={p.name} locate={p.locate} />
    </View>
  );
}
