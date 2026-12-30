import { token, computed, signal, Text, View } from "nsh";
import { Button, Checkbox, Input, Radio, RadioGroup } from "nsh/base";
import { CheckMark, Tool, toolFocus, rail } from "./ReaderControls";
import { StudyText } from "./StudyText";
import { ReadingText } from "./ReadingText";
import type { Answer, Draft, Exercise } from "./sdk";
import { tokens as t, ui } from "./theme";

export function choiceName(i: number) {
  return String.fromCharCode(65+i) + ". ";
}

export function SingleChoice(p: {
  choices: string[]; prompt: string; value: number; disabled: boolean; change: (index: number) => void;
  result?: Answer; prefix: string;
}) {
  const correct = (i: number) => Array.isArray(p.result?.answer) && p.result.answer.includes(i);
  const option = (i: number) => choiceName(i) + p.choices[i];
  return (
    <RadioGroup axis="vertical" accessibilityLabel={p.prompt} style={{ gap: 2 }}>
      <Each of={p.choices}>
        {(_, i) => (
          <Radio checked={i() === p.value} accessibilityLabel={option(i())}
            testID={p.prefix + i()} disabled={!!p.result || p.disabled} focusVisibleStyle={toolFocus()}
            hoverStyle={p.result ? {} : { backgroundColor: t.paperSubtle }}
            onChange={(e) => { if (e.checked && !p.result) p.change(i()); }}
            style={{ ...rail, gap: 11, minHeight: 40, paddingHorizontal: 8, paddingVertical: 9, borderRadius: ui.radius,
              backgroundColor: correct(i()) ? token("success-soft") : p.result && i() === p.value ? t.dangerBg :
                i() === p.value ? t.paperSubtle : t.paper }}>
            <View style={{
              width: 20, height: 20, borderRadius: 10, backgroundColor: t.paper,
              borderWidth: i() === p.value ? 7 : 1.5, borderColor: i() === p.value ? t.night : token("input"),
            }} />
            <View style={{ flex: 1 }}>
              <StudyText text={option(i())} choice style={{ fontSize: 15, lineHeight: 23, color: correct(i()) ? t.emeraldText : t.night }} />
            </View>
          </Radio>
        )}
      </Each>
    </RadioGroup>
  );
}

export function SubmitAnswer(p: { disabled: boolean; submit: () => void }) {
  return (
    <Button accessibilityLabel="提交答案" disabled={p.disabled} onPress={p.submit}
      style={{ minHeight: 40, borderRadius: 999, justifyContent: "center", alignItems: "center", backgroundColor: t.night }}
      hoverStyle={{ opacity: 0.88 }} activeStyle={{ opacity: 0.72 }} focusVisibleStyle={toolFocus()} disabledStyle={{ opacity: 0.45 }}>
      <Text style={{ fontWeight: 600, color: t.paper, fontSize: 14 }}>提交答案</Text>
    </Button>
  );
}

// Older workspaces don't advertise cardinality. Let them keep multi-selection.
export function ChoiceList(p: {
  quiz: Exercise; picks: number[]; disabled: boolean; setPicks: (next: number[]) => void;
}) {
  return (
    <View style={{ gap: 8 }}>
      <Text style={ui.caption}>{p.quiz.single_choice ? "单选题" : p.quiz.single_choice === false ? "多选题" : "选择题 · 可选多项"}</Text>
      <View style={{ padding: 10, backgroundColor: t.paper, borderWidth: 1, borderColor: t.hairline, borderRadius: 12 }}>
        <If when={!!p.quiz.single_choice} else={
          <MultipleChoice choices={p.quiz.exercise.choices ?? []} picks={p.picks} disabled={p.disabled} setPicks={p.setPicks} />
        }>
          <SingleChoice prompt={p.quiz.prompt} choices={p.quiz.exercise.choices ?? []} value={p.picks[0] ?? -1}
            disabled={p.disabled} prefix="studio-choice-" change={(i) => p.setPicks([i])} />
        </If>
      </View>
    </View>
  );
}

function MultipleChoice(p: {
  choices: string[]; picks: number[]; disabled: boolean; setPicks: (next: number[]) => void; rich?: boolean;
}) {
  return (
    <View style={{ gap: 5 }}>
      <Each of={p.choices}>
        {(choice, i) => (
          <Checkbox disabled={p.disabled} checked={p.picks.includes(i())} accessibilityLabel={choiceName(i()) + choice()}
            onChange={(e) => {
              const next = p.picks.filter((n) => n !== i());
              if (e.checked) next.push(i());
              p.setPicks(next.sort((a,b) => a-b));
            }}
            style={{ ...rail, padding: 12, minHeight: 47, gap: 12, borderRadius: 8 }}
            focusVisibleStyle={toolFocus()} hoverStyle={{ backgroundColor: t.hover }}
            activeStyle={{ opacity: 0.75 }} checkedStyle={{ backgroundColor: t.selected }}>
            <CheckMark on={p.picks.includes(i())} />
            <If when={p.rich} else={
              <Text style={{ flex: 1, fontSize: 16, lineHeight: 25, color: t.ink }}>{choiceName(i()) + choice()}</Text>
            }>
              <View style={{ flex: 1 }}>
                <StudyText text={choiceName(i()) + choice()} style={ui.text} />
              </View>
            </If>
          </Checkbox>
        )}
      </Each>
    </View>
  );
}

export function referenceAnswer(quiz: Exercise, result: Answer) {
  const value = result.answer;
  switch (quiz.exercise.kind) {
    case "multiple":
      return Array.isArray(value) && value.every((i) => Number.isInteger(i) && i >= 0 && i < (quiz.exercise.choices?.length ?? 0))
        ? value.map((i) => choiceName(i) + quiz.exercise.choices![i]).join("、") : "";
    case "fill":
      return Array.isArray(value) && value.every((s) => typeof s === "string") ? value.join("、") : "";
    case "polynomial":
      return Number.isFinite(value) ? String(value) : "";
    default:
      return "";
  }
}

// Drafts may contain the answer key. Never reuse this projection for an active quiz.
export function reviewDetails(value: unknown) {
  const ex = value as Record<string,unknown> | null;
  const strings = (v: unknown): v is string[] => Array.isArray(v) && v.length > 0 && v.every((s) => typeof s === "string");
  const numbers = (v: unknown): v is number[] => Array.isArray(v) && v.length > 0 && v.every(Number.isFinite);
  if (ex?.kind === "multiple" && strings(ex.choices) && numbers(ex.answers)) {
    const choices = ex.choices;
    if (ex.answers.every((n) => Number.isInteger(n) && n>=0 && n<choices.length)) {
      return { kind: ex.answers.length > 1 ? "多选题" : "单选题", choices,
        single: ex.answers.length === 1 ? ex.answers[0] : undefined,
        key: "答案  " + ex.answers.map((n) => String.fromCharCode(65+n)).join("、") };
    }
  }
  if (ex?.kind === "flashcard" && typeof ex.back === "string") return { kind: "学习卡片", key: "背面  " + ex.back };
  if (ex?.kind === "fill" && strings(ex.accepted)) return { kind: "填空题", key: "可接受的答案  " + ex.accepted.join("、") };
  if (ex?.kind === "polynomial" && numbers(ex.coefficients) && Number.isFinite(ex.x) && Number.isFinite(ex.tolerance)) {
    const x = Number(ex.x);
    const result = ex.coefficients.reduceRight((acc,c) => acc*x+c,0);
    return { kind: "多项式求值", key: "系数（从常数项起）  " + ex.coefficients.join("、") +
      "\nx = " + x + "，允许误差 " + ex.tolerance + (Number.isFinite(result) ? "\n参考值  " + result : "") };
  }
}

// Parents key this view by the draft ID. Edits stay private to this
// question until a single approval stores the revised explanation.
export function DraftReview(p: {
  draft: Draft; busy: boolean; guide?: boolean; review: (yes: boolean, explanation?: string) => void;
}) {
  const details = computed(() => reviewDetails(p.draft.activity.exercise));
  const expanded = signal(false), keepOriginal = signal(false);
  // The reviewer can try every plausible choice before revealing the
  // key. These marks never become a graded submission or an approval.
  const trial = signal<number[] | undefined>(undefined);
  const trying = () => trial() !== undefined;
  const agrees = () => trial()?.length === 1 && trial()?.[0] === details()?.single;
  function toggleTrial() {
    trial.set(trying() ? undefined : []);
    expanded.set(false);
    keepOriginal.set(false);
  }
  const trialMessage = () => {
    const n = trial()?.length ?? 0;
    if (!n) return "勾选所有符合题意的选项。试答不计分，也不写入记录。";
    if (n > 1) return "你选了 " + n + " 项。单选题应只有一个正确答案。若多项成立，请驳回这道题。";
    if (!expanded()) return "已选 1 项。展开「审核答案与解析」与模型核对。";
    return agrees() ? "你的选择和模型一致。请对照原文核实解析。"
      : "你的选择与模型不同。若模型有误，请驳回。确认模型答案后可改选或退出试答。";
  };
  const edit = signal<string | undefined>(undefined);
  const editing = () => edit() !== undefined;
  const missing = () => p.draft.unlisted_choices ?? [];
  const countMismatch = () => !!p.draft.requested_choices;
  const warning = () => missing().length > 0 || countMismatch();
  const keepLabel = () => countMismatch() ? "我已核对，接受当前选项数量" : "我已核对，保留原解析";
  const revision = () => (edit() ?? "").trim();
  const count = () => Array.from(revision()).length;
  const allowed = () => !p.busy && !!details() && (!trying() || (expanded() && agrees())) && (editing()
    ? count() > 0 && count() <= 900 && revision() !== p.draft.activity.explanation.trim() && (!countMismatch() || keepOriginal())
    : !warning() || (expanded() && keepOriginal()));
  function toggleEditor() {
    keepOriginal.set(false);
    edit.set(editing() ? undefined : p.draft.activity.explanation);
  }
  return (
    <View style={{ padding: 13, gap: 11, borderRadius: 10, borderWidth: 1, borderColor: t.hairline, backgroundColor: t.paper }}>
      <Text role="header" style={ui.section}>{p.guide ? "随堂题 · 待审核" : p.draft.activity.topic}</Text>
      <If when={!!details()}>
        <View style={{ ...rail, gap: 9, flexWrap: "wrap" }}>
          <Text style={ui.caption}>{details()?.kind}</Text>
          <If when={details()?.single !== undefined && !editing()}>
            <Tool icon={trying() ? "x" : "list-checks"} label={trying() ? "退出试答" : "逐项试答"}
              kind="quiet" disabled={p.busy} onPress={toggleTrial} />
          </If>
        </View>
      </If>
      <ReadingText compact text={p.draft.activity.prompt} />
      <If when={trying()} else={
        <Each of={details()?.choices ?? []}>
          {(choice,i) => <StudyText text={choiceName(i()) + choice()} style={ui.text} />}
        </Each>
      }>
        <MultipleChoice rich choices={details()?.choices ?? []} picks={trial() ?? []} disabled={p.busy || editing()} setPicks={(v) => trial.set(v)} />
        <Text style={{ ...ui.text, color: (trial()?.length ?? 0)>1 || (expanded() && !agrees()) ? t.creamText : t.secondary }}>{trialMessage()}</Text>
      </If>
      <If when={warning()}>
        <View style={{ padding: 11, gap: 4, borderRadius: 8, backgroundColor: t.creamSoft }}>
          <Text style={{ ...ui.text, color: t.creamText, fontWeight: 650 }}>{countMismatch() ? "请核对选项数量" : "请核对解析中的选项"}</Text>
          <If when={countMismatch()}>
            <Text style={{ ...ui.text, color: t.creamText }}>
              {"提问中提到了 " + p.draft.requested_choices + " 个选项，这道题有 " + (details()?.choices?.length ?? 0) + " 个。可驳回后重新生成。"}
            </Text>
          </If>
          <If when={missing().length > 0}>
            <Text style={{ ...ui.text, color: t.creamText }}>
              {"本题只有 " + (details()?.choices?.length ?? 0) + " 个选项，原解析提到了 " + missing().join("、") + "。请对照原文修订，或驳回这道题。"}
            </Text>
          </If>
        </View>
      </If>
      <If when={!!details()} else={<Text style={{ ...ui.text, color: t.dangerText }}>题目数据不完整，无法审核答案。</Text>}>
        <If when={!editing()}>
          <Tool icon={expanded() ? "chevron-up" : "chevron-down"} kind="quiet"
            label={expanded() ? "收起答案与解析" : "审核答案与解析"} onPress={() => expanded.set(!expanded())} />
        </If>
        <If when={expanded()}>
          <View style={{ ...rail, gap: 8, flexWrap: "wrap" }}>
            <Text style={{ ...ui.text, fontWeight: 600, color: t.selectionText, flexGrow: 1 }}>{details()?.key}</Text>
            <If when={!!details()?.choices && (!trying() || agrees())}>
              <Tool label={editing() ? "取消修订" : "修订解析"} icon={editing() ? "x" : "pencil-line"}
                kind="subtle" disabled={p.busy} onPress={toggleEditor} />
            </If>
          </View>
          <If when={editing()} else={
            <ReadingText compact text={p.draft.activity.explanation} />
          }>
            <Input multiline value={edit() ?? ""} readonly={p.busy} testID="draft-explanation" accessibilityLabel="修订后的解析"
              onChange={(e) => edit.set(e.value)} placeholder="写下原文依据，解释选项的差异"
              style={{ height: 124, padding: 11, fontSize: 14, lineHeight: 22, color: t.ink,
                borderRadius: 9, borderWidth: 1, borderColor: t.borderStrong }} focusStyle={{ borderColor: t.mistBlue }} />
            <Text style={{ ...ui.caption, color: count() > 900 ? t.dangerText : t.secondary }}>
              {count() + " / 900 字　只修改本机解析。答案有误时请驳回题目。"}
            </Text>
          </If>
          <If when={countMismatch() || (!editing() && warning())}>
            <Checkbox checked={keepOriginal()} accessibilityLabel={keepLabel()} disabled={p.busy}
              onChange={(e) => keepOriginal.set(e.checked)} focusVisibleStyle={toolFocus()}
              style={{ ...rail, minHeight: 36, gap: 8, padding: 6, borderRadius: 8 }}
              hoverStyle={{ backgroundColor: t.hover }} checkedStyle={{ backgroundColor: t.selected }}>
              <CheckMark on={keepOriginal()} />
              <Text style={{ ...ui.text, flex: 1 }}>{keepLabel()}</Text>
            </Checkbox>
          </If>
        </If>
      </If>
      <View style={{ ...rail, flexWrap: "wrap", justifyContent: "flex-end" }}>
        <Tool icon="x" label={p.guide ? "驳回这道题" : "驳回"} disabled={p.busy} onPress={() => p.review(false)} />
        <Tool icon="check" label={editing() ? "保存修订并加入" : p.guide ? "加入 Studio 并答题" : "加入学习活动"}
          kind="brand" disabled={!allowed()} onPress={() => { if (allowed()) p.review(true, editing() ? revision() : undefined); }} />
      </View>
    </View>
  );
}
