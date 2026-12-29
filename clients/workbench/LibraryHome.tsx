import { token, computed, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { Icon, OpenBook } from "./Art";
import { FileBadge, formatOf } from "./LibraryControls";
import { hint, rail, Tool, toolFocus } from "./ReaderControls";
import type { Activity, Doc } from "./sdk";
import { tabularNums, tokens as t, ui } from "./theme";

function Cover(p: { id: string }) {
  const color = () => t.bindings[Array.from(p.id).reduce((n,c) => n + c.charCodeAt(0),0) % t.bindings.length];
  return (
    <View style={{ width: 33, height: 41, borderRadius: 4, backgroundColor: color(), paddingLeft: 5, boxShadow: t.lift }}>
      <View style={{ flex: 1, borderLeftWidth: 1, borderColor: t.glassTint, paddingHorizontal: 5, paddingTop: 9, gap: 3 }}>
        <View style={{ height: 2, backgroundColor: token("book-page") }} />
        <View style={{ height: 2, width: 11, backgroundColor: t.glassTint }} />
        <View style={{ position: "absolute", width: 5, height: 10, right: 5, bottom: -1, backgroundColor: t.creamYellow }} />
      </View>
    </View>
  );
}

function Section(p: { label: string; more?: string; action?: () => void }) {
  return (
    <View style={{ ...rail, minHeight: 32, gap: 8, marginTop: 3 }}>
      <Text role="header" style={{ ...ui.section, fontSize: 15, flex: 1 }}>{p.label}</Text>
      <If when={!!p.more && !!p.action}>
        <Tool label={p.more} icon="chevron-right" onPress={() => p.action?.()} />
      </If>
    </View>
  );
}

// The display hint does not grant access to a guide. The host verifies the
// saved record, source ID and revision when a thread opens.
export function ThreadRow(p: { doc: Doc; compact?: boolean; open: (doc: Doc) => void }) {
  const guide = () => p.doc.title.startsWith("伴读 · ");
  return (
    <Button onPress={() => p.open(p.doc)} accessibilityLabel={"打开" + p.doc.title}
      tooltip={hint(p.doc.title)} focusVisibleStyle={toolFocus()}
      activeStyle={{ backgroundColor: t.pressed }} hoverStyle={{ backgroundColor: t.hover }}
      style={{ ...rail, gap: 10, minHeight: p.compact ? 39 : 46, paddingHorizontal: 8, borderRadius: 7 }}>
      <View style={{ width: 25, height: 25, alignItems: "center", justifyContent: "center", borderRadius: 6,
        backgroundColor: guide() ? t.lavenderSoft : t.mistBlueSoft }}>
        <Icon name={guide() ? "sparkles" : "message-circle"} color={guide() ? t.lavenderText : t.mistBlueText} size={15} />
      </View>
      <Text style={{ ...ui.text, fontWeight: 500, flex: 1, minWidth: 0, numberOfLines: 1 }}>{p.doc.title}</Text>
      <Icon name="chevron-right" size={14} color={t.tertiary} />
    </Button>
  );
}

// Source selection limits the question composer, never ordinary navigation.
export function LibraryHome(p: {
  book?: Doc; docs: Doc[]; threads: Doc[]; activities: Activity[]; archive: boolean; pending: boolean;
  open: (doc: Doc) => void; reopen: (doc: Doc) => void; launch: () => void;
  create: () => void; write: () => void; history: () => void; restore: () => void;
}) {
  const span = signal(760);
  const compact = () => span() < 530;
  const totals = computed(() => {
    const progress = new Map<string,{ count: number; done: number }>();
    for (const a of p.activities) {
      const rec = progress.get(a.book) ?? {count:0, done:0};
      rec.count++;
      if (a.attempts) rec.done++;
      progress.set(a.book,rec);
    }
    return progress;
  });
  const label = (doc: Doc) => {
    if (doc.kind === "book") {
      const value = totals().get(doc.id);
      return value ? "已练习 " + value.done + " / " + value.count : "笔记本";
    }
    return (formatOf(doc)?.[1] ?? "文件") + "  ·  版本 " + doc.rev;
  };
  const heading = () => p.archive ? "已归档" : p.book?.title ?? "全部笔记本";
  const caption = () => p.docs.length + (p.book ? " 份资料" : " 个笔记本") +
    (p.archive ? "" : "    ·    " + p.activities.length + " 个学习活动");
  const saved = () => p.threads.length > 0 && !p.archive;
  return (
    <View style={{ width: "100%", maxWidth: 860, alignSelf: "center", gap: 18,
      paddingHorizontal: compact() ? 0 : 6, paddingTop: 5 }} onLayout={(e) => span.set(e.bounds.size.width)}>
      <View style={{ ...rail, gap: 16, paddingTop: 6, paddingBottom: 18, borderBottomWidth: 1, borderColor: t.hairline }}>
        <View style={{ flex: 1, gap: 8 }}>
          <Text style={{ fontSize: 12.5, fontWeight: 550, color: t.mistBlueText }}>
            {p.archive ? "选择一项恢复到列表" : "探究万物，知其所以然"}
          </Text>
          <Text role="header" style={{ fontSize: compact() ? 22 : 26, lineHeight: compact() ? 31 : 36,
            fontWeight: 700, numberOfLines: 2, color: t.ink }} tooltip={hint(heading())}>{heading()}</Text>
          <Text style={{ ...ui.text, ...tabularNums, color: t.secondary }}>{caption()}</Text>
        </View>
        <If when={!compact() && !p.archive}><OpenBook /></If>
      </View>
      <If when={saved()}>
        <View style={{ gap: 4 }}>
          <Section label="伴读与对话" more="查看历史" action={p.history} />
          <View style={{ borderWidth: 1, borderColor: t.hairline, padding: 4, backgroundColor: t.paper, borderRadius: 10 }}>
            <Each of={p.threads.slice(0,3)} key={(d) => d.id}>
              {(d) => <ThreadRow doc={d()} open={p.reopen} />}
            </Each>
          </View>
        </View>
      </If>
      <If when={p.docs.length > 0} else={
        <View style={{ paddingVertical: 22, gap: 11, alignItems: "flex-start" }}>
          <Text role="header" style={ui.section}>
            {p.pending ? "正在读取…" : p.archive ? "暂无归档" : p.book ? "从一份资料或一篇笔记开始" : "建立你的第一个笔记本"}
          </Text>
          <If when={!p.pending}>
            <If when={!p.archive} else={<Tool icon="chevron-left" label="返回列表" onPress={p.restore} />}>
              <Text style={{ ...ui.text, color: t.secondary }}>
                {p.book ? "可导入 Word、PDF、PowerPoint、Excel 和 Markdown。" : "在同一本里阅读资料、写笔记和复习。"}
              </Text>
              <View style={{ ...rail, flexWrap: "wrap", marginTop: 5 }}>
                <Tool icon="plus" kind="brand" label={p.book ? "添加资料" : "创建第一个笔记本"} onPress={p.create} />
                <If when={!!p.book}><Tool icon="square-pen" label="写第一篇笔记" onPress={p.write} /></If>
              </View>
            </If>
          </If>
        </View>
      }>
        <View style={{ gap: 5 }}>
          <Section label={p.archive ? "归档列表" : p.book ? "资料与笔记" : "继续学习"}
            more={p.docs.length > 6 ? "查找全部" : undefined} action={p.launch} />
          <Each of={p.docs.slice(0,6)} key={(d) => d.id}>
            {(d) => (
              <Button onPress={() => p.open(d())} focusVisibleStyle={toolFocus()}
                accessibilityLabel={(p.archive ? "恢复 " : "打开 ") + d().title} tooltip={hint(d().title)}
                style={{ ...rail, gap: 12, paddingHorizontal: 9, borderRadius: ui.radius, minHeight: p.book ? 49 : 63 }}
                hoverStyle={{ backgroundColor: t.paperSubtle }} activeStyle={{ backgroundColor: t.pressed }}>
                <If when={d().kind === "book"} else={<FileBadge doc={d()} />}>
                  <Cover id={d().id} />
                </If>
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={{ ...ui.text, fontWeight: 550, fontSize: 14.5, numberOfLines: 1 }}>{(p.archive ? "恢复  ·  " : p.book ? "阅读  ·  " : "打开  ·  ") + d().title}</Text>
                  <If when={compact()}><Text style={ui.caption}>{label(d())}</Text></If>
                </View>
                <If when={!compact()}><Text style={{ ...ui.caption, ...tabularNums }}>{label(d())}</Text></If>
                <Icon name={p.archive ? "rotate-ccw" : "arrow-up-right"} size={15} color={t.tertiary} />
              </Button>
            )}
          </Each>
        </View>
      </If>
    </View>
  );
}
