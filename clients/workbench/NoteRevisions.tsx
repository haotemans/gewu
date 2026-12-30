import { Scroll, signal, Text, View } from "nsh";
import { Button, Input } from "nsh/base";
import { rail, Tool, toolFocus } from "./ReaderControls";
import type { PointRevision, StudyPack } from "./sdk";
import { maximumLabel, pointMetrics } from "./StudyInfo";
import { tabularNums, tokens as t, ui } from "./theme";

const small = () => ({ ...ui.caption, fontSize: 12.5, lineHeight: 19 });
const entry = () => ({
  padding: 10, color: t.ink, backgroundColor: t.paper, borderWidth: 1,
  borderColor: t.borderStrong, borderRadius: 8, fontSize: 15, lineHeight: 23,
});

export function incompleteRevision(r: PointRevision) {
  return r.kind === "personal" && (!r.label.trim() || !r.detail.trim() ||
    Array.from(r.label).length > 90 || Array.from(r.detail).length > 1000);
}

function NoteEvidence(p: { pack: StudyPack; source: number; disabled: boolean; choose: (n: number) => void }) {
  const open = signal(false), filter = signal("");
  const selected = () => p.pack.sources[p.source - 1];
  const rows = () => p.pack.sources.map((s, index) => ({ ...s, n: index + 1 }))
    .filter((s) => (s.n + " " + s.title + " " + s.quote).toLowerCase().includes(filter().trim().toLowerCase()));
  return (
    <View style={{ gap: 7 }}>
      <View style={{ ...rail, gap: 7 }}>
        <Text style={{ ...small(), flex: 1, color: t.mistBlueText }}>{"笔记来源 " + p.source + " · " + selected().title}</Text>
        <Tool compact kind="quiet" label={open() ? "收起出处" : "更换出处"} disabled={p.disabled}
          onPress={() => open.set(!open())} />
      </View>
      <If when={open()}>
        <Input style={entry()} accessibilityLabel="筛选要点出处" placeholder="搜索本次选段的编号、文件名或内容"
          value={filter()} readonly={p.disabled} onChange={(e) => filter.set(e.value)} />
        <If when={!rows().length}><Text style={small()}>没有匹配的选段</Text></If>
        <Scroll style={{ maxHeight: 210 }}>
          <Each of={rows()} key={(r) => r.n}>
            {(r) => (
              <Button style={{ padding: 9, gap: 3, borderRadius: 8 }} focusVisibleStyle={toolFocus()}
                hoverStyle={{ backgroundColor: t.hover }} selected={p.source === r().n}
                selectedStyle={{ backgroundColor: t.mistBlueSoft }} disabled={p.disabled}
                accessibilityLabel={"引用选段 " + r().n + " " + r().title} testID={"note-point-source-" + r().n}
                onPress={() => { p.choose(r().n); open.set(false); filter.set(""); }}>
                <Text style={{ ...small(), fontWeight: 600, color: t.mistBlueText }}>{r().n + "　" + r().title}</Text>
                <Text style={{ ...small(), numberOfLines: 3 }}>{r().quote.trim().replace(/\s+/g, " ")}</Text>
              </Button>
            )}
          </Each>
        </Scroll>
      </If>
      <Scroll style={{ maxHeight: 170 }}>
        <View selectable><Text style={small()}>{selected().quote}</Text></View>
      </Scroll>
    </View>
  );
}

export function NoteRevisions(p: {
  pack: StudyPack; rows: PointRevision[]; disabled: boolean; composing: (active: boolean) => void;
  change: (rows: PointRevision[]) => void;
}) {
  const open = signal(false);
  // The point ordinal is stable when replacing its text. A typed draft
  // lives in the parent so preview/back and switching points preserve it.
  const linked = p.pack.points.filter((item) => pointMetrics(p.pack, item.source).length > 0);
  const first = linked[0] ?? p.pack.points[0];
  const n = signal(p.rows[0]?.point ?? p.pack.points.indexOf(first) + 1);
  const point = () => p.pack.points[n() - 1];
  const revision = () => p.rows.find((r) => r.point === n());
  const personal = () => {
    const r = revision();
    return r?.kind === "personal" ? r : undefined;
  };
  const source = () => p.pack.sources[point().source - 1];
  const columns = () => pointMetrics(p.pack, point().source);
  const uses = (column: string) => {
    const r = revision();
    return r?.kind === "metric" && r.column === column;
  };
  const pending = () => p.rows.find(incompleteRevision);
  const status = () => {
    if (pending()) return "请补全要点 " + pending()!.point + " 的标题和说明";
    if (p.rows.length) return "已修订 " + p.rows.length + " 项 · 只影响这篇笔记";
    if (linked.length) return linked.length + " 个要点引用了表格，请核对各列";
    return "对照原文，保留自己的解释";
  };
  function update(value?: PointRevision) {
    const rows = p.rows.filter((r) => r.point !== n());
    if (value) rows.push(value);
    p.change(rows.sort((a, b) => a.point - b.point));
  }
  return (
    <View style={{ gap: 7 }}>
      <View style={{ ...rail, gap: 8, flexWrap: "wrap" }}>
        <Tool compact label={open() ? "收起要点" : "核对和修订要点"} disabled={p.disabled}
          icon={open() ? "chevron-up" : "chevron-down"} onPress={() => {
            if (!open() && pending()) n.set(pending()!.point);
            open.set(!open());
          }} />
        <Text style={{ ...small(), flex: 1, color: pending() ? t.dangerText : t.secondary }}>{status()}</Text>
      </View>
      <If when={open()}>
        <View style={{ padding: 12, backgroundColor: t.paper, borderRadius: 10, gap: 9 }}>
          <Text style={small()}>选编号对照原文。修订内容随笔记保存，学习包保留模型原稿。</Text>
          <View style={{ ...rail, flexWrap: "wrap", gap: 6 }}>
            <Each of={p.pack.points} key={(item) => item.label}>
              {(_, i) => (
                <Tool compact label={String(i() + 1) + (p.rows.some((r) => r.point === i() + 1) ? " ✓" : "")}
                  name={"核对要点 " + (i() + 1)} testID={"note-point-" + (i() + 1)}
                  disabled={p.disabled} selected={n() === i() + 1} onPress={() => n.set(i() + 1)} />
              )}
            </Each>
          </View>
          <View selectable style={{ gap: 4 }}>
            <Text style={{ ...ui.section, fontSize: 15 }}>{n() + ". " + point().label}</Text>
            <Text style={{ ...small(), color: t.ink, fontSize: 14, lineHeight: 22 }}>{point().detail}</Text>
          </View>
          <View selectable style={{ borderLeftWidth: 3, borderColor: t.mistBlueBorder, paddingLeft: 9, gap: 3 }}>
            <Text style={{ ...small(), color: t.mistBlueText }}>{"来源 " + point().source + " · " + source().title}</Text>
            <Text style={{ ...small(), color: t.ink }}>{point().quote}</Text>
          </View>
          <Each of={columns()} key={(m) => m.column}>
            {(m) => (
              <View style={{ ...rail, gap: 8, backgroundColor: t.paperSubtle, borderRadius: 8, padding: 8 }}>
                <View style={{ gap: 3, flex: 1 }}>
                  <Text style={{ ...small(), fontWeight: 600 }}>{m().column + "　" + m().chart.title}</Text>
                  <Text style={{ ...small(), ...tabularNums, color: t.ink }}>{maximumLabel(m().chart)}</Text>
                </View>
                <If when={!personal()}>
                  <Tool compact kind="subtle" disabled={p.disabled} name={"使用 " + m().column + " 列核算结果"}
                    selected={uses(m().column)}
                    label={uses(m().column) ? "已采用" : "用此列"}
                    onPress={() => update({ kind: "metric", point: n(), column: m().column })} />
                </If>
              </View>
            )}
          </Each>
          <If when={!!columns().length && !personal()}>
            <Text style={small()}>选「用此列」可把当前要点的标题和说明换成这列的名称及本机核算结果。</Text>
          </If>
          <If when={!!personal()}>
            <Input value={personal()?.label ?? ""} readonly={p.disabled} accessibilityLabel="修订后的要点标题"
              style={entry()} maxLength={90} focusStyle={toolFocus()} testID="note-point-label"
              onCompositionChange={(e) => p.composing(e.composing)}
              onChange={(e) => { if (personal()) update({ ...personal()!, label: e.value }); }} />
            <Input multiline value={personal()?.detail ?? ""} readonly={p.disabled} accessibilityLabel="修订后的要点说明"
              style={{ ...entry(), height: 114 }} maxLength={1000} focusStyle={toolFocus()} testID="note-point-detail"
              onCompositionChange={(e) => p.composing(e.composing)}
              onChange={(e) => { if (personal()) update({ ...personal()!, detail: e.value }); }} />
            <Text style={small()}>用纯文本写下自己的解释，保存后标为「我的修订」。可以从本次选段中重新选出处。</Text>
            <NoteEvidence pack={p.pack} source={personal()?.source ?? point().source} disabled={p.disabled}
              choose={(source) => { if (personal()) update({ ...personal()!, source: source === point().source ? undefined : source }); }} />
          </If>
          <View style={{ ...rail, flexWrap: "wrap" }}>
            <If when={!personal()}>
              <Tool compact kind="quiet" label="自己修订" disabled={p.disabled}
                onPress={() => update({ kind: "personal", point: n(), label: point().label, detail: point().detail })} />
            </If>
            <If when={!!revision()}>
              <Tool compact label="恢复原稿" disabled={p.disabled} onPress={() => update()} />
            </If>
          </View>
        </View>
      </If>
    </View>
  );
}
