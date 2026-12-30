import { effect, keymap, signal, Text, token, View } from "nsh";
import { Button, Checkbox, Tab, Tabs } from "nsh/base";
import { Icon } from "./Art";
import { CheckMark, hint, Meter, rail, Tool, toolFocus } from "./ReaderControls";
import { maximumLabel, requestedColumn, sourcesByDocument, StudyBounds, StudyInfo, taskCountNotice, taskMatch } from "./StudyInfo";
import { StudyText } from "./StudyText";
import { DraftReview, SingleChoice, SubmitAnswer, choiceName } from "./StudyReview";
import { chartState, Evidence, StudyData, StudyMap, type EvidenceActions } from "./StudyVisuals";
import { api, run, type Draft, type StudyPack, type StudyQuestion } from "./sdk";
import { segmentedActiveStyle, segmentedTrackStyle, tabularNums, tokens as t, ui } from "./theme";

type Actions = EvidenceActions & {
  busy: boolean;
  drafts: Draft[];
  pack: StudyPack;
  act: (action: () => Promise<void>) => void;
  update: (pack: StudyPack) => void;
  refresh: () => Promise<void>;
};
const small = () => ({ ...ui.caption, fontSize: 12.5, lineHeight: 19 });

// Keep unsent answers in this view only. Reference lookups and switching
// tabs never submit a reply or overwrite the learner's current choice.
function attempt() {
  return { index: signal(-1), retry: signal(false), reveal: signal(false), request: crypto.randomUUID() };
}

function practiceState(pack: StudyPack) {
  return {
    index: signal(0),
    attempts: new Map(pack.questions.map((q) => [q.id, attempt()] as const)),
  };
}

function TestCard(p: Actions & { question: StudyQuestion; selection: ReturnType<typeof attempt> }) {
  const { index, retry, reveal } = p.selection;
  const q = () => p.question;
  const item = () => p.pack.points[q().point - 1];
  const draft = () => p.drafts.find((d) => d.draft === q().id);
  const result = () => (retry() ? undefined : q().last);
  const selected = () => result()?.picked[0] ?? index();
  async function reload() {
    p.update(await api.study.get(p.pack.book, p.pack.id));
    await p.refresh();
  }
  function review(approve: boolean, explanation?: string) {
    p.act(async () => {
      await api.reviewActivity(q().id, approve, explanation);
      await reload();
    });
  }
  function submit() {
    if (index() < 0 || result()) return;
    p.act(async () => {
      await run({ op: "submit", activity: q().id, reply: [index()] }, p.selection.request);
      await reload();
      retry.set(false);
      p.selection.request = crypto.randomUUID();
    });
  }
  const solution = () => {
    const answer = result()?.answer;
    return Array.isArray(answer) && typeof answer[0] === "number" ? choiceName(answer[0]) + q().choices[answer[0]] : "";
  };
  return (
    <View style={{ gap: 12 }}>
      <If when={q().state === "pending"}>
        <Text style={{ ...small(), color: t.creamText }}>AI 生成的题目需要先审核。加入学习活动后可以在这里直接作答。</Text>
        <If when={!!draft()} else={<Tool label="刷新待审核题目" onPress={() => p.act(reload)} disabled={p.busy} />}>
          <DraftReview draft={draft()!} busy={p.busy} review={review} />
        </If>
      </If>
      <If when={q().state === "rejected"}>
        <Text style={small()}>这道题已驳回，不计入练习，也不会保存到笔记。</Text>
      </If>
      <If when={q().state === "ready"}>
        <StudyText heading text={q().prompt} style={{ color: t.ink, fontSize: 17, fontWeight: 650, lineHeight: 26 }} />
        <View style={{ gap: 10, borderWidth: 1, borderColor: t.hairline, borderRadius: 14, padding: 12 }}>
          <SingleChoice
            choices={q().choices}
            prefix="pack-choice-"
            prompt={q().prompt}
            value={selected()}
            result={result()}
            disabled={p.busy}
            change={(i) => index.set(i)}
          />
          <If when={!!result()} else={<SubmitAnswer submit={submit} disabled={p.busy || index() < 0} />}>
            <View
              style={{
                gap: 8,
                padding: 12,
                borderRadius: 10,
                backgroundColor: result()?.correct ? token("success-soft") : t.creamSoft,
              }}
            >
              <StudyText
                text={(result()?.correct ? "回答正确" : "再想一想") + "　" + solution()}
                style={{ ...ui.section, color: result()?.correct ? t.emeraldText : t.creamText }}
              />
              <If when={!!result()?.explanation_edited}><Text style={ui.caption}>解析已手动修订</Text></If>
              <StudyText text={result()?.explanation ?? ""} style={{ color: t.ink, fontSize: 14, lineHeight: 22 }} />
            </View>
            <Tool
              label="再练一次"
              icon="rotate-ccw"
              disabled={p.busy}
              onPress={() => {
                retry.set(true);
                index.set(-1);
                reveal.set(false);
              }}
            />
          </If>
        </View>
      </If>
      <If when={q().state !== "rejected"}>
        <If
          when={!!result() || reveal()}
          else={<Tool icon="quote" kind="quiet" label="查看出题依据" onPress={() => reveal.set(true)} />}
        >
          <Evidence item={item()} name={p.name} locate={p.locate} />
        </If>
      </If>
    </View>
  );
}

function Tests(p: Actions & { state: ReturnType<typeof practiceState> }) {
  const { index, attempts } = p.state;
  const questions = () => p.pack.questions;
  const completed = () => questions().filter((q) => q.last).length;
  const correct = () => questions().filter((q) => q.last?.correct).length;
  return (
    <View style={{ gap: 13 }}>
      <View style={{ ...rail, flexWrap: "wrap" }}>
        <Text style={{ ...ui.section, ...tabularNums, flexGrow: 1 }}>
          {questions().length === 1 ? "单选题" : "单选　" + (index() + 1) + " / " + questions().length}
        </Text>
        <Text style={{ ...small(), ...tabularNums }}>
          {completed() ? "已答 " + completed() + " 道 · 答对 " + correct() + " 道" : "提交后查看解析"}
        </Text>
      </View>
      <If when={questions().length > 1}>
        <View style={{ ...rail, gap: 7, flexWrap: "wrap" }}>
          <Each of={questions()} key={(q) => q.id}>
            {(q, i) => (
              <Button
                selected={i() === index()}
                onPress={() => index.set(i())}
                disabled={p.busy}
                accessibilityLabel={"第 " + (i() + 1) + " 题"}
                focusVisibleStyle={toolFocus()}
                hoverStyle={{ backgroundColor: t.hover }}
                style={{
                  ...rail,
                  gap: 4,
                  borderRadius: 9,
                  borderWidth: 1,
                  borderColor: t.hairline,
                  paddingHorizontal: 12,
                  minHeight: 34,
                }}
                selectedStyle={{ backgroundColor: t.mistBlueSoft, borderColor: t.mistBlue }}
              >
                <Text style={{ ...ui.section, ...tabularNums, color: i() === index() ? t.mistBlueText : t.secondary }}>
                  {i() + 1}
                </Text>
                <If when={!!q().last || q().state !== "ready"}>
                  <Icon
                    name={q().state === "pending" ? "clock" : q().last?.correct ? "check" : "x"}
                    size={13}
                    color={q().last?.correct ? t.emeraldText : t.secondary}
                  />
                </If>
              </Button>
            )}
          </Each>
        </View>
      </If>
      <Each of={[questions()[index()]]} key={(q) => q.id}>
        {(q) => (
          <TestCard
            pack={p.pack}
            question={q()}
            selection={attempts.get(q().id)!}
            busy={p.busy}
            act={p.act}
            drafts={p.drafts}
            update={p.update}
            refresh={p.refresh}
            name={p.name}
            locate={p.locate}
          />
        )}
      </Each>
      <If when={questions().length > 1}>
        <View style={{ ...rail, justifyContent: "space-between" }}>
          <Tool label="上一题" icon="chevron-left" disabled={!index() || p.busy} onPress={() => index.set(index() - 1)} />
          <Tool
            label="下一题"
            icon="chevron-right"
            kind="subtle"
            disabled={index() === questions().length - 1 || p.busy}
            onPress={() => index.set(index() + 1)}
          />
        </View>
      </If>
    </View>
  );
}

export function StudyPackView(
  p: Actions & {
    visible: boolean;
    top: () => void;
    metric?: string;
    selectMetric: (column?: string) => void;
  }
) {
  const metric = () => p.pack.metrics?.find((m) => m.column === p.metric) ?? p.pack.metrics?.[0];
  const fromSheet = !p.pack.chart && !!p.pack.metrics?.length;
  const suggested = requestedColumn(p.pack);
  const practice = practiceState(p.pack),
    chart = chartState();
  const expanded = signal(false),
    generationInfo = signal(false);
  const summary = () => p.pack.chart_omitted
    ? "模型图表未通过核对。请在「生成详情」中对照原文检查摘要。"
    : p.pack.summary;
  const summaryLong = () =>
    Array.from(summary()).length > (compact() ? 54 : 124) || summary().split("\n").length > 3;
  const tabs = [
    { id: "map", shortcut: "alt+1", label: p.pack.layout === "steps" ? "步骤" : "图解", icon: "network" },
    ...(p.pack.chart || fromSheet
      ? [{ id: "chart", shortcut: "alt+2", label: fromSheet && !suggested ? "原表" : "图表", icon: "chart-no-axes-column" }]
      : []),
    { id: "list", shortcut: "alt+3", label: "清单", icon: "list-checks" },
    ...(p.pack.questions.length ? [{ id: "quiz", shortcut: "alt+4", label: "自测", icon: "graduation-cap" }] : []),
  ];
  const compact = signal(false),
    active = signal(p.pack.chart || suggested ? "chart" : "map"),
    index = signal(0);
  function selectTab(id: string) {
    if (id === "chart" && fromSheet && !p.metric) p.selectMetric(metric()?.column);
    active.set(id);
  }
  effect(() => {
    if (!p.visible || p.busy) return;
    const bindings = Object.fromEntries(
      tabs.map((item) => [
        item.shortcut,
        () => {
          selectTab(item.id);
          p.top();
        },
      ])
    );
    return keymap.bind(bindings, { when: "notEditing", repeat: false });
  });
  const checked = (i: number) => p.pack.checked.includes(i);
  const all = () => p.pack.checklist.length;
  const count = () => p.pack.checked.length;
  function check(i: number) {
    const pack = p.pack;
    const next = checked(i) ? pack.checked.filter((n) => n !== i) : [...pack.checked, i].sort((a, b) => a - b);
    p.act(async () => {
      const change = await api.study.check(pack, next);
      p.update({ ...pack, checked: change.checked, revision: change.revision });
    });
  }
  const series = () => metric()?.chart ?? p.pack.chart;
  const computedHeader = () => !!series()?.bounds && (active() === "chart" || (!p.pack.local && (!!p.pack.chart || !!p.metric)));
  const groups = sourcesByDocument(p.pack);
  const matches = p.pack.checklist.map((item) => taskMatch(p.pack, item));
  const used = groups.filter((g) => g.refs.length).length;
  return (
    <View style={{ gap: 15 }} onLayout={(e) => compact.set(e.bounds.size.width < 370)}>
      <View style={{ gap: 8 }}>
        <View style={{ ...rail, flexWrap: "wrap", gap: 8 }}>
          <Icon name={p.pack.local ? "file-text" : "sparkles"} size={16} color={t.lavenderText} />
          <Text style={{ ...small(), fontWeight: 650, color: t.lavenderText }}>
            {p.pack.local ? "本地摘录 · 未调用模型" : "Agent 生成"}
          </Text>
          <Text style={{ ...small(), ...tabularNums, flexGrow: 1 }}>
            {"引用 " + used + " / " + groups.length + " 份资料"}
          </Text>
          <Tool
            label={generationInfo() ? "收起详情" : p.pack.local ? "摘录详情" : "生成详情"}
            icon={generationInfo() ? "chevron-up" : "chevron-down"}
            compact
            onPress={() => generationInfo.set(!generationInfo())}
          />
        </View>
        <If when={generationInfo()}>
          <StudyInfo pack={p.pack} groups={groups} locate={p.locate} name={p.name} />
        </If>
        <Text role="header" style={{ fontSize: 23, fontWeight: 700, lineHeight: 32, color: t.ink }}>
          {p.pack.title}
        </Text>
        <If when={!!taskCountNotice(p.pack)}>
          <Text style={{ ...small(), color: t.creamText }}>
            {taskCountNotice(p.pack) + "请核对清单出处，或调整问题后再次生成。"}
          </Text>
        </If>
        <If
          when={computedHeader()}
          else={
            <>
              <View selectable>
                <If
                  when={summaryLong() && !expanded()}
                  else={<StudyText text={summary()} style={{ color: t.ink, fontSize: 15, lineHeight: 24 }} />}
                >
                  <Text style={{ color: t.ink, fontSize: 15, lineHeight: 24, numberOfLines: compact() ? 2 : 3 }}>
                    {summary()}
                  </Text>
                </If>
              </View>
              <If when={summaryLong()}>
                <View style={rail}>
                  <Tool
                    label={expanded() ? "收起摘要" : "展开摘要"}
                    icon={expanded() ? "chevron-up" : "chevron-down"}
                    compact
                    onPress={() => expanded.set(!expanded())}
                  />
                </View>
              </If>
            </>
          }
        >
          <StudyBounds
            chart={series()!}
            index={chart.index()}
            select={(i) => {
              chart.index.set(i);
              generationInfo.set(false);
              selectTab("chart");
              p.top();
            }}
          />
        </If>
      </View>
      <Tabs accessibilityLabel="学习包内容" style={segmentedTrackStyle()}>
        <Each of={tabs} key={(item) => item.id}>
          {(item) => (
            <Tab
              selected={active() === item().id}
              onPress={() => selectTab(item().id)}
              accessibilityLabel={"学习包" + item().label}
              tooltip={hint(item().label + " · " + keymap.label(item().shortcut))}
              testID={"pack-" + item().id}
              hoverStyle={{ backgroundColor: t.glassStrong }}
              focusVisibleStyle={toolFocus()}
              style={{
                ...rail,
                flex: 1,
                gap: 5,
                paddingVertical: 8,
                borderRadius: 7,
                justifyContent: "center",
                ...(active() === item().id ? segmentedActiveStyle() : {}),
              }}
            >
              <If when={!compact()}>
                <Icon name={item().icon} size={15} color={active() === item().id ? t.mistBlueText : t.secondary} />
              </If>
              <Text style={{ fontSize: 13.5, fontWeight: 600, color: active() === item().id ? t.ink : t.secondary }}>
                {item().label}
              </Text>
            </Tab>
          )}
        </Each>
      </Tabs>
      <If when={active() === "map"}>
        <StudyMap pack={p.pack} name={p.name} locate={p.locate} index={index()} choose={(i) => index.set(i)} />
      </If>
      <If when={active() === "chart" && (!!p.pack.chart || fromSheet)}>
        <If when={fromSheet}>
          <Text style={{ ...small(), color: t.mistBlueText }}>
            {suggested === metric()?.column
              ? "本机按问题中的列名绘图，数值取自原表。"
              : "以下数据由本机从首份可对比的工作表选段读取。"}
          </Text>
        </If>
        <If when={!!p.pack.metrics?.length}>
          <Tabs accessibilityLabel="同表指标" style={{ ...rail, gap: 6, flexWrap: "wrap" }}>
            <Each of={p.pack.metrics ?? []} key={(m) => m.column}>
              {(m) => (
                <Tab
                  accessibilityLabel={"切换到 " + m().column + " 列 " + m().chart.title}
                  testID={"pack-metric-" + m().column}
                  onPress={() => p.selectMetric(m().primary ? undefined : m().column)}
                  selected={m().column === metric()?.column}
                  tooltip={hint(m().primary ? "原图指标" : "从同一工作表读取，不调用模型")}
                  focusVisibleStyle={toolFocus()}
                  hoverStyle={{ backgroundColor: t.hover }}
                  style={{
                    ...rail,
                    gap: 6,
                    maxWidth: 208,
                    paddingHorizontal: 10,
                    paddingVertical: 6,
                    borderRadius: 8,
                    backgroundColor: m().column === metric()?.column ? t.mistBlueSoft : t.paperSubtle,
                  }}
                >
                  <View style={{ gap: 2, flexShrink: 1 }}>
                    <View style={{ ...rail, gap: 6 }}>
                      <Text style={{ ...small(), ...tabularNums, fontWeight: 650 }}>{m().column}</Text>
                      <Text style={{ fontSize: 13, flexShrink: 1, numberOfLines: 1, fontWeight: 600,
                        color: m().column === metric()?.column ? t.mistBlueText : t.ink }}>
                        {m().chart.title.replace(/（选段.*）$/, "")}
                      </Text>
                    </View>
                    <If when={(p.pack.metrics?.length ?? 0) > 1 && !!m().chart.bounds}>
                      <Text style={{ ...small(), ...tabularNums, numberOfLines: 1 }}>{maximumLabel(m().chart)}</Text>
                    </If>
                  </View>
                </Tab>
              )}
            </Each>
          </Tabs>
        </If>
        <Each of={[{ id: metric()?.column ?? "", series: metric()?.chart ?? p.pack.chart! }]} key={(item) => item.id}>
          {(item) => <StudyData chart={item().series} state={chart} name={p.name} locate={p.locate} />}
        </Each>
        <If when={!!metric() && !metric()?.primary}>
          <Text style={small()}>保存笔记时可附上这列原表数值。</Text>
        </If>
      </If>
      <If when={active() === "list"}>
        <View style={{ gap: 10 }}>
          <View style={rail}>
            <Text style={{ ...ui.section, flex: 1 }}>行动清单</Text>
            <Text style={{ ...small(), ...tabularNums }}>{count() + " / " + all() + " 已完成"}</Text>
          </View>
          <Meter label="清单进度" value={(100 * count()) / all()} />
          <Each of={p.pack.checklist} key={(v) => v.task}>
            {(item, i) => (
              <View
                style={{
                  gap: 3,
                  padding: 6,
                  borderWidth: 1,
                  borderColor: t.hairline,
                  borderRadius: 10,
                  backgroundColor: checked(i()) ? token("success-soft") : t.paper,
                }}
              >
                <Checkbox
                  accessibilityLabel={item().task}
                  testID={"pack-check-" + i()}
                  checked={checked(i())}
                  disabled={p.busy}
                  onChange={() => check(i())}
                  style={{ ...rail, padding: 8, gap: 11, minHeight: 39, borderRadius: 7 }}
                  focusVisibleStyle={toolFocus()}
                  hoverStyle={{ backgroundColor: t.hover }}
                >
                  <CheckMark on={checked(i())} />
                  <Text style={{ flex: 1, color: checked(i()) ? t.emeraldText : t.ink, fontSize: 15, lineHeight: 23 }}>
                    {item().task}
                  </Text>
                </Checkbox>
                <View style={{ ...rail, paddingLeft: compact() ? 0 : 27 }}>
                  <Button
                    accessibilityLabel={"查看清单第 " + (i() + 1) + " 项原文"}
                    testID={"pack-task-source-" + i()}
                    disabled={p.busy}
                    onPress={() => p.locate(p.pack.points[item().point - 1])}
                    style={{ ...rail, flex: 1, minHeight: 32, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 7 }}
                    hoverStyle={{ backgroundColor: t.mistBlueSoft }}
                    focusVisibleStyle={toolFocus()}
                  >
                    <Icon name="quote" size={14} color={t.mistBlueText} />
                    <Text style={{ ...small(), flex: 1, numberOfLines: 2, color: t.mistBlueText }}>
                      {(matches[i()] ? "模型关联 · " : "") + p.name(p.pack.points[item().point - 1].source)}
                    </Text>
                    <Icon name="arrow-up-right" size={13} color={t.mistBlueText} />
                  </Button>
                  <Tool
                    compact icon="network"
                    label={"要点 " + item().point}
                    name={"查看要点 " + item().point}
                    tip={p.pack.points[item().point - 1].label}
                    onPress={() => {
                      index.set(item().point - 1);
                      active.set("map");
                    }}
                  />
                </View>
                <If when={!!matches[i()]}>
                  <Button
                    accessibilityLabel={"核对清单第 " + (i() + 1) + " 项相同文字"}
                    disabled={p.busy}
                    onPress={() => {
                      const hit = matches[i()];
                      if (hit) p.locate({ ...p.pack.points[hit.point - 1], quote: hit.text });
                    }}
                    style={{ ...rail, gap: 8, padding: 9, backgroundColor: t.mistBlueSoft, borderRadius: 7 }}
                    focusVisibleStyle={toolFocus()}
                  >
                    <Icon name="search" size={15} color={t.mistBlueText} />
                    <View style={{ flex: 1, gap: 3 }}>
                      <Text style={{ ...small(), color: t.mistBlueText }}>
                        {"相同文字 · " + p.name(p.pack.points[matches[i()]!.point - 1].source)}
                      </Text>
                      <Text style={{ ...small(), color: t.ink, numberOfLines: 2 }}>{"“" + matches[i()]!.text + "”"}</Text>
                    </View>
                    <Icon name="arrow-up-right" size={13} color={t.mistBlueText} />
                  </Button>
                </If>
              </View>
            )}
          </Each>
          <Text style={small()}>勾选后自动保存在本机。点资料名核对原文，点要点查看图解。</Text>
          <If when={matches.some(Boolean)}>
            <Text style={small()}>相同文字只供比对。保存到笔记时，可在「核对和修订清单」中更换要点。</Text>
          </If>
        </View>
      </If>
      <If when={active() === "quiz"}>
        <Tests
          pack={p.pack}
          state={practice}
          busy={p.busy}
          drafts={p.drafts}
          act={p.act}
          update={p.update}
          refresh={p.refresh}
          name={p.name}
          locate={p.locate}
        />
      </If>
      <If when={!p.pack.local && !p.pack.chart && !suggested && active() === "map"}>
        <Text style={{ ...small(), color: t.creamText }}>
          {(p.pack.chart_omitted ? "模型图表未通过原文核对，已略过。" : "未生成图表。") +
            (fromSheet ? "可在「原表」中直接对比工作表数据。" : "")}
        </Text>
      </If>
      <Text style={small()}>
        {p.pack.local
          ? p.pack.questions.length
            ? "本地练习只使用选段中的原句和数据。"
            : "可区分的原句不足，未生成本地自测。"
          : "原文引句已匹配。解释、分类和答案请对照原文核实。"}
      </Text>
    </View>
  );
}
