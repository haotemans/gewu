import { computed, signal, Scroll, Text, View } from "nsh";
import { Checkbox, Input } from "nsh/base";
import { FileBadge } from "./LibraryControls";
import { CheckMark, Modes, Tool, rail, toolFocus } from "./ReaderControls";
import type { Doc, StudySelection } from "./sdk";
import type { Clip } from "./AgentSources";
import { tabularNums, tokens as t } from "./theme";

export const studyGoal = "结合所选资料，画出核心概念和它们的关系，比较原文数据，整理一份复习清单，再出几道易错的单选题。";
export const workInstructions = "逐项提取原文中的工作待办，写明负责人、时间和具体动作，缺少的信息标为待确认。";
export const workGoal = "综合所选资料，图解主要决定和依据，有可比数据时绘图。" + workInstructions + "根据关键判断出一道三选一自测题。";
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
    arranging = signal(false),
    picked = signal<string[]>([]),
    filter = signal(""),
    expanded = signal(false);
  const docs = computed(() => p.docs.filter((d) => d.book === p.current.book && (d.kind === "file" || d.kind === "note")));
  const byId = computed(() => new Map(docs().map((d) => [d.id, d])));
  // picked is a draft. Preserve its order even if the library is re-sorted
  // or filtered. Only Apply replaces the excerpts and their ordinals.
  const resolve = (ids: string[]) => ids.map((id) => byId().get(id)).filter((d): d is Doc => !!d);
  const chosen = computed(() => resolve(picked()));
  const room = () => 16 - picked().length;
  const position = (id: string) => String(picked().indexOf(id) + 1).padStart(2, "0");
  function move(id: string, delta: number) {
    const ids = [...picked()];
    const i = ids.indexOf(id), j = i + delta;
    if (i < 0 || j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    picked.set(ids);
  }
  const active = () => p.selection?.coverage.map((d) => d.id) ?? [...new Set(p.clips.map((c) => c.doc.id))];
  const shown = computed(() => docs().filter((d) => d.title.toLocaleLowerCase().includes(filter().trim().toLocaleLowerCase())));
  const remaining = computed(() => shown().filter((d) => !picked().includes(d.id)));
  const coverage = () => p.selection?.coverage ?? [];
  function toggle(value: boolean) {
    open.set(value);
    p.choosing(value);
  }
  function choose() {
    const initial = active();
    picked.set(resolve(initial.length ? initial : [p.current.id]).slice(0, 16).map((d) => d.id));
    arranging.set(false);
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
        <If when={chosen().length > 1 || arranging()}>
          <Modes options={["勾选范围", "调整顺序"]} active={arranging() ? "调整顺序" : "勾选范围"}
            disabled={p.disabled} onChange={(v) => arranging.set(v === "调整顺序")} />
        </If>
        <If when={!arranging()}>
          <Input
            testID="study-file-filter" placeholder="按名称筛选资料"
            value={filter()}
            onChange={(e) => filter.set(e.value)}
            readonly={p.disabled}
            style={{ backgroundColor: t.paperSubtle, padding: 10, borderRadius: 8, color: t.ink, fontSize: 14 }}
          />
          <View style={{ ...rail, flexWrap: "wrap" }}>
            <Tool label="只选当前" disabled={p.disabled} onPress={() => picked.set([p.current.id])} />
            <Tool
              label={!room() ? "已选满 16 份" : remaining().length > room() ? "再选前 " + room() + " 份" : "全选可见"}
              disabled={p.disabled || !room() || !remaining().length}
              onPress={() => picked.set([...picked(), ...remaining().slice(0, room()).map((d) => d.id)])}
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
                  <If when={picked().includes(d().id)}>
                    <Text style={{ ...small(), ...tabularNums, color: t.mistBlueText }}>{position(d().id)}</Text>
                  </If>
                </Checkbox>
              )}
            </Each>
            <If when={!shown().length}>
              <Text style={small()}>没有匹配的资料</Text>
            </If>
          </Scroll>
        </If>
        <If when={arranging()}>
          <Scroll style={{ maxHeight: 246 }}>
            <Each of={chosen()} key={(d) => d.id}>
              {(d, i) => (
                <View style={{ ...rail, gap: 6, minHeight: 46, paddingHorizontal: 4, borderBottomWidth: 1, borderColor: t.hairline }}>
                  <Text style={{ ...small(), ...tabularNums, color: t.mistBlueText }}>{position(d().id)}</Text>
                  <FileBadge doc={d()} small />
                  <Text style={{ flex: 1, fontSize: 14, color: t.ink, numberOfLines: 2 }}>{d().title}</Text>
                  <Tool name={"上移 " + d().title} icon="chevron-up" disabled={p.disabled || i() === 0}
                    onPress={() => move(d().id, -1)} />
                  <Tool name={"下移 " + d().title} icon="chevron-down" disabled={p.disabled || i() === chosen().length - 1}
                    onPress={() => move(d().id, 1)} />
                </View>
              )}
            </Each>
          </Scroll>
          <Tool label="恢复资料栏顺序" kind="quiet" compact disabled={p.disabled}
            onPress={() => picked.set(docs().filter((d) => picked().includes(d.id)).map((d) => d.id))} />
        </If>
        <Text style={small()}>
          {arranging()
            ? "用上下箭头调整阅读顺序。重新选取原文后，选段会按此顺序编号。"
            : "新勾选的资料排在末尾。按问题选取原文会在本机替换下方选段，长文会取样。"}
        </Text>
        <Tool label="按问题选取原文" icon="search" kind="brand" disabled={!chosen().length || p.disabled} onPress={apply} />
      </If>
      <If when={!open()}>
        <Each of={coverage().slice(0, expanded() ? 16 : 3)} key={(c) => c.id}>
          {(c) => (
            <View style={rail}>
              <Text style={{ ...small(), color: t.ink, flex: 1, numberOfLines: 1 }}>
                {byId().get(c().id)?.title}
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
                resolve(active()),
                () => expanded.set(false)
              )
            }
          />
        </If>
      </If>
    </View>
  );
}
