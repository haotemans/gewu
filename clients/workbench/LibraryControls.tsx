import { Text, View } from "nsh";
import { Button, Tab, Tabs } from "nsh/base";
import { Icon } from "./Art";
import { hint, toolFocus, rail } from "./ReaderControls";
import type { Activity, Doc } from "./sdk";
import { tokens as t, ui, tabularNums } from "./theme";

// Display only. Keep the original title for edits, references and storage.
export function documentName(doc?: Doc) {
  if (!doc) return "";
  return doc.kind === "note" && !/\.(md|markdown)$/i.test(doc.title) ? doc.title + ".md" : doc.title;
}

export const filenameStyle = { minWidth: 0, numberOfLines: 1, textOverflow: "ellipsis-middle" } as const;

export function DocumentRow(p: { doc: Doc; open: () => void; disabled?: boolean; detail?: string }) {
  return (
    <Button accessibilityLabel={p.doc.title} disabled={p.disabled} onPress={p.open}
      tooltip={hint(documentName(p.doc) + (p.detail ? "\n" + p.detail : ""))}
      style={{ ...rail, minHeight: 36, paddingHorizontal: 9, borderRadius: 7 }}
      focusVisibleStyle={toolFocus()} hoverStyle={{ backgroundColor: t.hover }} activeStyle={{ opacity: 0.7 }}>
      <Text style={{ ...ui.text, ...filenameStyle, flex: 1, fontSize: 13.5 }}>{documentName(p.doc)}</Text>
    </Button>
  );
}

const formats = { docx: "Word", pptx: "PowerPoint", xlsx: "Excel", pdf: "PDF", md: "Markdown" } as const;

// Keep full format names searchable without displaying a second label.
export function formatOf(doc: Doc) {
  if (doc.kind === "note") return formats.md;
  if (doc.kind !== "file") return "";
  const ext = doc.title.split(".").pop()?.toLowerCase() ?? "";
  return Object.prototype.hasOwnProperty.call(formats, ext) ? formats[ext as keyof typeof formats] : "";
}

export function StudioTabs(p: { current: "chat" | "studio"; pending: number; set: (value: "chat" | "studio") => void }) {
  return (
    <Tabs accessibilityLabel="右侧工作区" style={{ ...rail, gap: 2, flex: 1, padding: 3, borderRadius: 10, backgroundColor: t.track }}>
      <Each of={["chat", "studio"] as const} key={(id) => id}>
        {(id) => (
          <Tab accessibilityLabel={id() === "chat" ? "侧栏对话" : "侧栏 Studio"} selected={p.current === id()} onPress={() => p.set(id())}
            style={{ ...rail, flex: 1, justifyContent: "center", minHeight: 29, paddingHorizontal: 5, borderRadius: 8,
              borderWidth: 1, borderColor: p.current === id() ? t.borderSubtle : "transparent",
              backgroundColor: p.current === id() ? t.paper : "transparent",
              boxShadow: p.current === id() ? t.lift : undefined }}
            hoverStyle={{ backgroundColor: t.glassStrong }} focusVisibleStyle={toolFocus()}>
            <Icon name={id() === "chat" ? "message-circle" : "sparkles"} size={14}
              color={p.current === id() ? t.mistBlueText : t.secondary} />
            <Text style={{ fontSize: 13, fontWeight: p.current === id() ? 650 : 500, color: p.current === id() ? t.ink : t.secondary }}>
              {id() === "chat" ? "对话" : "Studio"}
            </Text>
            <If when={id() === "studio" && p.pending > 0}>
              <Text style={{ fontSize: 11, fontWeight: 650, color: t.mistBlueText }}
                tooltip={hint(p.pending + " 项待练习")}>{p.pending}</Text>
            </If>
          </Tab>
        )}
      </Each>
    </Tabs>
  );
}
const toolTips = [
  "用已审核的题目检查掌握程度", "逐张回忆并核对答案", "按目标和进度安排下一次学习",
  "回顾答错的题目和解析", "在本册创建 Markdown 笔记", "从材料整理一张问答卡片",
];
export function StudioTool(p: { index: number; icon: string; name: string; action: () => void }) {
  const create = () => p.index >= 4;
  return (
    <Button onPress={p.action} accessibilityLabel={p.name} tooltip={hint(toolTips[p.index])}
      style={{ ...rail, flex: 1, gap: 8, height: 42, paddingHorizontal: 9, borderWidth: 1, borderColor: t.hairline,
        borderRadius: ui.radius, backgroundColor: t.paper }}
      hoverStyle={{ borderColor: t.mistBlueBorder, boxShadow: t.lift }}
      focusVisibleStyle={toolFocus()} activeStyle={{ backgroundColor: t.mistBlueSoft }}>
      <View style={{ width: 24, height: 24, alignItems: "center", justifyContent: "center", borderRadius: 6,
        backgroundColor: create() ? t.lavenderSoft : t.mistBlueSoft }}>
        <Icon name={p.icon} color={create() ? t.lavenderText : t.mistBlueText} size={15} />
      </View>
      <Text style={{ fontSize: 13.5, fontWeight: 550, color: t.ink, flex: 1, numberOfLines: 1 }}>{p.name}</Text>
    </Button>
  );
}

export function ActivityRow(p: {
  activity: Activity; book?: string; inBook: boolean; active: boolean; action: () => void;
}) {
  const card = () => p.activity.kind === "flashcard";
  const needsReview = () => p.activity.step === "review" || (!!p.activity.attempts && !p.activity.streak);
  const kind = () => card() ? "卡片" : p.activity.kind === "multiple" ? "选择题" :
    p.activity.kind === "polynomial" ? "计算题" : "填空题";
  const state = () => p.activity.step === "check_source" ? "需核对来源" : p.activity.step === "locked" ? "等待前置练习" :
    p.activity.step === "review" ? "到期复习" : p.activity.attempts
      ? "已练习 " + p.activity.attempts + " 次  ·  连续答对 " + p.activity.streak + " 次"
      : p.inBook || !p.book ? kind() + "  ·  未开始" : kind() + "  ·  " + p.book;
  return (
    <Button selected={p.active} onPress={p.action} accessibilityLabel={p.activity.topic + " · " + state()}
      tooltip={hint(p.activity.topic)} focusVisibleStyle={toolFocus()}
      style={{ ...rail, padding: 8, minHeight: 54, gap: 10, borderRadius: ui.radius }}
      hoverStyle={{ backgroundColor: t.hover }} selectedStyle={{ backgroundColor: t.selected }}
      activeStyle={{ backgroundColor: t.pressed }}>
      <View style={{ width: 30, height: 30, borderRadius: 8, alignItems: "center", justifyContent: "center",
        backgroundColor: needsReview() ? t.creamSoft : p.activity.streak ? t.paper : card() ? t.lavenderSoft : t.mistBlueSoft }}>
        <Icon name={needsReview() ? "rotate-ccw" : p.activity.streak ? "circle-check" : card() ? "layers" :
          p.activity.kind === "multiple" ? "list-checks" : "pencil-line"}
          color={needsReview() ? t.creamText : p.activity.streak ? t.emeraldText : card() ? t.lavenderText : t.mistBlueText} size={16} />
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ ...ui.text, numberOfLines: 1, fontWeight: 550 }}>{p.activity.topic}</Text>
        <Text style={{ ...ui.caption, numberOfLines: 1, ...tabularNums }}>{state()}</Text>
      </View>
      <Icon name="chevron-right" size={14} color={t.tertiary} />
    </Button>
  );
}
