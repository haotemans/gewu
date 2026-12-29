import { Scroll, Text, View, signal, type ScrollRef } from "nsh";
import { Input, Radio, RadioGroup } from "nsh/base";
import { Icon } from "./Art";
import { GuideVisuals } from "./GuideVisuals";
import { ReadingText } from "./IndexedReader";
import {
  api, query, run, type Answer, type Doc, type Draft, type Exercise, type GuidePreview,
  type ReadingGuide, type ReadingSource,
} from "./sdk";
import { tabularNums, tokens as t } from "./theme";

export type GuideSeed = {
  key: string; doc: Doc; source: ReadingSource; label: string; goal?: string; saved?: ReadingGuide;
};
type Task = (action: () => Promise<void>) => Promise<void>;
const row = { flexDirection: "row", alignItems: "center", gap: 8 } as const;
const title = { color: t.ink, fontSize: 17, fontWeight: 650 } as const;
const small = { color: t.secondary, fontSize: 12.5, lineHeight: 19 };
const card = {
  padding: 14, gap: 10, borderWidth: 1, borderColor: t.borderSubtle, backgroundColor: t.paper, borderRadius: 14,
} as const;
const black = "#101114";
const presets = [
  { title: "考研辨析", text: "对照易混概念，画出要点图。解释常见误区，只考一道有区分度的题。" },
  { title: "步骤拆解", text: "把解题或操作过程拆成有顺序的步骤图，标清每一步的依据，再考一个关键步骤。" },
  { title: "工作清单", text: "整理成可逐项勾选的行动清单。只列原文支持的行动、责任人和期限，再用一道题核对关键细节。" },
];
const goalText = "讲清关键概念和它们的关系，再用一道单选题考我。";

function Action(p: {
  label: string; press: () => void; disabled?: boolean; kind?: "submit" | "primary"; icon?: string;
}) {
  return (
    <View role="button" accessibilityLabel={p.label} disabled={p.disabled} disabledStyle={{ opacity: 0.45 }}
      onPress={p.press} style={{
        ...row, minHeight: 39, justifyContent: "center", borderRadius: 999, paddingHorizontal: 13, paddingVertical: 8,
        backgroundColor: p.kind === "submit" ? black : p.kind ? t.mistBlue : t.paperSubtle,
        backgroundImage: p.kind === "primary" ? t.brandGradient : undefined,
      }} hoverStyle={{ opacity: 0.88, backgroundColor: p.kind ? undefined : t.mistBlueSoft }}>
      <If when={!!p.icon}><Icon name={p.icon!} color={p.kind ? t.paper : t.mistBlueText} size={15} /></If>
      <Text style={{ fontWeight: 600, color: p.kind ? t.paper : t.ink, fontSize: 14, textAlign: "center", flexShrink: 1 }}>
        {p.label}
      </Text>
    </View>
  );
}

function Practice(p: {
  guide: ReadingGuide; busy: boolean; task: Task; refresh: () => Promise<void>;
}) {
  const quiz = p.guide.quiz!;
  const pick = signal(-1), back = signal(""), result = signal<Answer | undefined>(undefined);
  const choices = quiz.exercise.choices ?? [];
  const option = (i: number) => String.fromCharCode(65 + i) + ". " + choices[i];
  const correct = (i: number) => {
    const answer = result()?.answer;
    return Array.isArray(answer) && answer.includes(i);
  };
  let request = crypto.randomUUID();
  function submit(reply: number[] | boolean) {
    if (p.busy || result()) return;
    void p.task(async () => {
      result.set(await run<Answer>({ op: "submit", activity: p.guide.id, reply }, request));
      await p.refresh();
    });
  }
  function retry() {
    request = crypto.randomUUID();
    result.set(undefined);
    back.set("");
    pick.set(-1);
  }
  return (
    <View style={{ gap: 13 }}>
      <Text style={title}>{choices.length ? "只练一个知识点" : "回忆一下"}</Text>
      <ReadingText text={quiz.prompt} />
      <View style={{ ...card, borderColor: t.borderStrong, padding: 13, gap: 11 }}>
        <If when={choices.length > 0} else={
          <If when={!!back()} else={
            <Action label="翻开答案" icon="layers" disabled={p.busy} press={() => p.task(async () => {
              const v = await query<Exercise>("activity", { id: p.guide.id, reveal: true });
              back.set(v.back ?? "");
            })} />
          }>
            <View selectable><Text style={{ fontSize: 15, color: t.ink, lineHeight: 24 }}>{back()}</Text></View>
            <If when={!result()}>
              <Action label="已记住" kind="submit" disabled={p.busy} press={() => submit(true)} />
              <Action label="还需复习" disabled={p.busy} press={() => submit(false)} />
            </If>
          </If>
        }>
          <RadioGroup axis="vertical" accessibilityLabel={quiz.prompt} style={{ gap: 2 }}>
            <Each of={choices} key={(text) => text}>
              {(_, i) => (
                <Radio checked={i() === pick()} accessibilityLabel={option(i())}
                  testID={"guide-choice-" + i()} disabled={!!result() || p.busy}
                  onChange={(e) => { if (e.checked && !result()) pick.set(i()); }}
                  style={{ ...row, gap: 11, minHeight: 40, paddingHorizontal: 4, paddingVertical: 8, borderRadius: 8,
                    backgroundColor: correct(i()) ? "#EBF9F3" : result() && i() === pick() ? t.dangerBg : t.paper }}>
                  <View style={{
                    width: 20, height: 20, borderRadius: 10, backgroundColor: t.paper,
                    borderWidth: i() === pick() ? 7 : 1.5, borderColor: i() === pick() ? black : "#CED1D9",
                  }} />
                  <Text style={{ flex: 1, fontSize: 15, lineHeight: 23, color: correct(i()) ? t.emeraldText : black }}>
                    {option(i())}
                  </Text>
                </Radio>
              )}
            </Each>
          </RadioGroup>
          <If when={!result()}>
            <Action kind="submit" label="提交答案" disabled={pick() < 0 || p.busy} press={() => submit([pick()])} />
          </If>
        </If>
        <If when={!!result()}>
          <Text style={{ fontWeight: 650, fontSize: 15, color: result()?.correct ? t.emeraldText : t.dangerText }}>
            {choices.length
              ? result()?.correct ? "回答正确" : "再想一想，正确答案是 " + String.fromCharCode(65 + choices.findIndex((_, i) => correct(i)))
              : result()?.correct ? "已记住" : "已加入复习"}
          </Text>
          <If when={!!choices.length}><ReadingText compact text={result()?.explanation ?? ""} /></If>
          <Text style={small}>本次作答已计入 Studio 学习记录。</Text>
          <Action label="再练一次" icon="rotate-ccw" press={retry} disabled={p.busy} />
        </If>
      </View>
    </View>
  );
}

function Pending(p: { draft?: Draft; busy: boolean; review: (approve: boolean) => void; reload: () => void }) {
  const expanded = signal(false);
  const exercise = () => p.draft?.activity.exercise as { choices: string[]; answers: number[] } | undefined;
  return (
    <View style={{ ...card, gap: 12 }}>
      <Text style={title}>随堂题 · 待审核</Text>
      <If when={!!p.draft} else={<Action label="重新载入审核结果" press={p.reload} disabled={p.busy} />}>
        <ReadingText text={p.draft?.activity.prompt ?? ""} />
        <Each of={exercise()?.choices ?? []}>
          {(choice, i) => (
            <Text style={{ fontSize: 14, color: t.secondary }}>
              {String.fromCharCode(65 + i()) + ". " + choice()}
            </Text>
          )}
        </Each>
        <View role="button" onPress={() => expanded.set(!expanded())} style={{ ...row, paddingVertical: 5 }}>
          <Icon name={expanded() ? "chevron-down" : "chevron-right"} size={14} color={t.mistBlueText} />
          <Text style={{ ...small, color: t.mistBlueText }}>{expanded() ? "收起答案与解析" : "审核答案与解析"}</Text>
        </View>
        <If when={expanded()}>
          <Text style={small}>
            {"答案 " + String.fromCharCode(65 + (exercise()?.answers[0] ?? 0)) + "   " + p.draft?.activity.explanation}
          </Text>
        </If>
        <Action label="加入 Studio 并答题" kind="submit" disabled={p.busy} press={() => p.review(true)} />
        <Action label="驳回这道题" disabled={p.busy} press={() => p.review(false)} />
      </If>
    </View>
  );
}

export function GuidePanel(p: {
  write: (guide: ReadingGuide, checked: number[]) => void;
  seed: GuideSeed; model: string | null; busy: boolean; drafts: Draft[]; task: Task;
  refresh: () => Promise<void>; close: () => void; onSource: (guide: ReadingGuide, quote: string) => void;
}) {
  // Remounted for each explicit source selection. Stage changes never read
  // a new page, the ambient notebook selection, or a previous chat.
  const { doc, label, source, saved } = p.seed;
  const goal = signal(p.seed.goal || goalText);
  const preview = signal<GuidePreview | undefined>(undefined);
  const guide = signal<ReadingGuide | undefined>(saved);
  const created = signal(saved?.id ?? "");
  const expanded = signal(false), sending = signal(false);
  let checked: number[] = [];
  const request = crypto.randomUUID();
  let scroll: ScrollRef | undefined;
  const scrollTop = () => scroll?.scrollTo({ y: 0, animated: false });
  async function load() {
    const value = await api.readingGuide(doc.book, created());
    guide.set(value);
    await p.refresh();
  }
  function local() {
    if (created() || preview()) return;
    void p.task(async () => {
      const result = await run<{ id: string }>({ op: "create_guide", book: doc.book, source }, request);
      created.set(result.id);
      await load();
      scrollTop();
    });
  }
  function review(approve: boolean) {
    void p.task(async () => {
      await run({ op: "review_activity", draft: created(), approve });
      await load();
    });
  }
  function showPreview() {
    if (!p.model || !goal().trim() || created()) return;
    void p.task(async () => {
      const v = await api.previewGuide(doc.book, source, goal().trim());
      const sent = v.payload.source;
      if (sent.id !== source.id || sent.rev !== source.rev || sent.part !== source.part ||
          sent.text !== source.quote || v.payload.instruction !== goal().trim()) {
        throw Error("发送内容与当前选文不一致，请重新选择。");
      }
      preview.set(v);
      scrollTop();
    });
  }
  function confirm() {
    const v = preview();
    if (!v || sending() || created()) return;
    void p.task(async () => {
      preview.set(undefined);
      sending.set(true);
      try {
        const result = await api.ask(v.request);
        created.set(result.id);
        await load();
        scrollTop();
      } finally {
        sending.set(false);
      }
    });
  }
  return (
    <View testID="guide-panel" style={{ flex: 1 }}>
      <View style={{ ...row, height: 50, paddingHorizontal: 17, borderBottomWidth: 1, borderColor: t.divider }}>
        <Icon name="sparkles" color={t.lavenderText} size={19} />
        <Text style={{ ...title, fontSize: 16, color: t.mistBlueText, backgroundClip: "text", backgroundImage: t.brandGradient }}>
          交互伴读
        </Text>
        <View style={{ flex: 1 }} />
        <If when={!!guide()} else={<Text style={small}>{preview() ? "核对发送内容" : ""}</Text>}>
          <View role="button" disabled={p.busy} onPress={() => p.write(guide()!, checked)}
            style={{ ...row, gap: 4, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 9,
              backgroundColor: t.mistBlueSoft }}>
            <Icon name="square-pen" color={t.mistBlueText} size={14} />
            <Text style={{ ...small, fontWeight: 600, color: t.mistBlueText }}>记到笔记</Text>
          </View>
        </If>
        <View role="button" accessibilityLabel="关闭伴读" disabled={p.busy} onPress={p.close}
          style={{ padding: 7, borderRadius: 8 }} hoverStyle={{ backgroundColor: t.mistBlueSoft }}>
          <Icon name="x" size={17} color={t.secondary} />
        </View>
      </View>
      <Scroll ref={scroll} style={{ flex: 1 }}>
        <View style={{ padding: 20, gap: 18 }}>
          <View style={{ ...row, gap: 6 }}>
            <If when={!!guide()}>
              <Text style={{ ...small, color: t.lavenderText }}>{guide()?.local ? "本地摘录" : "AI 生成"}</Text>
            </If>
            <Icon name="book-open" color={t.mistBlueText} size={15} />
            <Text style={{ ...small, flex: 1, numberOfLines: 1, color: t.mistBlueText, fontWeight: 550 }}>{doc.title}</Text>
            <Text style={{ ...small, ...tabularNums }}>{label + "  ·  版本 " + doc.rev}</Text>
          </View>
          <If when={sending()}>
            <Text style={title}>正在生成要点和随堂题…</Text>
          </If>
          <If when={!guide() && !!created() && !sending()}>
            <Text style={small}>已保存到对话历史，重新载入可查看伴读。</Text>
            <Action label="重新载入伴读" press={() => p.task(load)} disabled={p.busy} />
          </If>
          <If when={!preview() && !created() && !sending()}>
            <View style={{ gap: 8 }}>
              <Text style={{ ...title, fontSize: 21 }}>从原文开始</Text>
              <Text style={small}>点选要点查看原句，勾选复习清单，再做一道随堂题。</Text>
            </View>
            <View style={{ ...card, backgroundColor: t.paperSubtle }}>
              <View style={row}>
                <Icon name="quote" color={t.mistBlueText} size={14} />
                <Text style={{ ...small, flex: 1, ...tabularNums }}>{"选文 · " + Array.from(source.quote).length + " 字符"}</Text>
                <If when={source.quote.length > 120 || source.quote.includes("\n")}>
                  <View role="button" onPress={() => expanded.set(!expanded())} style={{ padding: 4 }}>
                    <Text style={{ ...small, color: t.mistBlueText }}>{expanded() ? "收起" : "展开原文"}</Text>
                  </View>
                </If>
              </View>
              <View selectable><Text style={{ fontSize: 14, lineHeight: 23, color: t.ink, numberOfLines: expanded() ? undefined : 5 }}>
                {source.quote}
              </Text></View>
            </View>
            <If when={!!p.model} else={
              <Text style={small}>在工作空间设置里配置模型后，可以让 AI 结合选文讲解、出题。</Text>
            }>
              <View style={{ gap: 10 }}>
                <Text style={{ ...title, fontSize: 15 }}>想让 AI 帮你学什么？</Text>
                <View style={{ ...row, flexWrap: "wrap", gap: 6 }}>
                  <Each of={presets} key={(item) => item.title}>
                    {(preset) => (
                      <View role="button" disabled={p.busy} onPress={() => goal.set(preset().text)}
                        style={{ paddingHorizontal: 10, paddingVertical: 6, borderRadius: 9,
                          backgroundColor: goal() === preset().text ? t.mistBlueSoft : t.paperSubtle }}
                        hoverStyle={{ backgroundColor: t.mistBlueSoft }}>
                        <Text style={{ ...small, color: t.mistBlueText, fontWeight: 550 }}>{preset().title}</Text>
                      </View>
                    )}
                  </Each>
                </View>
                <Input multiline testID="guide-goal" readonly={p.busy} maxLength={1200}
                  value={goal()} onChange={(e) => goal.set(e.value)}
                  placeholder="例如，比较两个概念，标出考研易错点。"
                  style={{ ...card, height: 82, fontSize: 14.5, lineHeight: 23, color: t.ink }} />
                <Action kind="primary" label="预览发送内容" icon="sparkles"
                  disabled={p.busy || !goal().trim()} press={showPreview} />
                <Text style={small}>先核对选文、来源信息和学习要求，确认后才会发送。</Text>
              </View>
            </If>
            <View style={{ gap: 8 }}>
              <Action label="本地整理并自测" kind={p.model ? undefined : "primary"}
                icon="layers" press={local} disabled={p.busy} />
              <Text style={small}>离线识别清单、步骤或普通段落，摘取至多六条原文，生成回忆卡或顺序题。</Text>
            </View>
            <Text style={small}>伴读保存在对话历史，练习进入 Studio。AI 题目遵循本册的审核设置。</Text>
          </If>
          <Each of={preview() ? [preview()!] : []} key={(v) => v.request}>
            {(v) => (
              <View style={{ gap: 13 }}>
                <Text style={title}>{v().provider + " · " + v().model}</Text>
                <View selectable><Text style={small}>{v().endpoint}</Text></View>
                <Text style={small}>
                  {"本次有效至 " + new Date(v().expires * 1000).toLocaleTimeString() + "，服务商可能收费。"}
                </Text>
                <Text style={{ ...title, fontSize: 15 }}>学习要求</Text>
                <View selectable><Text style={{ fontSize: 14, lineHeight: 22, color: t.ink }}>{v().payload.instruction}</Text></View>
                <Text style={{ ...title, fontSize: 15 }}>来源与选文</Text>
                <View selectable><Text style={small}>
                  {v().payload.source.title + " · " + v().payload.source.id +
                    "\n版本 " + v().payload.source.rev + " · 索引 " + v().payload.source.part}
                </Text></View>
                <View selectable><Text style={{ fontSize: 14, color: t.ink, lineHeight: 23 }}>{v().payload.source.text}</Text></View>
                <Action label={"确认发送至 " + v().model} kind="primary" icon="arrow-up" press={confirm} disabled={p.busy} />
                <Action label="返回修改" press={() => { preview.set(undefined); scrollTop(); }} disabled={p.busy} />
              </View>
            )}
          </Each>
          <Each of={guide() ? [guide()!] : []} key={(g) => g.id}>
            {(g) => (
              <View style={{ gap: 17 }}>
                <View style={{ gap: 9 }}>
                  <Text style={{ ...title, fontSize: 21, lineHeight: 29 }}>{g().title}</Text>
                  <ReadingText text={g().summary} />
                </View>
                <GuideVisuals guide={g()} onChecks={(items) => { checked = items; }}
                  onSource={(quote) => p.onSource(g(), quote)} />
                <View style={{ height: 1, backgroundColor: t.divider }} />
                <If when={g().state === "pending"}>
                  <Pending draft={p.drafts.find((d) => d.draft === g().id)} busy={p.busy}
                    review={review} reload={() => p.task(load)} />
                </If>
                <If when={g().state === "rejected"}>
                  <Text style={small}>这道题已驳回，仍可查看要点和原文。</Text>
                </If>
                <If when={g().state === "ready" && !!g().quiz}>
                  <Practice guide={g()} busy={p.busy} task={p.task} refresh={p.refresh} />
                </If>
                <Text style={small}>{g().local ? "已保存到对话历史。" : "已保存到对话历史。AI 内容请对照原文核实。"}</Text>
              </View>
            )}
          </Each>
        </View>
      </Scroll>
    </View>
  );
}
