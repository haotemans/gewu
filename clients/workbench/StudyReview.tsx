import { token, computed, signal, Text, View } from "nsh";
import { Button, Checkbox, Radio, RadioGroup } from "nsh/base";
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
  choices: string[]; picks: number[]; disabled: boolean; setPicks: (next: number[]) => void;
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
            <Text style={{ flex: 1, fontSize: 16, lineHeight: 25, color: t.ink }}>{choiceName(i()) + choice()}</Text>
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

export function DraftReview(p: { draft: Draft; busy: boolean; review: (yes: boolean) => void }) {
  const details = computed(() => reviewDetails(p.draft.activity.exercise));
  const expanded = signal(false);
  return (
    <View style={{ padding: 13, gap: 11, borderRadius: 10, borderWidth: 1, borderColor: t.hairline, backgroundColor: t.paper }}>
      <Text role="header" style={ui.section}>{p.draft.activity.topic}</Text>
      <If when={!!details()}><Text style={ui.caption}>{details()?.kind}</Text></If>
      <ReadingText compact text={p.draft.activity.prompt} />
      <Each of={details()?.choices ?? []}>
        {(choice,i) => <StudyText text={choiceName(i()) + choice()} style={ui.text} />}
      </Each>
      <If when={!!details()} else={<Text style={{ ...ui.text, color: t.dangerText }}>题目数据不完整，无法审核答案。</Text>}>
        <Tool icon={expanded() ? "chevron-up" : "chevron-down"} kind="quiet"
          label={expanded() ? "收起答案与解析" : "审核答案与解析"} onPress={() => expanded.set(!expanded())} />
        <If when={expanded()}>
          <Text style={{ ...ui.text, fontWeight: 600, color: t.selectionText }}>{details()?.key}</Text>
          <ReadingText compact text={p.draft.activity.explanation} />
        </If>
      </If>
      <View style={{ ...rail, flexWrap: "wrap", justifyContent: "flex-end" }}>
        <Tool icon="x" label="驳回" disabled={p.busy} onPress={() => p.review(false)} />
        <Tool icon="check" label="加入学习活动" kind="brand" disabled={!details() || p.busy} onPress={() => p.review(true)} />
      </View>
    </View>
  );
}
