import { token, computed, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { Icon, OpenBook } from "./Art";
import { documentName, filenameStyle } from "./LibraryControls";
import { hint, rail, Tool, toolFocus } from "./ReaderControls";
import type { Activity, Doc } from "./sdk";
import { tabularNums, tokens as t, ui } from "./theme";
import type { WorkspaceMode } from "./WorkspaceModes";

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
  mode: WorkspaceMode; sideChat: boolean;
  book?: Doc; docs: Doc[]; threads: Doc[]; activities: Activity[]; archive: boolean; pending: boolean;
  open: (doc: Doc) => void; reopen: (doc: Doc) => void; launch: () => void;
  create: () => void; write: () => void; history: () => void; restore: () => void;
}) {
  const span = signal(760);
  const compact = () => span() < 530;
  const study = () => p.mode === "study" && !p.archive;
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
  const bookProgress = (doc: Doc) => {
    const value = totals().get(doc.id);
    return value ? "已练习 " + value.done + " / " + value.count : "笔记本";
  };
  const heading = () => p.archive ? "已归档" : p.book?.title ?? "全部笔记本";
  const caption = () => p.docs.length + (p.book ? " 份资料" : " 个笔记本") +
    (study() ? "    ·    " + p.activities.length + " 个学习活动" : "");
  // Group the current view only. Source order and citation IDs never change.
  const sections = computed(() => {
    if (p.archive || !p.book || study()) {
      const label = p.archive ? "归档列表" : p.book ? "资料与笔记" : study() ? "继续学习" : "";
      return [{ label, rows: p.docs }];
    }
    const research = p.mode === "research";
    const notes = { label: research ? "科研笔记" : "笔记", rows: [] as Doc[] };
    const files = { label: research ? "文献资料" : "文件", rows: [] as Doc[] };
    for (const d of p.docs) (d.kind === "note" ? notes : files).rows.push(d);
    return (research ? [files, notes] : [notes, files]).filter((s) => s.rows.length);
  });
  const more = () => sections().some((s) => s.rows.length > 6);
  return (
    <View style={{ width: "100%", maxWidth: 860, alignSelf: "center", gap: study() ? 18 : 12,
      paddingHorizontal: compact() ? 0 : 6, paddingTop: 5 }} onLayout={(e) => span.set(e.bounds.size.width)}>
      <View style={{ ...rail, gap: 16, paddingTop: 6, paddingBottom: study() ? 18 : 12, borderBottomWidth: 1, borderColor: t.hairline }}>
        <View style={{ flex: 1, gap: study() ? 8 : 3 }}>
          <If when={study() || p.archive}>
            <Text style={{ fontSize: 12.5, fontWeight: 550, color: t.mistBlueText }}>
              {p.archive ? "选择一项恢复到列表" : "探究万物，知其所以然"}
            </Text>
          </If>
          <Text role="header" style={{ fontSize: compact() || !study() ? 22 : 26, lineHeight: compact() || !study() ? 31 : 36,
            fontWeight: 700, numberOfLines: 2, color: t.ink }} tooltip={hint(heading())}>{heading()}</Text>
          <Text style={{ ...ui.text, ...tabularNums, fontSize: study() ? 14 : 12.5, color: t.secondary }}>{caption()}</Text>
        </View>
        <If when={!compact() && study()}><OpenBook /></If>
        <If when={!study() && more()}><Tool label="查找全部" icon="search" onPress={p.launch} /></If>
      </View>
      <If when={study() && !p.sideChat && p.threads.length > 0}>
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
                {p.book ? "可导入 Word、PDF、PowerPoint、Excel 和 Markdown。" :
                  p.mode === "research" ? "按课题整理文献、笔记和引用。" : p.mode === "work" ? "把文件和笔记放到同一个项目中。" : "在同一本里阅读资料、写笔记和复习。"}
              </Text>
              <View style={{ ...rail, flexWrap: "wrap", marginTop: 5 }}>
                <Tool icon="plus" kind="brand" label={p.book ? "添加资料" : "创建第一个笔记本"} onPress={p.create} />
                <If when={!!p.book}><Tool icon="square-pen" label="写第一篇笔记" onPress={p.write} /></If>
              </View>
            </If>
          </If>
        </View>
      }>
        <Each of={sections()} key={(s) => s.label || "library"}>
          {(s) => (
            <View style={{ gap: study() ? 5 : 1 }}>
              <If when={!!s().label}>
                <Section label={s().label} more={study() && more() ? "查找全部" : undefined} action={p.launch} />
              </If>
              <Each of={s().rows.slice(0,6)} key={(d) => d.id}>
                {(d) => (
                  <Button onPress={() => p.open(d())} focusVisibleStyle={toolFocus()}
                    accessibilityLabel={(p.archive ? "恢复 " : "打开 ") + d().title} tooltip={hint(documentName(d()))}
                    style={{ ...rail, gap: 12, paddingHorizontal: 9, borderRadius: ui.radius, minHeight: d().kind === "book" ? 58 : 36 }}
                    hoverStyle={{ backgroundColor: t.paperSubtle }} activeStyle={{ backgroundColor: t.pressed }}>
                    <If when={d().kind === "book"}><Cover id={d().id} /></If>
                    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                      <Text style={{ ...ui.text, ...filenameStyle, fontWeight: 500, fontSize: 14 }}>{documentName(d())}</Text>
                      <If when={study() && compact() && d().kind === "book"}><Text style={ui.caption}>{bookProgress(d())}</Text></If>
                    </View>
                    <If when={study() && !compact() && d().kind === "book"}>
                      <Text style={{ ...ui.caption, ...tabularNums }}>{bookProgress(d())}</Text>
                    </If>
                    <If when={p.archive}><Icon name="rotate-ccw" size={15} color={t.tertiary} /></If>
                  </Button>
                )}
              </Each>
            </View>
          )}
        </Each>
      </If>
    </View>
  );
}
