import { token, cleanup, signal, Scroll, Text, View, type ScrollRef } from "nsh";
import { Button, Checkbox, Input, Toolbar } from "nsh/base";
import { Icon } from "./Art";
import { agentBoard, agentChecks, diagramGoal, diagramFormat, type AgentReference } from "./agentBoard";
import { GuideVisuals } from "./GuideVisuals";
import { AgentSources, sourceClips, type AgentSeed, type Clip } from "./AgentSources";
import { elapsed, requestedColumn } from "./StudyInfo";
import { StudyIntake, studyGoal, workGoal, workInstructions } from "./StudyIntake";
import { StudyPackView } from "./StudyPackView";
import { ReadingText } from "./IndexedReader";
import { CheckMark, Meter, Tool, toolFocus, rail } from "./ReaderControls";
import { ResearchPublication } from "./ResearchPublication";
import { api, query, type AgentPreview, type AgentStatus, type AgentSummary, type Doc, type Draft, type ReadingSource, type ResearchReceipt, type StudyPack, type StudyItem } from "./sdk";
import { officeOrder, tabLabel } from "./office";
import { partLabel } from "./passages";
import { tabularNums, tokens as t, ui } from "./theme";

export const objectives = [
  { label: "交互学习包", icon: "sparkles", value: studyGoal },
  { label: "考点辨析", icon: "graduation-cap", value: "请用中文梳理选文的核心考点，对照易混概念，给出一道自测题和解析。标明依据和不确定之处。" },
  { label: "工作待办", icon: "clock", value: workGoal },
  { label: "图解清单", icon: "network", value: diagramGoal },
  { label: "交叉核对", icon: "layers", value: "请逐项对照这些材料的事实、数据与结论。列出一致之处、矛盾和仍需核实的问题，并标明各自来源。" },
  { label: "整理提纲", icon: "list-checks", value: "请用中文将资料整理成有层次的大纲，列出关键依据和待办事项。只采用原文明确给出的时间和责任人。" },
];
const stages = [
  { id: "planner", name: "规划", icon: "network" }, { id: "researcher", name: "查证", icon: "search" },
  { id: "tutor", name: "讲解", icon: "book-open" }, { id: "reviewer", name: "复核", icon: "circle-check" },
];
const labels = { queued: "等待启动", running: "执行中", done: "已完成", cancelled: "已停止", failed: "未完成" };
const title = () => ({ color: t.ink, fontSize: 16, fontWeight: 650 } as const);
const small = () => ({ color: t.secondary, fontSize: 12.5, lineHeight: 19 });
const group = () => ({ gap: 10, padding: 14, borderColor: t.borderSubtle, borderWidth: 1, borderRadius: 12 } as const);
type Answer = { question: string; response: string; sources: ReadingSource[]; board?: ReturnType<typeof agentBoard> };
export const activeRun = (run?: AgentSummary) => run?.state === "queued" || run?.state === "running";

function localTime(unix: number) {
  const d = new Date(unix * 1000);
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, "0")).join(":");
}

function Timeline(p: { run?: AgentStatus }) {
  const status = (id: string) => {
    const last = p.run?.steps.find((s) => s.step === id)?.state;
    // A stopped stream can leave a final journal entry marked running.
    return last === "running" && !activeRun(p.run) ? "interrupted" : last;
  };
  const done = () => p.run?.steps.filter((s) => s.state === "done").length ?? 0;
  const stage = () => stages.filter((s) => status(s.id) === "running").map((s) => s.name).join("、");
  return (
    <View style={{ ...group(), gap: 14, backgroundColor: t.paperSubtle }}>
      <View style={rail}>
        <Text style={{ ...title(), fontSize: 14, flex: 1 }}>
          {p.run ? (stage() ? "正在" + stage() : labels[p.run.state]) : "四步核对资料"}
        </Text>
        <Text style={{ ...small(), ...tabularNums }}>{p.run ? done() + " / 4 步" : "最多 4 次模型调用"}</Text>
      </View>
      <View style={{ ...rail, justifyContent: "space-between" }}>
        <Each of={stages} key={(s) => s.id}>
          {(s, i) => (
            <>
              <If when={i() !== 0}><View style={{ flex: 1, backgroundColor: t.borderStrong, height: 1, marginBottom: 22 }} /></If>
              <View style={{ gap: 5, alignItems: "center", minWidth: 42 }}>
                <View style={{ width: 32, height: 32, borderRadius: 16, alignItems: "center", justifyContent: "center",
                  backgroundColor: status(s().id) === "done" ? token("success-soft") : status(s().id) === "running" ? t.mistBlueText : t.paper,
                  borderWidth: 1, borderColor: status(s().id) ? "transparent" : t.borderStrong }}>
                  <Icon name={status(s().id) === "done" ? "check" : s().icon} size={16}
                    color={status(s().id) === "done" ? t.emeraldText : status(s().id) === "running" ? t.paper : t.secondary} />
                </View>
                <Text style={{ fontSize: 13, fontWeight: 550, color: status(s().id) === "running" ? t.mistBlueText : t.ink }}>
                  {s().name}
                </Text>
              </View>
            </>
          )}
        </Each>
      </View>
      <If when={!!p.run} else={
        <Text style={small()}>查证与讲解会同时进行，最后由复核步骤对照原文，合成一份回答。</Text>
      }>
        <Meter label="已完成的 Agent 步骤" value={25 * done()} muted={p.run?.state === "cancelled"} />
        <If when={activeRun(p.run) && !!p.run?.created}>
          <View style={{ ...rail, flexWrap: "wrap", justifyContent: "space-between", gap: 8 }}>
            <Text style={{ ...small(), ...tabularNums }}>
              {"已用时 " + elapsed(Math.max(0, Math.floor(Date.now()/1000) - (p.run?.created ?? 0)))}
            </Text>
            <If when={!!p.run?.expires && !status("reviewer")}>
              <Text style={{ ...small(), ...tabularNums }}>
                {Date.now() >= (p.run?.expires ?? 0)*1000
                  ? "授权已到期，不再发出新请求"
                  : "后续请求须在 " + localTime(p.run?.expires ?? 0) + " 前发出"}
              </Text>
            </If>
          </View>
        </If>
      </If>
    </View>
  );
}

export function ReaderAgent(p: {
  seed: AgentSeed; visible: boolean; docs: Doc[]; model: string | null; configure?: (draft: AgentSeed) => void; close: () => void;
  returnToNote?: () => void; detachNote: () => void;
  returnToReader?: () => void; capture: () => Promise<Clip>; publish: boolean; onOpen: (receipt: ResearchReceipt) => Promise<void>;
  onLocate: (clip: Clip) => void; write: (clip: Clip, answer: AgentReference) => void;
  refresh: () => Promise<void>; offline: () => void;
  drafts: Draft[]; savePack: (pack: StudyPack, labels: string[], metric?: string) => void;
}) {
  const book = p.seed.doc.book;
  const study = signal(!!p.seed.study), selection = signal(p.seed.selection), pack = signal(p.seed.pack);
  const clips = signal<Clip[]>(p.seed.clips), question = signal(p.seed.goal || (study() ? studyGoal : objectives[1].value));
  // A work prompt uses the same editable, source-bound study workflow.
  // Only reverse a suffix inserted intact. Keep all personal edits.
  const workSuffix = "\n" + workInstructions;
  const work = () => question() === workGoal || question().endsWith(workSuffix);
  const diagram = signal(!!p.seed.diagram), checked = signal<number[]>([]);
  const prompt = () => question().trim() + (diagram() ? diagramFormat : "");
  const metric = signal<string | undefined>(undefined);
  const preview = signal<AgentPreview | undefined>(undefined), run = signal<AgentStatus | undefined>(undefined);
  const answer = signal<Answer | undefined>(undefined), recent = signal<AgentSummary[] | undefined>(undefined);
  const pending = signal(false), publishing = signal(false), notice = signal(p.seed.warning ?? "");
  const interrupted = signal(false), expired = signal(false), writingIndex = signal(0);
  const startedHere = signal(false);
  const locations = signal(new Map<string,string>());
  const selectedQuote = signal(""), completeText = signal(false), showGoal = signal(false);
  const taskText = () => {
    const text = answer()?.question ?? run()?.prompt ?? "";
    return run()?.study_pack ? text : text.split("\n\n用一行 # 总标题")[0];
  };
  const longTask = () => taskText().length > 160 || taskText().split("\n").length > 5;
  const preparing = () => !pack() && !recent() && !preview() && !run() && !publishing();
  const showFormat = signal(false), choosing = signal(false);
  const total = () => clips().reduce((n, c) => n + Array.from(c.source.quote).length, 0);
  const tooMany = () => clips().length > (study()?64:16) || total() > (selection()?.budget ?? 120000);
  const docOf = (s: ReadingSource) => p.docs.find((d) => d.id === s.id && d.book === book && d.rev === s.rev);
  const sourceLabel = (s: { id: string; rev: number; part: number }, title: string) =>
    clips().find(({source}) => source.id === s.id && source.rev === s.rev && source.part === s.part)?.label ??
    locations().get(s.id + "/" + s.part) ?? partLabel(title,s.part);
  // Study previews show the exact ordinal, title and text sent to the
  // provider. Keep the local page and revision separate from wire data.
  const previewRows = () => preview()?.payload.evidence.sources.map((s, i) => {
    const source = "n" in s ? clips()[s.n - 1]?.source : s;
    const location = source ? " · " + sourceLabel(source, s.title) : "";
    const text = "n" in s ? "本机版本 " + source?.rev + "  ·  " + Array.from(s.text).length + " 字"
      : "版本 " + s.rev + "   ·   索引 " + s.part + "   ·   " + s.id;
    return { name: (i + 1) + "  " + s.title + location, text, passage: s.text };
  }) ?? [];
  const toClip = (s: ReadingSource): Clip | undefined => {
    const doc = docOf(s);
    if (doc) return { doc, source: s, label: sourceLabel(s,doc.title) };
  };
  let closed = false, generation = 0, composing = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let scroll: ScrollRef | undefined;
  function stopPolling() {
    generation++;
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  }
  cleanup(() => { closed = true; stopPolling(); });
  function reset() {
    p.detachNote();
    stopPolling();
    run.set(undefined);
    startedHere.set(false);
    pack.set(undefined);
    metric.set(undefined);
    showFormat.set(false);
    choosing.set(false);
    publishing.set(false);
    answer.set(undefined);
    checked.set([]);
    preview.set(undefined);
    recent.set(undefined);
    interrupted.set(false);
    expired.set(false);
    writingIndex.set(0);
    selectedQuote.set("");
    completeText.set(false);
    showGoal.set(false);
    locations.set(new Map());
    notice.set("");
    scroll?.scrollTo({ y: 0 });
  }
  function act(fn: () => Promise<void>) {
    if (pending() || closed) return;
    pending.set(true);
    notice.set("");
    void fn().catch((e) => {
      if (!closed) notice.set(String(e));
    }).finally(() => { if (!closed) pending.set(false); });
  }
  function showTasks() {
    if (recent()) { reset(); return; }
    act(async () => {
      const rows = await api.agent.list(book);
      if (closed) return;
      reset();
      recent.set(rows);
    });
  }
  function configure() {
    if (composing) return notice.set("请先确认正在输入的文字。");
    p.configure?.({ ...p.seed, goal:question(), diagram:diagram(), clips:clips(), study:study(), selection:selection(), pack:undefined });
  }
  function chooseObjective(value: string) {
    if (choosing()) return;
    if (composing) return notice.set("请先确认正在输入的文字。");
    if (value === studyGoal || value === workGoal) {
      if (objectives.some((o) => o.value === question()) || !question().trim()) {
        question.set(value);
      } else if (value === workGoal && !work()) {
        if (question().length + workSuffix.length > 2000) return notice.set("请缩短问题后再添加工作待办。");
        question.set(question() + workSuffix);
      } else if (value === studyGoal && question().endsWith(workSuffix)) {
        question.set(question().slice(0, -workSuffix.length));
      }
      const current = clips()[0];
      const useDocument = !study() && !selection() && clips().length === 1 &&
        current?.selected === false && current === p.seed.clips[0];
      study.set(true);
      // From the reader use the whole indexed document only when there
      // was no text selection. Never broaden a hand-picked excerpt.
      if (useDocument) selectFiles([current.doc], () => {});
    } else {
      study.set(false);
      question.set(value);
    }
    diagram.set(value===diagramGoal);
  }
  function selectFiles(docs: Doc[], done: () => void) {
    if (composing) return notice.set("请先确认正在输入的文字。");
    act(async () => {
      const picked=await api.study.select(book,docs,question()===studyGoal?"":question().trim());
      const parts=await sourceClips(docs,picked.sources);
      if (closed) return;
      clips.set(parts);
      selection.set(picked);
      done();
    });
  }
  function locate(item: StudyItem) {
    const source=pack()?.sources[item.source-1];
    if (!source || !source.quote.includes(item.quote)) return;
    const clip=toClip({...source,quote:item.quote});
    if (clip) p.onLocate(clip);
    else notice.set("来源已更新或移出本册，请重新核对。");
  }
  function packName(number: number) {
    const s=pack()?.sources[number-1];
    return s ? s.title+" · "+sourceLabel(s,s.title) : "来源不可用";
  }
  async function present(value: StudyPack,epoch: number) {
    if (value.book!==book || closed || generation!==epoch) return;
    const parts=await sourceClips(p.docs,value.sources);
    if (closed || generation!==epoch) return;
    locations.set(new Map(parts.map((c) => [c.source.id+"/"+c.source.part,c.label])));
    metric.set(requestedColumn(value));
    pack.set(value);
    scroll?.scrollTo({y:0});
    await p.refresh();
  }
  function local() {
    act(async () => {
      const epoch=generation;
      const result=await api.study.local(book,clips().map((c) => c.source));
      await present(await api.study.get(book,result.id),epoch);
    });
  }
  function reuse() {
    const current=pack();
    if (!current) return;
    const chosen=current.sources.map(({id,rev,part,quote})=>toClip({id,rev,part,quote}));
    if (chosen.some((c) => !c)) return notice.set("来源版本不可用，请重新选择。");
    reset();
    clips.set(chosen as Clip[]);
    selection.set(undefined);
    study.set(true);
    diagram.set(false);
    question.set(current.prompt ?? studyGoal);
  }
  const structured = () => !!preview()?.response_format;
  const slow = () => preview()?.local_study_minutes === 15;
  function inspect(slowLocal = slow(), constrain = structured()) {
    if (composing) return notice.set("请先确认正在输入的文字。");
    act(async () => {
      // A format or deadline change obtains a new one-shot approval.
      // On failure, do not leave a superseded confirmation actionable.
      let shown: AgentPreview;
      try {
        shown = await api.agent.preview(book, clips().map((c) => c.source), prompt(), study(), slowLocal, constrain);
        if (constrain !== !!shown.response_format) throw Error("当前工作台无法应用此格式，请更新后重试。");
      } catch (e) {
        if (!closed && preview()) reset();
        throw e;
      }
      if (closed) return;
      stopPolling();
      expired.set(false);
      preview.set(shown);
      scroll?.scrollTo({ y: 0 });
      const windowMs = (shown.local_study_minutes ?? 5) * 60000;
      const delay = Math.max(0, Math.min(windowMs, shown.expires * 1000 - Date.now()));
      timer = setTimeout(() => { if (!closed && preview() === shown) expired.set(true); },delay);
    });
  }
  async function watch(id: string, epoch: number) {
    if (closed || generation !== epoch) return;
    try {
      const info = await api.agent.status(book, id);
      if (closed || generation !== epoch) return;
      run.set(info);
      interrupted.set(false);
      notice.set("");
      if (activeRun(info)) {
        timer = setTimeout(() => { void watch(id, epoch); }, 750);
      } else if (info.state === "done") {
        if (info.study_pack) {
          await present(await api.study.get(book,id),epoch);
          return;
        }
        const [doc, thread] = await Promise.all([
          api.get(id), query<{ id: string; context: { sources: ReadingSource[] } }[]>("thread", { id }),
        ]);
        if (closed || generation !== epoch) return;
        if (doc.book !== book || doc.archived || doc.content.kind !== "chat") throw Error("回答已移动或归档。");
        const sources = thread.find((v) => v.id === id)?.context?.sources ?? [];
        const names = new Map<string,string>();
        for (const id of new Set(sources.map((s) => s.id))) {
          const file = docOf(sources.find((s) => s.id === id)!);
          if (!file || file.kind !== "file") continue;
          for (const tab of await officeOrder(file)) names.set(id+"/"+tab.part,tabLabel(file.title,tab));
          if (closed || generation !== epoch) return;
        }
        locations.set(names);
        writingIndex.set(sources.findIndex((s) => !!docOf(s)));
        const diagram = agentBoard(doc.content.response,sources);
        if (diagram) {
          const start = diagram.points.find((point) => !!docOf(sources[point.source]));
          if (start) {
            writingIndex.set(start.source);
            selectedQuote.set(start.quote);
          }
        }
        answer.set({ question: doc.content.prompt, response: doc.content.response, sources, board:diagram });
        void p.refresh().catch(() => undefined);
      }
    } catch (e) {
      if (closed || generation !== epoch) return;
      interrupted.set(true);
      notice.set(String(e));
    }
  }
  function open(info: AgentSummary, fromEditor = false) {
    reset();
    startedHere.set(fromEditor);
    run.set({ ...info, steps: [] });
    void watch(info.id, generation);
  }
  function start() {
    const shown = preview();
    if (!shown || pending() || expired() || shown.ready === false) return;
    act(async () => {
      try {
        const queued = await api.agent.start(shown.request);
        if (!closed) open({ ...queued, prompt: shown.payload.instruction, created: 0 }, true);
      } finally {
        if (!closed && preview() === shown) {
          stopPolling();
          preview.set(undefined);
          expired.set(false);
        }
      }
    });
  }
  function cancel() {
    const id = run()?.id;
    if (!id || !activeRun(run())) return;
    act(async () => {
      stopPolling();
      try {
        const info = await api.agent.cancel(book,id);
        if (!closed) { run.set(info); interrupted.set(false); }
      } catch {
        await watch(id,generation);
      }
    });
  }
  function update() {
    const id = run()?.id;
    if (!id) return;
    stopPolling();
    void watch(id,generation);
  }
  const writingSource = () => {
    const source = answer()?.sources[writingIndex()];
    return source && toClip(selectedQuote() ? { ...source,quote:selectedQuote() } : source);
  };
  function inspectSource(index: number,quote="",reveal=true) {
    const source=answer()?.sources[index];
    if (!source || !docOf(source) || (quote && !source.quote.includes(quote))) return;
    writingIndex.set(index);
    selectedQuote.set(quote);
    if (reveal) p.onLocate(writingSource()!);
  }
  const board = () => answer()?.board;
  function write() {
    const clip = writingSource(), result = answer();
    if (!clip || !result) return;
    const focus = result.board?.points.find((point) => point.source === writingIndex() && point.quote === selectedQuote());
    p.write(clip,{
      text:result.response, focus:focus ? focus.label + "　" + focus.detail : undefined,
      checks:result.board && agentChecks(result.board.points,checked()),
    });
  }
  const sourceName = (index: number) => {
    const i = board()!.points[index].source;
    const source = answer()!.sources[i], doc = docOf(source);
    return doc ? "来源 " + (i+1) + " · " + doc.title + " · " + sourceLabel(source,doc.title) : "来源版本不可用";
  };
  return (
    <View style={{ flex: 1 }}>
      <View style={ui.panelHeader}>
        <View style={{ borderRadius: 9, width: 29, height: 29, alignItems: "center", justifyContent: "center", backgroundColor: t.mistBlueSoft }}>
          <Icon name="network" color={t.mistBlueText} size={17} />
        </View>
        <Text style={{ ...title(), flex: 1 }}>{pack() ? "交互学习包" : "Agent" + (publishing() ? " · 笔记" : recent() ? " · 任务记录" : study() ? " · 学习包" : " · 研读")}</Text>
        <Toolbar accessibilityLabel="Agent 任务" style={rail}>
          <If when={preparing() && !!p.model && !!p.configure}>
            <Tool name="更改 Agent 模型" icon="settings" disabled={pending() || choosing()} onPress={configure} />
          </If>
          <If when={!publishing()}>
            <Tool name={recent() ? "新建任务" : "任务记录"} label={recent() ? "新建任务" : "任务记录"}
              icon={recent() ? "plus" : "clock"} disabled={pending() || choosing()} onPress={showTasks} />
          </If>
          <Tool icon="x" name="关闭 Agent" disabled={pending()} onPress={p.close} />
        </Toolbar>
      </View>
      <If when={!!pack() && !!p.seed.origin}>
        <View style={{ ...rail, gap: 9, paddingHorizontal: 15, paddingVertical: 8, backgroundColor: t.mistBlueSoft }}>
          <Icon name="notebook-text" color={t.mistBlueText} size={15} />
          <Text style={{ ...small(), color: t.mistBlueText, flex: 1 }}>
            勾选和答题只更新学习包，已保存的笔记不变。
          </Text>
          <If when={!!p.returnToNote}>
            <Tool compact label="回看笔记" testID="study-origin" icon="arrow-left" disabled={pending()}
              tip={p.seed.origin?.note.title} onPress={() => p.returnToNote?.()} />
          </If>
        </View>
      </If>
      <Scroll ref={scroll} style={{ flex: 1 }}>
        <View style={{ padding: 18, gap: 16 }}>
          <If when={preparing()}>
            <If when={!study()} else={
              <View style={{gap:6}}>
                <Text style={{...title(),fontSize:20}}>从资料生成学习包</Text>
                <Text style={small()}>把原文整理成交互图解、清单和自测。选文中有可比数字时，另生成图表。</Text>
              </View>
            }><Timeline /></If>
            <If when={!!p.returnToReader}>
              <Tool icon="book-open" label="回到原文继续选段" kind="subtle" onPress={() => p.returnToReader?.()} disabled={pending()} />
              <Text style={small()}>选好后点「返回 Agent」，再点「加入当前选文」。</Text>
            </If>
            <If when={!study()}>
              <AgentSources clips={clips()} onChange={(items) => { clips.set(items); selection.set(undefined); notice.set(""); }}
                book={book} docs={p.docs} capture={p.capture} disabled={pending()} />
              <If when={clips().length>16}><Text style={{...small(),color:t.creamText}}>常规任务最多引用 16 段，请减少选段或选择交互学习包。</Text></If>
            </If>
            <View style={{ gap: 9 }}>
              <Text style={{ ...title(), fontSize: 14 }}>想让 Agent 帮你做什么？</Text>
              <Toolbar accessibilityLabel="研读目标" style={{ ...rail, flexWrap: "wrap" }}>
                <Each of={objectives} key={(item) => item.label}>
                  {(item) => <Tool label={item().label} icon={item().icon} kind="quiet"
                    selected={study() ? item().value === (work() ? workGoal : studyGoal) : diagram() ? item().value === diagramGoal : question() === item().value}
                    disabled={pending() || choosing()} onPress={() => chooseObjective(item().value)} />}
                </Each>
              </Toolbar>
              <Input testID="agent-question" multiline maxLength={2000 - (diagram() ? diagramFormat.length : 0)} value={question()} readonly={pending()}
                placeholder="输入问题或选择上面的任务" onChange={(e) => question.set(e.value)}
                onCompositionChange={(e) => { composing = e.composing; }}
                style={{ padding: 12, fontSize: 14.5, lineHeight: 23, color: t.ink, height: 112,
                  borderRadius: 11, borderWidth: 1, borderColor: t.borderStrong }} focusStyle={{ borderColor: t.mistBlue }} />
              <If when={diagram()}>
                <View style={rail}>
                  <Text style={{ ...small(), flex: 1 }}>可修改问题。下一步会展示生成图解所需的格式说明。</Text>
                  <Tool label="取消图解" onPress={() => diagram.set(false)} disabled={pending()} />
                </View>
              </If>
            </View>
            <If when={study()}>
              <StudyIntake current={p.seed.doc} docs={p.docs} clips={clips()} selection={selection()} disabled={pending()}
                choosing={(value) => choosing.set(value)} apply={selectFiles} />
              <AgentSources study clips={clips()} onChange={(items) => { clips.set(items); selection.set(undefined); notice.set(""); }}
                book={book} docs={p.docs} capture={p.capture} disabled={pending() || choosing()} />
            </If>
            <If when={!p.model && !study()}>
              <View style={{ ...group(), backgroundColor: t.paperSubtle }}>
                <Text style={title()}>连接模型后可启动 Agent</Text>
                <Text style={small()}>在工作空间设置中保存模型名称、接口和密钥。每次任务都会先展示要发送的原文。</Text>
                <View style={{ ...rail, flexWrap: "wrap" }}>
                  <If when={!!p.configure}><Tool label="配置模型" kind="subtle" icon="settings" onPress={configure} /></If>
                  <Tool label="使用本地伴读" icon="book-open" onPress={p.offline} />
                </View>
              </View>
            </If>
          </If>
          <If when={!!recent()}>
            <If when={!recent()?.length}><Text style={small()}>这本笔记本还没有 Agent 任务。</Text></If>
            <Each of={recent() ?? []} key={(item) => item.id}>
              {(item) => (
                <Button style={{ ...group(), ...rail, gap: 10 }} focusVisibleStyle={toolFocus()}
                  hoverStyle={{ backgroundColor: t.paperSubtle }} onPress={() => open(item())}>
                  <Icon name={item().state === "done" ? "circle-check" : "clock"} color={t.mistBlueText} />
                  <View style={{ flex: 1, gap: 4 }}>
                    <Text style={{ ...title(), fontSize: 14, numberOfLines: 2 }}>{(item().study_pack?"学习包 · ":"")+item().prompt.split("\n\n用一行 # 总标题")[0]}</Text>
                    <Text style={{ ...small(), ...tabularNums }}>{new Date(item().created*1000).toLocaleString()}</Text>
                  </View>
                  <Text style={small()}>{labels[item().state]}</Text>
                  <Icon name="chevron-right" size={14} />
                </Button>
              )}
            </Each>
            <Text style={small()}>这里显示最近 12 个任务。所有已完成的回答都可在对话历史查看。</Text>
          </If>
          <If when={!!preview()}>
            <Text style={{ ...title(), fontSize: 21 }}>核对即将发送的内容</Text>
            <View style={{ ...group(), backgroundColor: t.paperSubtle }}>
              <Text style={title()}>{preview()?.model}</Text>
              <Text style={small()}>{preview()?.endpoint}</Text>
              <Text style={small()}>
                {"最多 " + preview()?.max_calls + " 次模型请求，提供方可能计费。各步请求需在 " +
                  localTime(preview()?.expires ?? 0) + " 前发出。"}
              </Text>
              <If when={!!preview()?.local_study_minutes}>
                <View style={{ ...rail, flexWrap: "wrap", gap: 6 }}>
                  <Text style={small()}>{"本机模型 · 本次授权 " + preview()?.local_study_minutes + " 分钟"}</Text>
                  <Tool icon="clock" kind="quiet" disabled={pending()}
                    label={preview()?.local_study_minutes === 15 ? "改回 5 分钟" : "慢速模型用 15 分钟"}
                    onPress={() => inspect(!slow())} />
                </View>
              </If>
              <If when={study()}>
                <View style={{ gap: 4 }}>
                  <Checkbox
                    checked={structured()} accessibilityLabel="约束输出格式" disabled={pending()}
                    style={{ ...rail, gap: 8, minHeight: 36, paddingHorizontal: 8, borderRadius: 8 }}
                    checkedStyle={{ backgroundColor: t.mistBlueSoft }}
                    hoverStyle={{ backgroundColor: t.hover }} focusVisibleStyle={toolFocus()}
                    onChange={(e) => inspect(slow(), e.checked)}
                  >
                    <CheckMark on={structured()} />
                    <Text style={{ color: t.ink, fontSize: 14, fontWeight: 550 }}>约束输出格式</Text>
                  </Checkbox>
                  <Text style={small()}>{structured()
                    ? "仅复核步骤发送 JSON Schema，要求每题 " + (preview()?.requested_choices ?? "2–5") + " 个选项。请自行核对答案。"
                    : "可减少格式错误。仅在模型支持 JSON Schema 时开启，否则复核可能失败。"}</Text>
                  <If when={!!preview()?.requested_tasks}>
                    <Text style={{ ...small(), color: t.mistBlueText }}>
                      {"从问题识别出清单 " + preview()?.requested_tasks + " 项。" +
                        (structured() ? "复核时约束条数，仍需对照原文核实内容。" : "未约束条数，生成后会核对。")}
                    </Text>
                  </If>
                </View>
              </If>
              <Text style={small()}>规划后可以在选文内查找或计算多项式，最多使用 4 次本地工具。相同模型会收到选文、问题和前几步的结果。不会附加历史对话、图片或整份附件。</Text>
            </View>
            <If when={preview()?.ready === false}>
              <Text style={{ ...small(), color: t.creamText }}>此服务还没有可用的密钥。配置后可以返回原任务重新预览。</Text>
            </If>
            <Text style={title()}>问题</Text>
            <Text style={{ fontSize: 15, lineHeight: 23, color: t.ink }}>{preview()?.payload.instruction}</Text>
            <If when={study()}>
              <Text style={small()}>模型收到来源序号、资料标题和原文。资料 ID 和版本号留在本机。生成的题目按本册设置进入待审核或学习活动。</Text>
              <If when={!!preview()?.payload.evidence.columns?.length}>
                <View style={{ ...group(), gap: 6 }}>
                  <Text style={{ ...title(), fontSize: 14 }}>可对比的工作表指标</Text>
                  <Text style={small()}>以下列名和核算结果将一并发送。每列只比较选段中的前 8 项。</Text>
                  <If when={structured()}>
                    <Text style={{ ...small(), color: t.mistBlueText }}>已限制图表来源。模型只能选用下列指标，或不绘图。</Text>
                  </If>
                  <Each of={preview()?.payload.evidence.columns ?? []} key={(c) => c.source + "/" + c.column}>
                    {(c) => (
                      <View style={{ gap: 2, paddingVertical: 3 }}>
                        <Text style={{ ...small(), ...tabularNums, color: t.ink, fontWeight: 600 }}>
                          {"原文 " + c().source + " · " + c().column + " 列　" + c().title + " · " + c().count + " 项"}
                        </Text>
                        <If when={!!c().comparison}>
                          <Text style={{ ...small(), ...tabularNums }}>{c().comparison}</Text>
                        </If>
                      </View>
                    )}
                  </Each>
                </View>
              </If>
              <Tool icon="file-text" label={showFormat()?"收起格式说明":"核对附加的生成要求"} kind="quiet" onPress={() => showFormat.set(!showFormat())} />
              <If when={showFormat()}>
                <Text style={small()}>{preview()?.study_roles?.join("\n\n")}</Text>
                <If when={structured()}>
                  <Text style={title()}>复核请求中的 response_format</Text>
                  <Scroll style={{ maxHeight: 230, backgroundColor: t.paperSubtle, borderRadius: 8 }}>
                    <View selectable style={{ padding: 10 }}>
                      <Text style={small()}>{JSON.stringify(preview()?.response_format, null, 2)}</Text>
                    </View>
                  </Scroll>
                </If>
              </If>
            </If>
            <Each of={previewRows()} key="index">
              {(s) => (
                <View style={group()}>
                  <Text style={{ ...title(), fontSize: 14 }}>{s().name}</Text>
                  <Text style={{ ...small(), fontSize: 11.5 }}>{s().text}</Text>
                  <Text style={{ fontSize: 14, lineHeight: 22, color: t.ink }}>{s().passage}</Text>
                </View>
              )}
            </Each>
          </If>
          <Each of={pack() ? [pack()!] : []} key={(item) => item.id}>
            {(item) => (
              <StudyPackView pack={item()} metric={metric()} selectMetric={(column) => metric.set(column)} visible={p.visible} top={() => scroll?.scrollTo({ y: 0 })} drafts={p.drafts} busy={pending()} act={act} update={(value) => { if (!closed) pack.set(value); }}
                refresh={p.refresh} locate={locate} name={packName} />
            )}
          </Each>
          <If when={!!run() && !publishing() && !pack()}>
            <Timeline run={run()} />
            <If when={!!board()} else={
              <View style={{ gap: 6 }}>
                <View selectable>
                  <Text style={{ ...title(), lineHeight: 24, numberOfLines: longTask() && !showGoal() ? 5 : undefined }}>
                    {taskText()}
                  </Text>
                </View>
                <If when={longTask()}>
                  <Tool label={showGoal() ? "收起问题" : "展开完整问题"} icon={showGoal() ? "chevron-up" : "chevron-down"}
                    kind="quiet" onPress={() => showGoal.set(!showGoal())} />
                </If>
              </View>
            }>
              <View style={rail}>
                <Text style={{...title(),flex:1}}>{"研读要点  ·  " + board()!.points.length + " 项"}</Text>
                <Tool label={showGoal() ? "收起问题" : "查看问题"} icon="message-circle" onPress={()=>showGoal.set(!showGoal())} />
              </View>
              <If when={showGoal()}><Text style={small()}>{answer()?.question}</Text></If>
            </If>
            <If when={activeRun(run())}>
              <Text style={small()}>可以继续阅读，关闭面板后任务仍会运行。停止后不再发起下一步，已经发出的请求可能已计费。</Text>
            </If>
            <If when={run()?.state === "cancelled"}>
              <Text style={small()}>任务已停止，没有写入回答。已发送的请求无法撤回。</Text>
            </If>
            <If when={run()?.state === "failed"}>
              <Text style={small()}>{run()?.study_pack && run()?.steps.filter((s) => s.state==="done").length===4
                ? "学习包未通过结构或原文校验，没有保存练习。可缩短选段或换模型后重新预览。" + (run()?.structured ? "" : "如模型支持 JSON Schema，可勾选「约束输出格式」。")
                : run()?.study_pack && run()?.steps.filter((s) => s.state==="done").length===3
                  ? (run()?.structured
                    ? "复核未完成。请核对授权时限和模型是否支持 JSON Schema。如不支持，请用默认格式重新预览。"
                    : "复核未完成。请检查模型和授权时限，缩短选文后重新预览。慢速本机模型可选 15 分钟。")
                  : "任务未完成，没有写入回答。请检查模型、密钥和资料版本，或缩短选文后重新预览。不会自动重试。"}</Text>
              <If when={!!p.configure}><Tool label="检查模型配置" icon="settings" kind="quiet" onPress={configure} /></If>
            </If>
            <If when={!!answer()}>
              <If when={!!board()}>
                <GuideVisuals guide={{...board()!,book,id:run()!.id,local:false}} sourceName={sourceName} onChecks={(indices) => checked.set(indices)}
                  canLocate={(i) => !!docOf(answer()!.sources[board()!.points[i].source])}
                  onChoose={(i) => inspectSource(board()!.points[i].source,board()!.points[i].quote,false)}
                  onSource={(quote,i) => inspectSource(board()!.points[i].source,quote)} />
                <Text style={small()}>
                  {board()?.partial ? "仅展示能唯一对应到原文的要点。其余内容请查看完整回答。" :
                    "引句已匹配到所选原文。请自行核对模型的解释。"}
                </Text>
                <Tool kind="quiet" icon="file-text" label={completeText() ? "收起完整回答" : "查看完整回答"}
                  onPress={() => completeText.set(!completeText())} />
              </If>
              <If when={!board() || completeText()}>
                <ReadingText text={answer()?.response ?? ""} />
              </If>
              <If when={!board() && answer()?.question.endsWith(diagramFormat)}>
                <Text style={small()}>未能唯一匹配两条原文，已显示完整回答。</Text>
              </If>
              <Text style={{ ...title(), fontSize: 14 }}>本次使用的原文</Text>
              <Each of={answer()?.sources ?? []} key="index">
                {(s,i) => (
                  <Button style={{ ...group(), gap: 6, backgroundColor: t.paperSubtle }} focusVisibleStyle={toolFocus()}
                    accessibilityLabel={"查看来源 " + (i()+1)} selected={i() === writingIndex()}
                    selectedStyle={{ borderColor: t.mistBlueBorder, backgroundColor: t.mistBlueSoft }}
                    disabled={!docOf(s())} hoverStyle={{ backgroundColor: t.mistBlueSoft }}
                    onPress={() => inspectSource(i())}>
                    <View style={rail}>
                      <Text style={{ ...small(), flex: 1, color: t.mistBlueText, fontWeight: 600 }}>
                        {(i()+1) + "  " + (docOf(s())?.title ?? "原始版本不可用") + " · " + sourceLabel(s(),docOf(s())?.title ?? "")}
                      </Text>
                      <If when={!!docOf(s())}><Icon name="arrow-up-right" size={15} /></If>
                    </View>
                    <Text style={{ ...small(), numberOfLines: 3 }}>{s().quote}</Text>
                  </Button>
                )}
              </Each>
              <Text style={small()}>回答已存入对话历史。请对照引用的原文核实结论。</Text>
            </If>
          </If>
          <If when={publishing()}>
            <ResearchPublication book={book} startChat={run()?.id} onOpen={p.onOpen} onSaved={() => void p.refresh()} />
          </If>
        </View>
      </Scroll>
      <If when={!!notice()}>
        <Text style={{ ...small(), color: t.creamText, paddingHorizontal: 16, paddingBottom: 9 }}>{notice()}</Text>
      </If>
      <If when={!recent()}>
        <View style={{ padding: 14, gap: 9, borderTopWidth: 1, borderColor: t.divider }}>
          <If when={preparing()}>
            <View style={{ ...rail, justifyContent: "space-between" }}>
              <Text style={{ ...small(), ...tabularNums, flex: 1 }}>{clips().length + " 段  ·  " + total() + " 字"}</Text>
              <Text style={{ ...small(), flexShrink: 1, numberOfLines: 1 }}>{p.model || "未配置模型"}</Text>
            </View>
            <If when={study()}>
              <Text style={small()}>{choosing() ? "先点「按问题选取原文」应用新范围，或取消本次选择。" :
                p.model ? "Agent 最多请求模型 4 次，预览后再确认。本地摘录只用原句和表格。" :
                "连接模型可用 Agent 生成。也可以先试本地摘录，资料留在本机。"}</Text>
            </If>
            <View style={{ ...rail, flexWrap:"wrap", gap:7 }}>
              <If when={study()}>
                <Tool icon="file-text" label="本地摘录" kind="quiet" disabled={pending() || choosing() || !clips().length || tooMany()} onPress={local} />
                <If when={!p.model && !!p.configure}><Tool label="设置模型" kind="brand" icon="settings" grow onPress={configure} disabled={pending() || choosing()} /></If>
              </If>
              <If when={!study() || !!p.model}>
                <Tool icon="arrow-right" label="预览 Agent 任务" kind="solid" testID="agent-preview" grow onPress={() => inspect()}
                  disabled={!p.model || choosing() || !clips().length || !question().trim() || pending() || tooMany()} />
              </If>
            </View>
          </If>
          <If when={!!preview()}>
            <If when={expired()}>
              <View style={rail}>
                <Text style={{ ...small(), color: t.creamText, flex: 1 }}>本次预览已过期。</Text>
                <Tool label="重新预览" icon="rotate-ccw" kind="subtle" disabled={pending()}
                  onPress={() => inspect()} />
              </View>
            </If>
            <View style={rail}>
              <Tool label="返回修改" icon="chevron-left" onPress={reset} disabled={pending()} />
              <If when={preview()?.ready === false} else={
                <Tool label="确认调用 Agent" icon="arrow-up" kind="solid" grow onPress={start} disabled={pending() || expired()} />
              }>
                <If when={!!p.configure} else={<Text style={small()}>请先配置模型密钥。</Text>}>
                  <Tool label="配置 API Key" icon="settings" kind="solid" grow onPress={configure} />
                </If>
              </If>
            </View>
          </If>
          <If when={!!pack()}>
            <View style={{...rail,gap:7,flexWrap:"wrap"}}>
              <Tool icon="rotate-ccw" name="刷新学习包" disabled={pending()}
                onPress={() => act(async () => { pack.set(await api.study.get(book,pack()!.id)); await p.refresh(); })} />
              <Tool icon="sparkles" label="再次生成" kind="subtle" disabled={pending()} onPress={reuse} />
              <Tool icon="notebook-text" label="保存到笔记" kind="solid" testID="pack-save" grow disabled={pending()} onPress={() => p.savePack(pack()!, pack()!.sources.map((_, i) => packName(i + 1)), metric())} />
            </View>
          </If>
          <If when={!!run() && !publishing() && !pack()}>
            <If when={!!answer() && !!writingSource() && (answer()?.sources.length ?? 0) > 1}>
              <Text style={{ ...small(), numberOfLines: 2 }}>
                {"写笔记将引用来源 " + (writingIndex()+1) + " · " + writingSource()?.label +
                  (selectedQuote() ? "的选中引句。" : "。点上方来源可切换。")}
              </Text>
            </If>
            <View style={{ ...rail, flexWrap: "wrap" }}>
              <If when={interrupted()}><Tool icon="rotate-ccw" label="刷新状态" onPress={update} /></If>
              <If when={activeRun(run())} else={
                <If when={startedHere() && run()?.study_pack && run()?.state === "failed"}
                  else={<Tool icon="plus" label="新建任务" onPress={reset} />}>
                  <Tool icon="square-pen" label="修改问题和选段" onPress={reset} disabled={pending()} />
                </If>
              }>
                <Tool label="停止任务" kind="danger" icon="x" onPress={cancel} disabled={pending()} grow />
              </If>
              <If when={!!answer() && !!writingSource()}>
                <Tool icon="square-pen" label="写笔记" name="从 Agent 回答写笔记" onPress={write} kind="subtle" />
                <If when={p.publish}>
                  <Tool icon="file-text" label="预览研究笔记" kind="solid" grow onPress={() => publishing.set(true)} />
                </If>
              </If>
            </View>
          </If>
          <If when={publishing()}><Tool label="返回回答" icon="chevron-left" onPress={() => publishing.set(false)} /></If>
        </View>
      </If>
    </View>
  );
}
