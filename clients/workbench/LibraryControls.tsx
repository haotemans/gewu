import { Text, View } from "nsh";
import { Button, Tab, Tabs } from "nsh/base";
import { Icon } from "./Art";
import { hint, toolFocus, rail } from "./ReaderControls";
import type { Doc } from "./sdk";
import { tokens as t } from "./theme";

// The same file keeps the same visual identity when filtering or reordering.
const formats = {
  docx: ["W", "Word", "#295CAD", "#E6EEFF"],
  pptx: ["P", "PowerPoint", "#AE4825", "#FFECE6"],
  xlsx: ["X", "Excel", "#167456", "#DCF5EB"],
  pdf: ["PDF", "PDF", "#B63941", "#FFE8EB"],
  md: ["MD", "Markdown", "#6262AC", "#EFEEFD"],
} as const;

export function formatOf(doc?: Doc) {
  if (!doc || doc.kind === "book") return;
  const ext = doc.kind === "note" ? "md" : doc.title.split(".").pop()?.toLowerCase() ?? "";
  return Object.prototype.hasOwnProperty.call(formats,ext) ? formats[ext as keyof typeof formats] : undefined;
}

export function FileBadge(p: { doc: Doc; small?: boolean }) {
  const type = () => formatOf(p.doc);
  const size = () => p.small ? 25 : 30;
  return (
    <View style={{ width: size(), height: size(), borderRadius: 7, alignItems: "center", justifyContent: "center",
      backgroundColor: type()?.[3] ?? t.mistBlueSoft }}>
      <If when={!!type()} else={<Icon name={p.doc.kind === "book" ? "notebook-text" : "file-text"} size={16} color={t.mistBlueText} />}>
        <Text style={{ fontSize: type()?.[0].length === 3 ? 9.5 : type()?.[0].length === 2 ? 11.5 : 15,
          fontWeight: 750, color: type()?.[2] ?? t.ink }}>{type()?.[0]}</Text>
      </If>
    </View>
  );
}

export function StudioTabs(p: { current: "chat" | "studio"; pending: number; set: (value: "chat" | "studio") => void }) {
  return (
    <Tabs accessibilityLabel="右侧工作区" style={{ ...rail, gap: 2, flex: 1, padding: 3, borderRadius: 10, backgroundColor: "#E9EDF6" }}>
      <Each of={["chat", "studio"] as const} key={(id) => id}>
        {(id) => (
          <Tab selected={p.current === id()} onPress={() => p.set(id())}
            style={{ ...rail, flex: 1, justifyContent: "center", minHeight: 29, paddingHorizontal: 5, borderRadius: 8,
              borderWidth: 1, borderColor: p.current === id() ? t.borderSubtle : "transparent",
              backgroundColor: p.current === id() ? t.paper : "transparent",
              boxShadow: p.current === id() ? "0 1px 4px rgba(40,60,110,0.07)" : undefined }}
            hoverStyle={{ backgroundColor: t.glassStrong }} focusVisibleStyle={toolFocus}>
            <Icon name={id() === "chat" ? "message-circle" : "sparkles"} size={14}
              color={p.current === id() ? t.mistBlueText : t.secondary} />
            <Text style={{ fontSize: 13, fontWeight: p.current === id() ? 650 : 500, color: p.current === id() ? t.ink : t.secondary }}>
              {id() === "chat" ? "对话" : "Studio"}
            </Text>
            <If when={id() === "studio" && p.pending > 0}>
              <Text style={{ fontSize: 11, fontWeight: 650, color: t.mistBlueText }}>{p.pending}</Text>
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
  return (
    <Button onPress={p.action} accessibilityLabel={p.name} tooltip={hint(toolTips[p.index])}
      style={{ ...rail, flex: 1, gap: 8, height: 48, paddingHorizontal: 10, borderWidth: 1, borderColor: t.borderSubtle,
        borderRadius: 10, backgroundColor: t.glassStrong }}
      hoverStyle={{ backgroundColor: t.paper, borderColor: t.mistBlueBorder, boxShadow: "0 2px 8px rgba(40,60,110,0.05)" }}
      focusVisibleStyle={toolFocus} activeStyle={{ backgroundColor: t.mistBlueSoft }}>
      <Icon name={p.icon} color={p.index < 4 ? t.mistBlueText : t.lavenderText} size={16} />
      <Text style={{ fontSize: 13.5, fontWeight: 550, color: t.ink, flex: 1, numberOfLines: 1 }}>{p.name}</Text>
      <Icon name="chevron-right" size={12} color={t.tertiary} />
    </Button>
  );
}
