import { signal, Scroll, Text, View } from "nsh";
import { Checkbox, Input } from "nsh/base";
import { FileBadge } from "./LibraryControls";
import { CheckMark, Tool, rail, toolFocus } from "./ReaderControls";
import type { Doc, StudySelection } from "./sdk";
import type { Clip } from "./AgentSources";
import { tabularNums, tokens as t } from "./theme";

export const studyGoal = "结合所选资料，画出核心概念和它们的关系，比较原文数据，整理一份复习清单，再出几道易错的单选题。";
const small = () => ({ fontSize: 12.5, lineHeight: 19, color: t.secondary });

// Whole-file selection is a separate, reversible edit. Opening the picker or
// changing a goal does not silently expand a hand-picked quotation.
export function StudyIntake(p: {
  docs: Doc[];
  current: Doc;
  clips: Clip[];
  selection?: StudySelection;
  disabled: boolean;
  choosing: (open: boolean) => void;
  apply: (items: Doc[], done: () => void) => void;
}) {
  const open = signal(false),
    picked = signal<string[]>([]),
    filter = signal(""),
    expanded = signal(false);
  const docs = () => p.docs.filter((d) => d.book === p.current.book && (d.kind === "file" || d.kind === "note"));
  const chosen = () => docs().filter((d) => picked().includes(d.id));
  const active = () => p.selection?.coverage.map((d) => d.id) ?? [...new Set(p.clips.map((c) => c.doc.id))];
  const shown = () => docs().filter((d) => d.title.toLocaleLowerCase().includes(filter().trim().toLocaleLowerCase()));
  const coverage = () => p.selection?.coverage ?? [];
  function toggle(value: boolean) {
    open.set(value);
    p.choosing(value);
  }
  function choose() {
    const initial = active();
    picked.set((initial.length ? initial : [p.current.id]).slice(0, 16));
    filter.set("");
    toggle(true);
  }
  function apply() {
    p.apply(chosen(), () => {
      toggle(false);
      expanded.set(false);
    });
  }
  const clipped = () => coverage().some((c) => c.used < c.chars);
  const missing = () => coverage().filter((c) => !c.used).length;
  return (
    <View style={{ gap: 9, borderWidth: 1, borderColor: t.hairline, borderRadius: 12, padding: 12 }}>
      <View style={{ ...rail, flexWrap: "wrap" }}>
        <Text style={{ fontSize: 14, color: t.ink, fontWeight: 650, flexGrow: 1 }}>
          {open() ? "选择资料  " + chosen().length + " / 16" : "资料范围  ·  " + active().length + " 份"}
        </Text>
        <Tool
          label={open() ? "取消" : "选择整份资料"}
          icon={open() ? "x" : "layers"}
          kind="subtle"
          compact
          onPress={() => (open() ? toggle(false) : choose())}
          disabled={p.disabled}
        />
      </View>
      <If when={open()}>
        <Input
          placeholder="按名称筛选资料"
          value={filter()}
          onChange={(e) => filter.set(e.value)}
          readonly={p.disabled}
          style={{ backgroundColor: t.paperSubtle, padding: 10, borderRadius: 8, color: t.ink, fontSize: 14 }}
        />
        <View style={{ ...rail, flexWrap: "wrap" }}>
          <Tool label="只选当前" disabled={p.disabled} onPress={() => picked.set([p.current.id])} />
          <Tool
            label={shown().length > 16 ? "选择前 16 份" : "全选可见"}
            disabled={p.disabled}
            onPress={() =>
              picked.set(
                shown()
                  .slice(0, 16)
                  .map((d) => d.id)
              )
            }
          />
          <Tool label="清空" disabled={p.disabled} onPress={() => picked.set([])} />
        </View>
        <Scroll style={{ maxHeight: 246 }}>
          <Each of={shown()} key={(d) => d.id}>
            {(d) => (
              <Checkbox
                checked={picked().includes(d().id)}
                accessibilityLabel={"整份选择 " + d().title}
                style={{ ...rail, minHeight: 42, gap: 9, borderRadius: 8, padding: 7 }}
                focusVisibleStyle={toolFocus()}
                hoverStyle={{ backgroundColor: t.hover }}
                checkedStyle={{ backgroundColor: t.mistBlueSoft }}
                disabled={p.disabled || (picked().length >= 16 && !picked().includes(d().id))}
                onChange={(e) => picked.set(e.checked ? [...picked(), d().id] : picked().filter((id) => id !== d().id))}
              >
                <CheckMark on={picked().includes(d().id)} />
                <FileBadge doc={d()} small />
                <Text style={{ color: t.ink, fontSize: 14, flex: 1, numberOfLines: 2 }}>{d().title}</Text>
              </Checkbox>
            )}
          </Each>
          <If when={!shown().length}>
            <Text style={small()}>没有匹配的资料</Text>
          </If>
        </Scroll>
        <Text style={small()}>在本机按问题筛选原文，替换下方选段。长文按字数和段数上限取样，发送前还可以调整。</Text>
        <Tool label="按问题选取原文" icon="search" kind="brand" disabled={!chosen().length || p.disabled} onPress={apply} />
      </If>
      <If when={!open()}>
        <Each of={coverage().slice(0, expanded() ? 16 : 3)} key={(c) => c.id}>
          {(c) => (
            <View style={rail}>
              <Text style={{ ...small(), color: t.ink, flex: 1, numberOfLines: 1 }}>
                {docs().find((d) => d.id === c().id)?.title}
              </Text>
              <Text style={{ ...small(), ...tabularNums, color: !c().used ? t.creamText : t.secondary }}>
                {c().used
                  ? c().included + "/" + c().parts + " 段  ·  " + c().used + "/" + c().chars + " 字"
                  : "未提取到文字"}
              </Text>
            </View>
          )}
        </Each>
        <If when={coverage().length > 3}>
          <Tool
            label={expanded() ? "收起范围" : "查看其余 " + (coverage().length - 3) + " 份"}
            onPress={() => expanded.set(!expanded())}
          />
        </If>
        <Text style={small()}>
          {p.selection
            ? clipped()
              ? "已取样。修改问题后可重新选取相关段落。"
              : "已选入可读原文。可移除下方不需要的段落。"
            : "当前只使用下方选段。可按整份资料重新选取，也可手动加入选文。"}
        </Text>
        <If when={!!missing()}>
          <Text style={{ ...small(), color: t.creamText }}>
            {missing() + " 份资料没有可读文字，未加入生成。扫描件需先识别文字。"}
          </Text>
        </If>
        <If when={!!p.selection}>
          <Tool
            label="按新问题重选"
            icon="rotate-ccw"
            compact
            kind="quiet"
            disabled={p.disabled}
            onPress={() =>
              p.apply(
                docs().filter((d) => active().includes(d.id)),
                () => expanded.set(false)
              )
            }
          />
        </If>
      </If>
    </View>
  );
}
