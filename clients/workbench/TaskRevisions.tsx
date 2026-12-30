import { signal, Scroll, Text, View } from "nsh";
import { Checkbox, Input } from "nsh/base";
import { CheckMark, rail, Tool, toolFocus } from "./ReaderControls";
import type { PointRevision, StudyPack, TaskRevision } from "./sdk";
import { pointMetrics, taskMatch } from "./StudyInfo";
import { tokens as t, ui } from "./theme";

const small = () => ({ ...ui.caption, fontSize: 12.5, lineHeight: 19 });

export function incompleteTask(edit: TaskRevision) {
  return !edit.points.length || !edit.task.trim() || Array.from(edit.task).length > 240;
}

// Only the note gets a replacement. The checked bit lives on the original
// zero-based checklist row, not in this one-based edit or its point links.
export function TaskRevisions(p: {
  pack: StudyPack; rows: TaskRevision[]; pointEdits: PointRevision[]; disabled: boolean;
  change: (rows: TaskRevision[]) => void; composing: (active: boolean) => void;
}) {
  const open = signal(false);
  const n = signal(p.rows[0]?.item ?? 1);
  const evidence = signal(0);
  const original = () => p.pack.checklist[n() - 1];
  const edit = () => p.rows.find((r) => r.item === n());
  const value = () => edit()?.task ?? original().task;
  const links = () => edit()?.points ?? [original().point];
  const invalid = () => p.rows.find(incompleteTask);
  const matches = p.pack.checklist.map((item) => taskMatch(p.pack, item));
  const match = () => {
    if (edit()) return;
    const hit = matches[n() - 1];
    if (!hit || p.pointEdits.some((r) => r.point === hit.point || r.point === original().point)) return;
    return hit;
  };
  const hint = () => {
    const bad = invalid();
    if (bad) return "第 " + bad.item + " 项" + (bad.points.length ? "需要 1 至 240 字的任务" : "至少关联一个要点");
    if (!p.rows.length && !p.pointEdits.length && matches.some(Boolean)) return "其他要点含相同文字，请核对出处";
    return p.rows.length ? "已修订 " + p.rows.length + " 条任务 · 仅此笔记" : "修改任务或关联多个要点";
  };
  function point(index: number) {
    const item = p.pack.points[index - 1];
    const r = p.pointEdits.find((row) => row.point === index);
    if (r?.kind === "personal") return { label: r.label, source: r.source ?? item.source };
    if (r?.kind === "metric") {
      const m = pointMetrics(p.pack, item.source).find((m) => m.column === r.column);
      if (m) return { label: m.chart.title + " · " + m.column + " 列", source: item.source };
    }
    return item;
  }
  const source = (i: number) => p.pack.sources[point(i).source - 1];
  function update(task: string, points: number[]) {
    const next = p.rows.filter((row) => row.item !== n());
    if (task !== original().task || points.length !== 1 || points[0] !== original().point) {
      next.push({ item: n(), task, points });
    }
    p.change(next.sort((a, b) => a.item - b.item));
  }
  function toggle(i: number) {
    const next = links().includes(i) ? links().filter((v) => v !== i) : [...links(), i].sort((a, b) => a - b);
    update(value(), next);
  }
  return (
    <View style={{ gap: 7 }}>
      <View style={{ ...rail, gap: 8, flexWrap: "wrap" }}>
        <Tool compact disabled={p.disabled} label={open() ? "收起清单修订" : "核对和修订清单"}
          icon={open() ? "chevron-up" : "chevron-down"} onPress={() => {
            if (!open() && invalid()) n.set(invalid()!.item);
            open.set(!open());
          }} />
        <Text style={{ ...small(), flex: 1, color: invalid() ? t.dangerText : t.secondary }}>{hint()}</Text>
      </View>
      <If when={open()}>
        <View style={{ padding: 12, backgroundColor: t.paper, borderRadius: 10, gap: 9 }}>
          <View style={{ ...rail, flexWrap: "wrap", gap: 6 }}>
            <Each of={p.pack.checklist} key={(item) => item.task}>
              {(_, i) => (
                <Tool compact label={String(i() + 1) + (p.rows.some((r) => r.item === i() + 1) ? " ✓" : "")}
                  name={"核对清单第 " + (i() + 1) + " 项"} testID={"note-task-" + (i() + 1)}
                  disabled={p.disabled} selected={n() === i() + 1} onPress={() => { n.set(i() + 1); evidence.set(0); }} />
              )}
            </Each>
          </View>
          <View selectable style={{ gap: 4 }}>
            <Text style={small()}>{"原稿 · 要点 " + original().point + (p.pack.checked.includes(n() - 1) ? " · 已完成" : " · 未完成")}</Text>
            <Text style={{ ...ui.section, fontSize: 15 }}>{original().task}</Text>
          </View>
          <Input multiline value={value()} readonly={p.disabled} accessibilityLabel="笔记中的清单项" testID="note-task-input"
            style={{ padding: 10, height: 92, color: t.ink, backgroundColor: t.paper, borderWidth: 1,
              borderColor: t.borderStrong, borderRadius: 8, fontSize: 15, lineHeight: 23 }}
            maxLength={240} focusStyle={toolFocus()} onCompositionChange={(e) => p.composing(e.composing)}
            onChange={(e) => update(e.value, links())} />
          <Text style={small()}>勾选支持这条任务的要点，可多选。保存时沿用学习包的完成状态。</Text>
          <If when={!!match()}>
            <View style={{ gap: 6, padding: 10, borderRadius: 8, backgroundColor: t.mistBlueSoft }}>
              <Text style={{ ...small(), color: t.mistBlueText }}>
                {"要点 " + match()?.point + " 含相同文字 · " + source(match()?.point ?? original().point).title}
              </Text>
              <Text style={small()}>{"“" + match()?.text + "”"}</Text>
              <Tool compact icon="network" disabled={p.disabled}
                label={"改为关联要点 " + match()?.point}
                onPress={() => {
                  const hit = match();
                  if (hit) update(original().task, [hit.point]);
                }} />
            </View>
          </If>
          <Each of={p.pack.points} key={(item) => item.label}>
            {(_, i) => (
              <View style={{ gap: 4 }}>
                <View style={{ ...rail, gap: 7 }}>
                  <Checkbox checked={links().includes(i() + 1)} disabled={p.disabled}
                    accessibilityLabel={"关联要点 " + (i() + 1) + " " + point(i() + 1).label} testID={"task-point-" + (i() + 1)}
                    onChange={() => toggle(i() + 1)} style={{ ...rail, flex: 1, gap: 7, paddingVertical: 6, borderRadius: 6 }}
                    hoverStyle={{ backgroundColor: t.hover }} focusVisibleStyle={toolFocus()}>
                    <CheckMark on={links().includes(i() + 1)} />
                    <Text style={{ ...small(), fontSize: 14, flex: 1, color: t.ink }}>{(i() + 1) + ". " + point(i() + 1).label}</Text>
                  </Checkbox>
                  <Tool compact kind="quiet" label={evidence() === i() + 1 ? "收起" : "原文"} disabled={p.disabled}
                    name={"核对清单依据 " + (i() + 1)} selected={evidence() === i() + 1}
                    onPress={() => evidence.set(evidence() === i() + 1 ? 0 : i() + 1)} />
                </View>
                <If when={evidence() === i() + 1}>
                  <View selectable style={{ gap: 5, backgroundColor: t.paperSubtle, borderRadius: 8, padding: 10 }}>
                    <Text style={{ ...small(), color: t.mistBlueText }}>{"来源 " + point(i() + 1).source + " · " + source(i() + 1).title}</Text>
                    <Scroll style={{ maxHeight: 174 }}>
                      <Text style={small()}>{source(i() + 1).quote}</Text>
                    </Scroll>
                  </View>
                </If>
              </View>
            )}
          </Each>
          <If when={!!edit()}>
            <Tool label="恢复此项原稿" compact disabled={p.disabled}
              onPress={() => update(original().task, [original().point])} />
          </If>
        </View>
      </If>
    </View>
  );
}
