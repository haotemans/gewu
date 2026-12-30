import { Scroll, Text, View, signal, type InputRef } from "nsh";
import { Accordion, AccordionHeader, AccordionItem, AccordionPanel, AccordionTrigger, Button as BaseButton, Checkbox, Input, Toggle } from "nsh/base";
import { CheckMark, Tool, toolFocus } from "./ReaderControls";
import type { AgentReference } from "./agentBoard";
import { Icon } from "./Art";
import { NoteRevisions, incompleteRevision } from "./NoteRevisions";
import { taskCountNotice } from "./StudyInfo";
import { TaskRevisions, incompleteTask } from "./TaskRevisions";
import { ReadingText } from "./IndexedReader";
import { MarkdownTools, toggleMarkdownTask } from "./MarkdownTools";
import {
  api, type Doc, type PointRevision, type ReadingGuide, type ReadingNotePlan, type ReadingNotePreview, type ReadingSource, type StudyPack, type TaskRevision,
} from "./sdk";
import { tabularNums, tokens as t, ui } from "./theme";

export type WritingSeed = {
  doc: Doc; label: string; pack?: StudyPack; studyLabels?: string[]; metric?: string; reference?: AgentReference; equations?: string; source?: ReadingSource; guide?: ReadingGuide; selected?: boolean; checked?: number[];
};
type Confirm = { request: string; plan: ReadingNotePlan; preview: ReadingNotePreview };
const row = { flexDirection: "row", alignItems: "center", gap: 8 } as const;
const heading = () => ({ fontSize: 15, fontWeight: 650, color: t.ink } as const);
const small = () => ({ color: t.secondary, fontSize: 12.5, lineHeight: 19 });
const field = () => ({
  borderWidth: 1, borderColor: t.borderStrong, borderRadius: 10, padding: 12,
  fontSize: 15, color: t.ink, backgroundColor: t.paper,
} as const);

function Reference(p: { value: AgentReference }) {
  const open = signal<string[]>([]);
  return (
    <View style={{ borderLeftWidth: 3, borderColor: t.mistBlueBorder, paddingLeft: 10, gap: 4 }}>
      <Accordion value={open()} onChange={(e) => open.set(e.value)}>
        <AccordionItem value="answer">
          <AccordionHeader>
            <AccordionTrigger accessibilityLabel="展开或收起 Agent 回答" style={{ ...row, minHeight: 32, borderRadius: 6, paddingHorizontal: 4 }}
              hoverStyle={{ backgroundColor: t.paperSubtle }} focusVisibleStyle={toolFocus()}>
              <Text style={{ ...small(), flex: 1, fontWeight: 600 }}>Agent 回答 · 供写作时参考</Text>
              <Text style={{ ...small(), color: t.mistBlueText }}>{open().length ? "收起" : "展开全文"}</Text>
              <Icon name={open().length ? "chevron-up" : "chevron-down"} size={14} color={t.secondary} />
            </AccordionTrigger>
          </AccordionHeader>
          <AccordionPanel reveal accessibilityLabel="Agent 完整回答">
            <Scroll style={{ maxHeight: 245 }}>
              <ReadingText compact text={p.value.text} />
            </Scroll>
          </AccordionPanel>
        </AccordionItem>
      </Accordion>
      <If when={!open().length}>
        <Text style={{ ...small(), color: t.ink, numberOfLines: 3, paddingHorizontal: 4, fontSize: 14, lineHeight: 22 }}>
          {p.value.focus || p.value.text.trim().slice(0,240)}
        </Text>
      </If>
    </View>
  );
}

function Option(p: { text: string; checked: boolean; disabled: boolean; toggle: () => void }) {
  return (
    <Checkbox checked={p.checked} disabled={p.disabled} accessibilityLabel={p.text} onChange={p.toggle}
      style={{ ...row, paddingVertical: 6, borderRadius: 6 }} focusVisibleStyle={toolFocus()} hoverStyle={{ backgroundColor: t.hover }}>
      <CheckMark on={p.checked} />
      <Text style={{ ...small(), fontSize: 14, color: t.ink, flex: 1 }}>{p.text}</Text>
    </Checkbox>
  );
}

function ExtraReferences(p: {
  rows: { source: StudyPack["sources"][number]; n: number }[];
  labels?: string[];
  chosen: number[];
  disabled: boolean;
  toggle: (n: number) => void;
}) {
  const expanded = signal(false);
  const full = signal(0);
  const name = (r: (typeof p.rows)[number]) => "来源 " + r.n + " · " + (p.labels?.[r.n - 1] ?? r.source.title);
  return (
    <View style={{ gap: 7 }}>
      <View style={row}>
        <Tool
          compact
          label={expanded() ? "收起补充出处" : "补充出处"}
          icon={expanded() ? "chevron-up" : "quote"}
          disabled={p.disabled}
          onPress={() => expanded.set(!expanded())}
        />
        <Text style={{ ...small(), ...tabularNums, flex: 1 }}>
          {p.chosen.length ? "已补充 " + p.chosen.length + " / 4 段" : "从尚未引用的选段中选取"}
        </Text>
      </View>
      <If when={expanded()}>
        <Text style={small()}>选择支持你个人判断的原文，最多 4 段。在笔记中标为「我的补充」。</Text>
        <Scroll style={{ maxHeight: 212, backgroundColor: t.paper, borderRadius: 9 }}>
          <Each of={p.rows} key={(r) => r.n}>
            {(r) => (
              <View style={{ borderBottomWidth: 1, borderColor: t.hairline }}>
                <View style={{ ...row, paddingRight: 7 }}>
                  <Checkbox
                    accessibilityLabel={"补充" + name(r())}
                    checked={p.chosen.includes(r().n)}
                    testID={"note-extra-" + r().n}
                    disabled={p.disabled || (!p.chosen.includes(r().n) && p.chosen.length >= 4)}
                    focusVisibleStyle={toolFocus()}
                    hoverStyle={{ backgroundColor: t.hover }}
                    onChange={() => p.toggle(r().n)}
                    style={{ ...row, padding: 10, flex: 1 }}
                    disabledStyle={{ opacity: 0.55 }}
                  >
                    <CheckMark on={p.chosen.includes(r().n)} />
                    <View style={{ gap: 3, flex: 1 }}>
                      <Text style={{ ...small(), color: t.mistBlueText, fontWeight: 600, numberOfLines: 2 }}>
                        {name(r())}
                      </Text>
                      <If when={full() !== r().n}>
                        <Text style={{ ...small(), color: t.ink, numberOfLines: 2 }}>
                          {r().source.quote.trim().replace(/\s+/g, " ")}
                        </Text>
                      </If>
                    </View>
                  </Checkbox>
                  <Tool
                    compact
                    name={(full() === r().n ? "收起" : "展开") + "完整选段 " + r().n}
                    testID={"note-read-" + r().n}
                    icon={full() === r().n ? "chevron-up" : "chevron-down"}
                    onPress={() => full.set(full() === r().n ? 0 : r().n)}
                  />
                </View>
                <If when={full() === r().n}>
                  <View selectable style={{ paddingHorizontal: 12, paddingBottom: 10 }}>
                    <Text style={{ ...small(), color: t.ink }}>{r().source.quote}</Text>
                  </View>
                </If>
              </View>
            )}
          </Each>
        </Scroll>
      </If>
    </View>
  );
}

function Button(p: { text: string; primary?: boolean; disabled: boolean; action: () => void }) {
  return (
    <BaseButton focusVisibleStyle={toolFocus()} activeStyle={{ opacity: 0.72 }} disabled={p.disabled} disabledStyle={{ opacity: 0.45 }} onPress={p.action}
      style={{ ...row, justifyContent: "center", minHeight: 38, paddingHorizontal: 12, borderRadius: ui.radius,
        backgroundColor: p.primary ? t.ink : t.paperSubtle }} hoverStyle={{ opacity: 0.84 }}>
      <Text style={{ fontSize: 14, color: p.primary ? t.paper : t.ink, fontWeight: 600 }}>{p.text}</Text>
    </BaseButton>
  );
}

export function ReadingNotes(p: {
  seed: WritingSeed; notes: Doc[]; busy: boolean; close: () => void; refresh: () => Promise<void>;
  task: (fn: () => Promise<void>) => Promise<void>; open: (d: Doc) => void;
}) {
  const { doc, source, guide, label, pack } = p.seed;
  const answers = signal(!!pack?.questions.some((q) => q.last));
  const metric = pack?.metrics?.find((m) => !m.primary && m.column === p.seed.metric);
  const compare = signal(!!metric);
  const revisions = signal<PointRevision[]>([]);
  const taskRevisions = signal<TaskRevision[]>([]);
  const protectedNotes = new Set(pack?.sources.map((s) => s.id));
  const automatic = () =>
    new Set(
      pack
        ? [
            ...pack.points.map((point, i) => {
              const r = revisions().find((edit) => edit.point === i + 1);
              return r?.kind === "personal" ? r.source ?? point.source : point.source;
            }),
            ...(pack.chart?.items ?? []).map((item) => item.source),
            ...(compare() ? (metric?.chart.items ?? []).map((item) => item.source) : []),
          ]
        : []
    );
  // A personal source or worksheet can temporarily cover a supplement.
  // Hide the duplicate from the plan while preserving the user's choice on undo.
  const extras = signal<number[]>([]);
  const chosen = () => {
    const included = automatic();
    return extras().filter((n) => !included.has(n));
  };
  const docIds = (refs: number[]) => new Set(refs.map((n) => pack!.sources[n - 1].id));
  const used = () => docIds([...automatic(), ...chosen()]);
  const available = () => {
    const included = automatic(),
      files = docIds([...included]);
    // Put excerpts from as-yet uncited files first.
    return (pack?.sources ?? [])
      .map((source, i) => ({ source, n: i + 1 }))
      .filter((r) => !included.has(r.n))
      .sort((a, b) => Number(files.has(a.source.id)) - Number(files.has(b.source.id)));
  };
  function chooseExtra(n: number) {
    const items = extras();
    if (items.includes(n)) extras.set(items.filter((i) => i !== n));
    else if (chosen().length < 4 && !automatic().has(n)) extras.set([...items, n]);
  }

  const target = signal<Doc | undefined>(undefined), choosing = signal(false), filter = signal("");
  const initialTitle = Array.from(pack?.title ?? guide?.title ?? doc.title).slice(0, 100).join("") + " · 阅读笔记";
  const name = signal(initialTitle), memo = signal(""), linked = signal(!!source);
  const include = signal(!!p.seed.selected);
  const tasks = signal(guide?.layout === "checklist");
  const points = signal(guide?.points.map((_, i) => i) ?? []);
  const completed = () => (p.seed.checked ?? []).filter((i) => points().includes(i));
  const confirm = signal<Confirm | undefined>(undefined), saved = signal<Doc | undefined>(undefined);
  const notice = signal(""), discarding = signal(false);
  const live = signal(false), editing = signal(false);
  let editor: InputRef | undefined, selection: { start: number; end: number } | undefined;
  let composing = false;
  const candidates = () => p.notes.filter((d) => d.kind === "note" && (pack ? !protectedNotes.has(d.id) : d.id !== doc.id) && d.book === doc.book);
  const targets = () => candidates().filter((d) => d.title.toLowerCase().includes(filter().trim().toLowerCase()));
  const stale = () => !!target() && !candidates().some((d) => d.id === target()?.id && d.rev === target()?.rev);
  const canWrite = () => chosen().length <= 4 && !revisions().some(incompleteRevision) &&
    !taskRevisions().some(incompleteTask) && !!(pack || memo().trim() || (linked() && (include() || points().length))) && !!(target() || name().trim());
  const compositionNotice = () => notice.set("请先确认正在输入的文字。");
  const characters = () => Array.from(memo()).length;
  function markTask(index: number, checked: boolean) {
    if (p.busy || confirm() || !live()) return;
    if (composing) return compositionNotice();
    const next = toggleMarkdownTask(memo(),index,checked);
    if (next === undefined) {
      notice.set("无法定位清单项，请在正文中修改。");
      return;
    }
    // Changing the one check mark leaves the editor selection valid.
    const at = selection;
    memo.set(next);
    if (at) editor?.setSelection(at.start,at.end);
    notice.set("");
  }
  function insert(text?: string, checklist=false) {
    if (!text || !editor || p.busy) return;
    if (composing) return compositionNotice();
    const at = Math.max(selection?.start ?? memo().length, selection?.end ?? memo().length);
    const before = memo().slice(0,at), after = memo().slice(at);
    if (checklist) {
      text = (before && !before.endsWith("\n") ? "\n\n" : "") + text +
        (after && !after.startsWith("\n") ? "\n\n" : "");
    } else if ((!before || before.endsWith("\n")) && (!after || after.startsWith("\n"))) {
      // An equation on its own line is much more legible in display mode.
      text = text.split("\n\n").map((eq) => "$$\n" + eq.slice(1,-1) + "\n$$").join("\n\n");
    }
    if (memo().length + text.length > 32000) {
      notice.set("正文过长，请先缩短笔记。");
      return;
    }
    editor.focus();
    editor.setSelection(at,at);
    editor.insertText(text);
    editor.setSelection(at+text.length,at+text.length);
  }
  function close() {
    if (p.busy) return;
    if (composing) return compositionNotice();
    if (!saved() && (memo() || name() !== initialTitle || chosen().length || revisions().length || taskRevisions().length || confirm())) discarding.set(true);
    else p.close();
  }
  function preview() {
    if (composing) return compositionNotice();
    if (!canWrite() || stale()) return;
    const indices = linked() ? points() : [];
    const plan: ReadingNotePlan = {
      book: doc.book, title: target() ? "" : name().trim(), memo: memo(),
      pack: pack ? { id:pack.id,revision:pack.revision,answers:answers(),metric:compare() ? metric?.column : undefined,
        supplement: chosen().length ? chosen() : undefined,
        revisions: revisions().length ? revisions() : undefined,
        task_revisions: taskRevisions().length ? taskRevisions() : undefined } : undefined,
      source: linked() ? source : undefined, include_quote: linked() && include(),
      target: target() ? { id: target()!.id, rev: target()!.rev } : undefined,
      guide: indices.length ? guide?.id : undefined, points: indices, tasks: !!indices.length && tasks(),
      checked: indices.length && tasks() ? completed() : undefined,
    };
    void p.task(async () => {
      notice.set("");
      const request = crypto.randomUUID();
      const value = await api.previewReadingNote(request, plan);
      confirm.set({ request, plan, preview: value });
    });
  }
  function save() {
    const c = confirm();
    if (!c || saved() || stale()) return;
    void p.task(async () => {
      const result = await api.saveReadingNote(c.request, c.plan, c.preview.approval_digest);
      saved.set({ ...result, title: c.preview.title, kind: "note" });
      await p.refresh();
    });
  }
  return (
    <View style={{ flex: 1 }} testID="reading-notes">
      <View style={ui.panelHeader}>
        <Icon name="square-pen" size={18} color={t.mistBlueText} />
        <Text style={{ ...heading(), flex: 1 }}>{saved() ? "笔记已保存" : confirm() ? "保存预览" : "写笔记"}</Text>
        <Tool name="关闭随读笔记" icon="x" onPress={close} disabled={p.busy} />
      </View>
      <If when={discarding()}>
        <View style={{ padding: 12, gap: 8, backgroundColor: t.dangerBg }}>
          <Text style={{ ...small(), color: t.dangerText }}>还有未保存的内容，关闭后将丢失。</Text>
          <View style={row}>
            <Button text="继续写" action={() => discarding.set(false)} disabled={p.busy} />
            <Button text="放弃这次笔记" action={p.close} disabled={p.busy} />
          </View>
        </View>
      </If>
      <Scroll style={{ flex: 1 }}>
        <View style={{ padding: 18, gap: 14 }}>
          <If when={!!saved()}>
            <Text style={{ ...heading(), fontSize: 20 }}>{saved()?.title}</Text>
            <Text style={small()}>{"版本 " + saved()?.rev + " · 已保存到当前笔记本。"}</Text>
            <Button primary text="打开已保存的笔记" action={() => p.open(saved()!)} disabled={p.busy} />
            <Button text="继续阅读" action={p.close} disabled={p.busy} />
          </If>
          <If when={!saved() && !confirm()}>
            <View style={row}>
              <Text style={{ ...heading(), flex: 1 }}>{target() ? "追加到已有笔记" : "新建笔记"}</Text>
              <If when={!!candidates().length || !!target()}>
                <Button text={choosing() ? "收起" : "选择保存位置"} disabled={p.busy}
                  action={() => choosing.set(!choosing())} />
              </If>
            </View>
            <If when={choosing()}>
              <View style={{ gap: 6 }}>
                <Button text="新建一篇笔记" action={() => { target.set(undefined); choosing.set(false); }} disabled={p.busy} />
                <Input value={filter()} onChange={(e) => filter.set(e.value)} placeholder="查找本册其他笔记" style={field()} />
                <Scroll style={{ maxHeight: 174 }}>
                  <View style={{ gap: 4 }}>
                    <Each of={targets().slice(0, 60)} key={(d) => d.id}>
                      {(d) => (
                        <BaseButton focusVisibleStyle={toolFocus()} disabled={p.busy} style={{ ...row, padding: 9, borderRadius: 8 }}
                          hoverStyle={{ backgroundColor: t.mistBlueSoft }}
                          onPress={() => { target.set(d()); choosing.set(false); }}>
                          <Text style={{ ...small(), flex: 1, numberOfLines: 1, color: t.ink }}>{d().title}</Text>
                          <Text style={small()}>{"版本 " + d().rev + " · " + d().id.slice(0, 6)}</Text>
                        </BaseButton>
                      )}
                    </Each>
                  </View>
                </Scroll>
              </View>
            </If>
            <If when={!!target()} else={
              <Input testID="reading-note-title" accessibilityLabel="笔记标题"
                style={{ ...field(), minHeight: 42, fontSize: 16, fontWeight: 600 }} focusStyle={toolFocus()} value={name()} readonly={p.busy} placeholder="笔记标题"
                onChange={(e) => name.set(e.value)} onCompositionChange={(e) => { composing = e.composing; }} />
            }>
              <Text style={{ ...heading(), color: t.mistBlueText }}>{target()?.title + " · 版本 " + target()?.rev}</Text>
            </If>
            <If when={!!pack}>
              <View style={{gap:7,padding:13,borderRadius:12,backgroundColor:t.mistBlueSoft}}>
                <Text style={{...heading(),color:t.mistBlueText}}>{pack?.title}</Text>
                <Text style={{...small(),color:t.ink}}>
                  {pack?.points.length+" 个要点"+(pack?.chart?" · 图表数据":"")+" · "+pack?.checked.length+"/"+pack?.checklist.length+
                    " 项完成 · "+pack?.questions.filter((q) => q.state!=="rejected").length+" 道题 · "+used().size+" 份来源"}
                </Text>
                <Text style={small()}>保存当前内容和勾选状态。笔记中的链接可重新打开交互版，后续进度独立保留。</Text>
                <If when={!!pack && !!taskCountNotice(pack)}>
                  <Text style={{ ...small(), color: t.creamText }}>
                    {taskCountNotice(pack!) + "笔记将保留全部条目，可在下方核对和修订。"}
                  </Text>
                </If>
                <If when={!!metric}>
                  <Option checked={compare()} disabled={p.busy} text={(pack?.chart ? "附上同表对照 · " : "附上本地原表 · ") + metric?.chart.title}
                    toggle={() => compare.set(!compare())}/>
                </If>
                <If when={!!pack?.chart?.bounds && !pack?.local}>
                  <Text style={small()}>保存图中数值和本机核算结果，模型原摘要保留在「生成详情」中。</Text>
                </If>
                <If when={!!pack && !pack.local}>
                  <NoteRevisions pack={pack!} disabled={p.busy} rows={revisions()}
                    change={(rows) => revisions.set(rows)} composing={(active) => { composing = active; }} />
                  <If when={!!pack?.checklist.length}>
                    <TaskRevisions pack={pack!} disabled={p.busy} rows={taskRevisions()} pointEdits={revisions()}
                      change={(rows) => taskRevisions.set(rows)} composing={(active) => { composing = active; }} />
                  </If>
                </If>
                <If when={available().length > 0}>
                  <ExtraReferences rows={available()} labels={p.seed.studyLabels} chosen={chosen()} toggle={chooseExtra} disabled={p.busy} />
                </If>
                <If when={pack?.questions.some((q) => !!q.last)}>
                  <Option checked={answers()} disabled={p.busy} text="附上已答题目的答案与解析" toggle={() => answers.set(!answers())}/>
                </If>
              </View>
            </If>
            <If when={!!p.seed.reference}>
              <Reference value={p.seed.reference!} />
            </If>
            <View style={{ borderRadius: 10, borderWidth: 1, overflow: "hidden",
              borderColor: editing() ? t.mistBlueText : t.hairline, boxShadow: editing() ? t.focusHalo : undefined }}>
              <View style={{ paddingHorizontal: 7, paddingTop: 4, borderBottomWidth: 1, borderColor: t.divider, backgroundColor: t.paperSubtle }}>
                <MarkdownTools text={memo()} editor={() => editor} selection={() => selection} disabled={p.busy}
                  composing={() => composing} onComposing={compositionNotice} />
              </View>
              <Input multiline ref={editor} testID="reading-note-memo" maxLength={32000} accessibilityLabel="我的笔记正文"
                placeholder={pack ? "可选，补充自己的思考或复习计划。" : "写下自己的理解、推导或待办，支持 Markdown 和公式。"}
                style={{ height: pack ? 104 : 214, lineHeight: 26, fontSize: 15, padding: 13, color: t.ink }}
                value={memo()} readonly={p.busy}
                onFocus={() => editing.set(true)} onBlur={() => editing.set(false)}
                onSelectionChange={(e) => { selection = { start: e.start, end: e.end }; }}
                onCompositionChange={(e) => { composing = e.composing; }}
                onChange={(e) => { memo.set(e.value); notice.set(""); }} />
              <View style={{ ...row, paddingHorizontal: 9, paddingVertical: 5, borderTopWidth: 1, borderColor: t.divider }}>
                <Text style={{ ...ui.caption, ...tabularNums, flex: 1, numberOfLines: 1 }}>
                  {"正文 " + characters() + " 字"}
                </Text>
                <Toggle pressed={live()} accessibilityLabel="实时预览正文" disabled={p.busy}
                  onChange={() => { if (composing) compositionNotice(); else live.set(!live()); }}
                  focusVisibleStyle={toolFocus()} pressedStyle={{ backgroundColor: t.mistBlueSoft }}
                  hoverStyle={{ backgroundColor: t.hover }} activeStyle={{ opacity: 0.72 }}
                  style={{ ...row, minHeight: 30, borderRadius: 7, gap: 6, paddingHorizontal: 8 }}>
                  <Icon name="book-open" size={14} color={live() ? t.mistBlueText : t.secondary} />
                  <Text style={{ ...ui.caption, fontWeight: 600, color: live() ? t.mistBlueText : t.secondary }}>实时预览</Text>
                </Toggle>
              </View>
              <If when={live()}>
                <View testID="note-live-preview" style={{ borderTopWidth: 1, borderColor: t.divider,
                  paddingHorizontal: 14, paddingVertical: 12, gap: 8 }}>
                  <Text style={{ ...ui.caption, fontWeight: 600, color: t.mistBlueText }}>正文排版</Text>
                  <If when={!!memo().trim()} else={<Text style={small()}>输入文字后，可在这里检查公式、标题和列表。</Text>}>
                    <Scroll style={{ maxHeight: 240 }}>
                      <ReadingText compact text={memo()} task={markTask} />
                    </Scroll>
                  </If>
                </View>
              </If>
            </View>
            <If when={!!p.seed.reference?.checks}>
              <View style={row}>
                <Text style={{ ...small(), flex: 1 }}>插入全部要点标题，保留勾选状态</Text>
                <Tool label="插入复习清单" kind="subtle" icon="list-checks" onPress={() => insert(p.seed.reference?.checks,true)} disabled={p.busy} />
              </View>
            </If>
            <If when={!!p.seed.equations}>
              <View style={row}>
                <Text style={{ ...small(), flex: 1 }}>在光标处插入可编辑的公式</Text>
                <Tool label="插入原文公式" kind="subtle" onPress={() => insert(p.seed.equations)} disabled={p.busy} />
              </View>
            </If>
            <If when={!!source}>
              <View style={{ padding: 12, gap: 5, borderRadius: 12, backgroundColor: t.paperSubtle }}>
                <Text style={{ ...small(), fontWeight: 600, color: t.mistBlueText }}>{doc.title + " · " + label}</Text>
                <Option checked={linked()} text="保留返回原文的链接" disabled={p.busy} toggle={() => linked.set(!linked())} />
                <If when={linked()}>
                  <Option text="附上原文摘录" checked={include()} disabled={p.busy} toggle={() => include.set(!include())} />
                  <If when={include()}>
                    <Text style={{ ...small(), numberOfLines: 3 }}>{source?.quote}</Text>
                  </If>
                  <If when={!!guide}>
                    <Text style={{ ...small(), fontWeight: 600 }}>{guide?.local ? "选择摘录" : "选择要保留的 AI 要点"}</Text>
                    <Each of={guide?.points ?? []} key={(point) => point.label}>
                      {(point, i) => (
                        <Option text={point().label} checked={points().includes(i())} disabled={p.busy}
                          toggle={() => points.set(points().includes(i())
                            ? points().filter((it) => it !== i()) : [...points(), i()].sort((a, b) => a - b))} />
                      )}
                    </Each>
                    <If when={!!points().length}>
                      <Option text="把要点保存为可勾选的任务" checked={tasks()} disabled={p.busy} toggle={() => tasks.set(!tasks())} />
                      <If when={tasks() && !!completed().length}>
                        <Text style={small()}>{"其中 " + completed().length + " 项已勾选，保存时会保留完成状态。"}</Text>
                      </If>
                    </If>
                  </If>
                </If>
              </View>
            </If>
            <Text style={small()}>仅保存在本地，确认前内容只在当前窗口中保留。</Text>
          </If>
          <If when={!!confirm() && !saved()}>
            <Text style={{ ...heading(), fontSize: 20 }}>{confirm()?.preview.title}</Text>
            <Text style={small()}>{target() ? "以下内容将追加到现有正文末尾。" : "以下内容将保存为新笔记。"}</Text>
            <ReadingText text={confirm()?.preview.markdown ?? ""} />
          </If>
        </View>
      </Scroll>
      <If when={!saved()}>
        <View style={{ padding: 15, gap: 8, borderTopWidth: 1, borderColor: t.divider }}>
          <If when={chosen().length > 4}>
            <Text style={{ ...small(), color: t.dangerText }}>恢复的补充出处超过 4 段，请在「补充出处」中取消多余选段。</Text>
          </If>
          <If when={stale() || !!notice()}>
            <Text style={{ ...small(), color: t.dangerText }}>
              {stale() ? "目标笔记已改变，请重新选择保存位置。你的输入仍在。" : notice()}
            </Text>
          </If>
          <If when={!!confirm()} else={
            <Button primary text="预览笔记" disabled={p.busy || !canWrite() || stale()} action={preview} />
          }>
            <View style={{ ...row, justifyContent: "flex-end" }}>
              <Button text="返回编辑" action={() => confirm.set(undefined)} disabled={p.busy} />
              <Button primary text={target() ? "确认追加" : "确认保存笔记"} action={save} disabled={p.busy || stale()} />
            </View>
          </If>
        </View>
      </If>
    </View>
  );
}
