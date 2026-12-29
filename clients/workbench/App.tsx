import {
  type ViewRef,
  type ScrollRef,
  type InputRef,
  batch,
  cleanup,
  effect,
  mount,
  keymap,
  View,
  Text,
  Scroll,
  Overlay,
  signal,
  Picker,
} from "nsh";
import { Application, currentWindow, isAvailable as desktopAvailable, titleBar as windowTitleBar } from "nsh/desktop";
import { exit } from "process";
import { Paper, type PdfCitationFocus } from "./Paper";
import { ResearchPublication, ResearchSources } from "./ResearchPublication";
import { StudioVisualLab, defaultVisualExperiments } from "./StudioVisuals";
import { Button as BaseButton, Input, Checkbox, Toolbar, Toggle, ToggleGroup } from "nsh/base";
import { FileBadge, StudioTabs, StudioTool, formatOf } from "./LibraryControls";
import { Meter, Modes, Tool, hint, rail, toolFocus } from "./ReaderControls";
import { ReaderAgent } from "./ReaderAgent";
import { excerpt as agentClip, passages as agentPassages, type AgentSeed, type Clip } from "./AgentSources";
import { MarkdownTools, toggleMarkdownTask } from "./MarkdownTools";
import { ReadingNotes, type WritingSeed } from "./ReadingNotes";
import { GuidePanel, type GuideSeed } from "./ReadingGuide";
import { filePassages } from "./office";
import { OfficePrint } from "./OfficePrint";
import { IndexedReader, ReadingText } from "./IndexedReader";
import { exactExcerpt, excerptLimit, partLabel, pdfLocation, quotedRange, wordEquations } from "./passages";
import {
  api,
  reader,
  type Citation,
  type Box,
  type Location,
  type Page,
  SessionChanged,
  ReadingLayoutConflict,
  DraftPublishRejected,
  LearningAdjustmentRejected,
  PdfToolsUnavailable,
  type ReadingLayout,
  type ReadingLayoutState,
  type PdfScrollPosition,
  query,
  run,
  type Recovery,
  type ResearchReceipt,
  type ResearchSourcePin,
  type Doc,
  type NoteVersion,
  type Activity,
  type LearningPath,
  type LearningGoal,
  type LearningNext,
  type LearningAdjustmentPreview,
  type CoursePlanHistory,
  type Progress,
  type ReviewContinuation,
  type Answer,
  type Exercise,
  type Part,
  type ReadingGuide,
  type Config,
  type Draft,
  type AiConfig,
} from "./sdk";
import { Logo, Icon, Landscape } from "./Art";
import {
  citePillStyle,
  glassPanelStyle,
  glassStrongStyle,
  notebookAccents,
  notebookSoftTints,
  paperCardStyle,
  segmentedActiveStyle,
  segmentedTrackStyle,
  tabularNums,
  tokens,
} from "./theme";
const ink = tokens.ink,
  muted = tokens.secondary,
  violet = tokens.mistBlueText,
  line = tokens.borderSubtle,
  pale = tokens.mistBlueSoft;
const row = { flexDirection: "row", alignItems: "center", gap: 8 } as const;
const panel = paperCardStyle;
const glassPanel = glassPanelStyle;
const h = { ...row, height: 50, paddingHorizontal: 15, borderBottomWidth: 1, borderColor: tokens.divider };
const title = { fontSize: 15.5, fontWeight: 650, color: ink };
const small = { fontSize: 12.5, color: muted };
const field = { fontSize: 14.5, color: ink, flex: 1 };
const chip = {
  ...row,
  borderRadius: 10,
  borderCurve: "continuous",
  paddingHorizontal: 12,
  height: 34,
  justifyContent: "center",
} as const;
const colors = notebookAccents;
const tints = notebookSoftTints;
const tools = ["练习测试", "学习卡片", "学习计划", "错题复习", "新建笔记", "制作卡片"];
const glyphs = ["list-checks", "layers", "graduation-cap", "rotate-ccw", "square-pen", "sparkles"];
const tip = hint;
function Button(p: { icon: string; label?: string; action: () => void; primary?: boolean; accessibleLabel?: string }) {
  return (
    <BaseButton
      focusVisibleStyle={toolFocus} activeStyle={{ opacity: 0.72 }}
      tooltip={!p.label && p.accessibleLabel ? hint(p.accessibleLabel) : undefined}
      accessibilityLabel={p.accessibleLabel}
      onPress={p.action}
      style={{
        ...chip,
        borderRadius: p.primary ? 999 : 10,
        paddingHorizontal: p.label ? 12 : 8,
        backgroundColor: p.primary ? tokens.mistBlue : "#ffffff00",
        backgroundImage: p.primary ? tokens.brandGradient : undefined,
        boxShadow: p.primary ? "0 2px 8px rgba(94, 140, 242, 0.24)" : undefined,
      }}
      hoverStyle={{ backgroundColor: p.primary ? undefined : pale, opacity: p.primary ? 0.92 : 1 }}
    >
      <Icon name={p.icon} size={15} color={p.primary ? "#ffffff" : muted} />
      <If when={!!p.label}>
        <Text style={{ fontSize: 13, fontWeight: p.primary ? 600 : 500, color: p.primary ? "#ffffff" : ink }}>
          {p.label}
        </Text>
      </If>
    </BaseButton>
  );
}
function App() {
  const width = signal(1440),
    left = signal(248),
    right = signal(328),
    showL = signal(true),
    showR = signal(true);
  const progressOpen = signal(false),
    globalSearch = signal(""),
    rightTab = signal<"chat" | "studio">("studio"),
    studioFilter = signal<"all" | "visual" | "flashcard" | "choice" | "input">("all"),
    visualUnderstood = signal<Record<string, boolean>>({});
  const readerSpan = signal(780), focused = signal(false);
  let globalField: InputRef | undefined;
  const writing = signal<WritingSeed | undefined>(undefined);
  const agent = signal<AgentSeed | undefined>(undefined);
  const guide = signal<GuideSeed | undefined>(undefined),
    guidePaused = signal(false),
    fileParts = signal<Part[]>([]),
    fileIndex = signal(0),
    printMode = signal(false),
    focusQuote = signal("");
  let selectedText = "", selectionIssue = "";
  const settingsAgent = signal<AgentSeed | undefined>(undefined);
  const providers = { deepseek: "DeepSeek", openai: "OpenAI / 兼容", gemini: "Gemini" } as const;
  const aiProvider = signal<AiConfig["provider"]>("deepseek"),
    aiModel = signal(""),
    aiBaseUrl = signal(""),
    aiKeyInput = signal(""),
    aiHasKey = signal(false),
    aiKeySource = signal<"credential" | "env" | "none">("none"),
    aiEndpoint = signal(""),
    aiNotice = signal(""),
    aiLoaded = signal(false),
    aiSaving = signal(false);
  let loadedAi: AiConfig | undefined;
  function chooseProvider(name: string) {
    const id = (Object.keys(providers) as AiConfig["provider"][]).find((key) => providers[key] === name);
    if (!id || id === aiProvider() || aiSaving()) return;
    const stored = loadedAi?.provider === id ? loadedAi : undefined;
    batch(() => {
      aiProvider.set(id);
      // Unsaved secrets and custom destinations must never follow a change of provider.
      aiKeyInput.set("");
      aiNotice.set("");
      aiBaseUrl.set(stored?.base_url ?? "");
      aiModel.set(stored?.model ?? "");
      aiEndpoint.set(stored?.endpoint ?? "");
      aiHasKey.set(!!stored?.has_key);
      aiKeySource.set(stored?.key_source ?? "none");
    });
  }
  function applyAiStatus(s: AiConfig) {
    loadedAi = s;
    aiProvider.set(s.provider);
    aiModel.set(s.model);
    aiBaseUrl.set(s.base_url);
    aiEndpoint.set(s.endpoint);
    aiHasKey.set(s.has_key);
    aiKeySource.set(s.key_source);
    aiLoaded.set(true);
    config.set({ ...config(), model: s.model.trim() || null });
  }
  async function loadAiSettings() {
    if (!config().ai_config) return;
    aiNotice.set("");
    aiKeyInput.set("");
    aiLoaded.set(false);
    try {
      applyAiStatus(await api.aiConfig.get());
    } catch (e) {
      aiNotice.set(String(e));
    }
  }
  async function saveAiSettings(clearKey = false) {
    if (aiSaving() || !config().ai_config) return;
    aiSaving.set(true);
    aiNotice.set("");
    try {
      const key = aiKeyInput().trim();
      const saved = await api.aiConfig.save({
        provider: aiProvider(),
        model: aiModel().trim(),
        base_url: aiBaseUrl().trim(),
        ...(key && !clearKey ? { api_key: key } : {}),
        clear_key: clearKey,
      });
      aiKeyInput.set("");
      applyAiStatus(saved);
      aiNotice.set(clearKey ? "已清除保存的密钥" : "模型配置已保存，立即生效");
    } catch (e) {
      aiNotice.set(e instanceof Error ? e.message : String(e));
    } finally {
      aiSaving.set(false);
    }
  }
  const config = signal<Config>({ model: null, demo: false, session: "" }),
    books = signal<Doc[]>([]),
    book = signal<Doc | undefined>(undefined),
    docs = signal<Doc[]>([]),
    chosen = signal<string[]>([]),
    filter = signal(""),
    archived = signal(false);
  const activities = signal<Activity[]>([]),
    progress = signal<Progress>({ attempts: 0, earned: 0, possible: 0 });
  const mode = signal(""),
    studio = signal(""),
    name = signal(""),
    note = signal<Doc | undefined>(undefined),
    body = signal(""),
    dirty = signal(false);
  const question = signal(""),
    response = signal(""),
    hits = signal<Doc[]>([]),
    prompt = signal(""),
    busy = signal(false),
    error = signal("");
  const quiz = signal<Exercise | undefined>(undefined),
    current = signal<Activity | undefined>(undefined),
    reply = signal(""),
    checks = signal<number[]>([]),
    result = signal<Answer | undefined>(undefined);
  const drafts = signal<Draft[]>([]);
  const parent = signal<string | undefined>(undefined),
    threads = signal<Doc[]>([]);
  const scope = () => book()?.id,
    heading = () => book()?.title ?? "全部笔记本",
    cloud = () => !!config().model && !!book();
  const selected = () => docs().filter((d) => chosen().includes(d.id));
  const toggle = (arr: string[], id: string) =>
    arr.includes(id) ? arr.filter((v) => v !== id) : [...arr, id];
  const safe = async (fn: () => Promise<void>) => {
    if (busy()) return;
    generation++;
    busy.set(true);
    error.set("");
    try {
      await fn();
    } catch (e) {
      error.set(String(e));
    } finally {
      busy.set(false);
    }
  };
  const leave = () => {
    if (writing()) {
      error.set("请先保存或关闭侧边笔记。");
      return false;
    }
    if (dirty() || busy() || noteComposing) {
      error.set(noteComposing ? "请先确认正在输入的文字" : dirty() ? "请先保存或放弃编辑" : "操作中，请稍候");
      return false;
    }
    return true;
  };
  const conflict = signal(false),
    connection = signal(""), sessionInvalid = signal(false);
  let cursor = "",
    generation = 0;
  const stop = new AbortController();
  cleanup(() => stop.abort());
  if (desktopAvailable) {
    const main = currentWindow();
    cleanup(Application.on("reopen", () => main.focus()));
    // NSH 0.10.1 can leave its Windows runner alive after the window
    // closes. Request runner exit so the Rust host can shut down too.
    main.on("closePress", () => {
      stop.abort();
      exit(0);
    });
  }
  async function refresh(reset = false) {
    const token = ++generation;
    const id = scope(),
      opened = mode() === "阅读" ? note() : undefined;
    const snapshot = await api.snapshot(id, archived(), opened?.id);
    // A newer foreground operation takes precedence over a late response.
    const updated = snapshot.links;
    if (stop.signal.aborted || token !== generation) return;
    if (updated) links.set(updated);
    const { books: all, items, plan, progress: stats, document: v } = snapshot;
    const active = all.find((b) => b.id === id);
    if (mode() !== "阅读" && studio() === "文档引用") studio.set("");
    if (id && !active) {
      parent.set(undefined);
      studio.set("");
      question.set("");
      if (!dirty()) mode.set("");
      error.set("当前笔记本已归档，已返回全部笔记本");
    }
    book.set(active);
    if (opened && mode() === "阅读" && opened.id === note()?.id && v) {
      const removed = v.archived || v.book !== opened.book || !all.some((b) => b.id === v.book);
      if (dirty()) {
        if (removed || opened.rev !== v.rev) conflict.set(true);
      } else if (removed) {
        mode.set("");
        note.set(undefined);
        if (studio() === "文档引用") studio.set("");
        page.set(undefined);
        error.set("资料已移动或归档");
      } else if (v.rev !== opened.rev) {
        clearTextSelection();
        fileParts.set([]);
        note.set({ ...v, kind: v.content.kind });
        if (v.content.kind === "note") body.set(v.content.text);
        else if (v.content.kind === "file" && page() && !pinned()) {
          page.set(undefined);
          pick(-1);
          error.set("PDF 已更新，请重新打开资料。");
        }
      }
    }
    const paper = pinned();
    if (paper && (!active || (!archived() && !items?.some(
      (d) => d.id === paper.id && d.book === paper.book && d.rev === paper.rev,
    )))) {
      pinned.set(undefined);
      page.set(undefined);
      pick(-1);
      rememberReader();
    }
    drafts.set(snapshot.drafts);
    books.set(all);
    const list = items ?? all;
    threads.set(list.filter((d) => d.kind === "chat"));
    docs.set(list.filter((d) => ["book", "note", "file"].includes(d.kind)));
    activities.set(plan);
    progress.set(stats);
    const previous = new Set(chosen());
    chosen.set(
      docs()
        .filter((d) => reset || previous.has(d.id))
        .map((d) => d.id),
    );
    autosaveMs = snapshot.autosaveMs ?? 1500;
    cursor = snapshot.cursor;
  }
  async function follow() {
    let delay = 500;
    while (!stop.signal.aborted) {
      try {
        const after = cursor;
        const next = await api.changes(after, stop.signal);
        if (stop.signal.aborted) return;
        if (next.cursor !== after && after === cursor) {
          while (busy() && !stop.signal.aborted) await new Promise((resolve) => setTimeout(resolve, 150));
          if (!stop.signal.aborted && cursor === after) await refresh();
        }
        connection.set("");
        delay = 500;
      } catch (e) {
        if (stop.signal.aborted) return;
        if (e instanceof SessionChanged) {
          sessionInvalid.set(true);
          connection.set(e.message);
          return;
        }
        connection.set("与本地服务连接中断，正在重试…");
        await new Promise((resolve) => setTimeout(resolve, delay));
        delay = Math.min(10000, delay * 2);
      }
    }
  }
  const recovery = signal<Recovery[]>([]),
    draftState = signal(""),
    checking = signal(""),
    publishing = signal(false);
  let slot = "",
    sequence = 0,
    saved = 0,
    autosaveMs = 1500,
    timer: number | undefined,
    pending: Promise<void> | undefined;
  let persisted: string | undefined;
  function clearTimer() {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  }
  cleanup(clearTimer);
  function resetDraft() {
    clearTimer();
    slot = "";
    sequence = 0;
    saved = 0;
    persisted = undefined;
    draftState.set("");
    dirty.set(false);
    conflict.set(false);
  }
  async function checkpoint() {
    while (pending) await pending;
    if (!dirty() || !note()) return;
    if (persisted === body()) {
      draftState.set("草稿已保存");
      return;
    }
    if (!slot) slot = crypto.randomUUID();
    const text = body(),
      n = ++sequence;
    pending = api
      .put(slot, note()!, n, text)
      .then(() => {
        saved = n;
        persisted = text;
        if (body() === text) draftState.set("草稿已保存");
      })
      .catch(() => {
        persisted = undefined;
        draftState.set("草稿保存失败");
      });
    try {
      await pending;
    } finally {
      pending = undefined;
    }
  }
  function edited(text: string) {
    if (guide() || agent()) closeGuide();
    focusQuote.set("");
    body.set(text);
    dirty.set(true);
    draftState.set("等待保存草稿");
    // Throttle rather than postpone indefinitely during continuous typing.
    if (timer === undefined)
      timer = setTimeout(() => {
        timer = undefined;
        void checkpoint();
      }, autosaveMs);
  }
  async function publishNote() {
    if (!dirty()) return;
    clearTimer();
    await checkpoint();
    if (!saved || persisted !== body()) throw Error("无法写入草稿，请先复制正文，检查本地服务与磁盘空间");
    const d = note()!;
    // Force a fresh checkpoint on retry if another window consumed it.
    persisted = undefined;
    const copy = conflict();
    const result = await api.publish(
      slot,
      saved,
      copy,
      books().some((b) => b.id === d.book) ? d.book : scope(),
    ).catch(async (e) => {
      // A write may be rejected before the event stream delivers the newer
      // version. Confirm a genuine document change; never silently make a copy.
      if (!copy && e instanceof DraftPublishRejected) {
        const head = await api.get(d.id).catch(() => undefined);
        if (head && (head.rev !== d.rev || head.archived || head.book !== d.book)) {
          conflict.set(true);
          throw Error("原笔记已改变，草稿仍保留；可另存副本。");
        }
      }
      throw e;
    });
    resetDraft();
    note.set({ ...d, id: result.id, rev: result.rev, book: result.book });
    if (copy) await read(note()!);
  }
  function save() {
    if (!dirty()) return;
    safe(async () => {
      publishing.set(true);
      try {
        await publishNote();
        await refresh();
      } finally {
        publishing.set(false);
      }
    });
  }
  function closeEditor() {
    if (writing() || aiSaving()) return;
    aiKeyInput.set("");
    const resume = settingsAgent();
    if (resume && mode() === "工作空间设置" && scope() === resume.doc.book &&
        (note()?.id === resume.doc.id || pinned()?.id === resume.doc.id) &&
        !archived() && !sessionInvalid() && docs().some((d) => d.id === resume.doc.id && d.rev === resume.doc.rev)) {
      const clips = resume.clips.filter((c) => docs().some((d) =>
        d.id === c.doc.id && d.book === resume.doc.book && d.rev === c.doc.rev));
      batch(() => {
        mode.set("阅读");
        settingsAgent.set(undefined);
        agent.set({ ...resume, clips, warning: clips.length === resume.clips.length ? resume.warning : "已移除版本发生变化的资料，请重新选取。" });
      });
      return;
    }
    safe(async () => {
      readingIntent++;
      // Leaving settings is not an instruction to delete the active window layout.
      const preserveLayout = mode() === "工作空间设置";
      publishing.set(true);
      clearTimer();
      try {
        while (pending) await pending;
        if (saved) await api.discard(slot, saved);
        resetDraft();
        if (studio() === "文档引用") studio.set("");
        page.set(undefined);
        parent.set(undefined);
        mode.set("");
        if (!preserveLayout) rememberReader();
      } finally {
        publishing.set(false);
      }
    });
  }
  const history = signal<{ id: string; rows: NoteVersion[]; more: boolean } | undefined>(undefined),
    comparison = signal<{ base: number; version: number; current: string; previous: string } | undefined>(undefined),
    confirmingRestore = signal(false);
  const historyOpen = () => !!history() && history()?.id === note()?.id;
  function closeHistory() {
    history.set(undefined);
    comparison.set(undefined);
    confirmingRestore.set(false);
  }
  function openHistory() {
    if (noteComposing || !leave()) return;
    const d = note();
    if (mode() !== "阅读" || d?.kind !== "note") return;
    safe(async () => {
      const rows = await api.history(d.id);
      comparison.set(undefined);
      confirmingRestore.set(false);
      history.set({ id: d.id, rows, more: rows.length === 100 });
    });
  }
  function moreHistory() {
    const h = history();
    if (!h?.more || !historyOpen()) return;
    safe(async () => {
      const rows = await api.history(h.id, h.rows[h.rows.length - 1].rev);
      history.set({ ...h, rows: [...h.rows, ...rows], more: rows.length === 100 });
    });
  }
  function compareVersion(version: number) {
    const d = note();
    if (!leave() || !historyOpen() || !d || version >= d.rev) return;
    safe(async () => {
      confirmingRestore.set(false);
      comparison.set(undefined);
      const [current, previous] = await Promise.all([api.get(d.id, d.rev), api.get(d.id, version)]);
      if (current.content.kind !== "note" || previous.content.kind !== "note")
        throw Error("无法比较非 Markdown 版本");
      comparison.set({ base: d.rev, version, current: current.content.text, previous: previous.content.text });
    });
  }
  function restoreVersion() {
    const d = note(), c = comparison();
    if (!historyOpen() || !d || !c || !leave() || c.current === c.previous) return;
    if (d.rev !== c.base) {
      confirmingRestore.set(false);
      error.set("当前笔记已有新版本，请重新选择历史版本再比较。");
      return;
    }
    if (!confirmingRestore()) {
      confirmingRestore.set(true);
      return;
    }
    safe(async () => {
      confirmingRestore.set(false);
      try {
        await api.restoreNote(d.id, c.base, c.version);
      } catch (e) {
        const latest = await api.get(d.id).catch(() => undefined);
        // Never silently rebase confirmation onto a newer version.
        if (latest && (latest.rev !== c.base || latest.archived || latest.book !== d.book)) {
          await refresh();
          throw Error("当前笔记已有新版本，未恢复；请重新比较。");
        }
        throw e;
      }
      closeHistory();
      try {
        await refresh();
      } catch {
        throw Error("正文已恢复，但显示未刷新。请重新打开笔记。");
      }
    });
  }
  function historyPanel() {
    return (
      <View style={{ flex: 1, flexDirection: "column", gap: 10 }}>
        <View style={row}>
          <Text style={{ ...title, flex: 1 }}>版本历史</Text>
          <Button icon="x" label="返回笔记" action={() => { if (!busy()) closeHistory(); }} />
        </View>
        <If when={!!comparison()}>
          <View style={{ flex: 1, flexDirection: "column", gap: 8 }}>
            <View style={{ flex: 1, gap: 10, flexDirection: !paired() && width() >= 1160 ? "row" : "column" }}>
              <View style={{ flex: 1, flexDirection: "column", gap: 6, backgroundColor: "#f5f6fa", padding: 10, borderRadius: 10 }}>
                <Text style={small}>{"比较基准 · 版本 " + comparison()?.base}</Text>
                <Input multiline readonly testID="history-current" style={field} value={comparison()?.current ?? ""} />
              </View>
              <View style={{ flex: 1, flexDirection: "column", gap: 6, backgroundColor: "#f5f6fa", padding: 10, borderRadius: 10 }}>
                <Text style={small}>{"历史正文 · 版本 " + comparison()?.version}</Text>
                <Input multiline readonly testID="history-previous" style={field} value={comparison()?.previous ?? ""} />
              </View>
            </View>
            <If when={note()?.rev !== comparison()?.base}>
              <Text style={small}>当前笔记已有新版本，请重新选择后比较。</Text>
            </If>
            <If when={note()?.rev === comparison()?.base && comparison()?.current === comparison()?.previous}>
              <Text style={small}>这两个版本的正文相同。</Text>
            </If>
            <If when={note()?.rev === comparison()?.base && comparison()?.current !== comparison()?.previous}>
              <View style={{ gap: 5 }}>
                <If when={confirmingRestore()}>
                  <Text style={small}>仅恢复正文，会另建一个版本。标题、位置和所有旧版本保留。</Text>
                </If>
                <View style={{ ...row, justifyContent: "flex-end" }}>
                  <If when={confirmingRestore()}>
                    <Button icon="x" label="取消恢复" action={() => { if (!busy()) confirmingRestore.set(false); }} />
                  </If>
                  <Button
                    icon="rotate-ccw"
                    primary
                    label={confirmingRestore() ? "确认恢复正文" : "恢复此正文"}
                    action={restoreVersion}
                  />
                </View>
              </View>
            </If>
          </View>
        </If>
        <Scroll style={comparison() ? { height: 116 } : { flex: 1 }}>
          <View style={{ gap: 4 }}>
            <If when={!history()?.rows.some((item) => item.rev < (note()?.rev ?? 0))}>
              <Text style={small}>还没有可比较的旧版本。</Text>
            </If>
            <Each of={history()?.rows.filter((item) => item.rev < (note()?.rev ?? 0)) ?? []} key={(item) => item.rev}>
              {(item) => (
                <View style={{ ...row, backgroundColor: comparison()?.version === item().rev ? pale : "#ffffff" }}>
                  <Button icon="clock" label={"比较版本 " + item().rev} action={() => compareVersion(item().rev)} />
                  <Text style={small}>{item().created ? new Date(item().created! * 1000).toLocaleString() : ""}</Text>
                </View>
              )}
            </Each>
            <If when={!!history()?.more}>
              <Button icon="plus" label="更早的版本" action={moreHistory} />
            </If>
          </View>
        </Scroll>
      </View>
    );
  }
  function recover(r: Recovery) {
    safe(async () => {
      const target = books().find((b) => b.id === r.book) ?? book();
      if (!target) throw Error("原笔记本已归档，请进入其他笔记本再恢复");
      const restored = await api.publish(r.slot, r.generation, true, target.id);
      recovery.set(recovery().filter((v) => v.slot !== r.slot));
      detachReaderProfile();
      book.set(target);
      filter.set("");
      archived.set(false);
      studio.set("");
      parent.set(undefined);
      question.set("");
      await refresh(true);
      await resumeReader(target.id, false);
      await read(docs().find((d) => d.id === restored.id)!);
      rememberReader();
    });
  }
  function listRecovery() {
    if (!leave()) return;
    safe(async () => {
      recovery.set(await api.checkpoints());
      mode.set("草稿恢复");
    });
  }
  function checkDatabase() {
    safe(async () => {
      checking.set("检查中…");
      try {
        await api.check();
        checking.set("数据库、外键和原件校验通过");
      } catch {
        checking.set("检查未通过，请保留原库并检查本地服务日志");
      }
    });
  }
  // A profile belongs to this App instance, not the shared host/session.
  const readerWindow = signal("main"), windowInput = signal("");
  function change(d?: Doc, targetWindow?: string) {
    if (!leave()) return;
    if (targetWindow !== undefined && !/^[A-Za-z0-9_-]{1,64}$/.test(targetWindow)) {
      error.set("窗口名限 1 至 64 个英文字母、数字、短横线或下划线");
      return;
    }
    safe(async () => {
      // Flush an explicitly adjusted split while it still belongs to this book.
      if (pendingReader !== undefined) rememberReader();
      await writeReader;
      // Read before detaching. A failed lookup must never turn a new window
      // into a writer of the previous window's layout (or vice versa).
      let profile: ReadingLayoutState | undefined;
      if (targetWindow !== undefined) {
        profile = await api.readingLayout(undefined, targetWindow);
        if (stop.signal.aborted) return;
        d = books().find((b) => b.id === profile?.book);
        readerWindow.set(targetWindow);
      }
      detachReaderProfile();
      book.set(d);
      mode.set("");
      studio.set("");
      filter.set("");
      archived.set(false);
      parent.set(undefined);
      question.set("");
      note.set(undefined);
      clearReader();
      await refresh(true);
      if (d && scope() === d.id) await resumeReader(d.id, true, profile);
    });
  }
  safe(async () => {
    config.set(await api.status());
    if (config().demo) book.set((await api.list())[0]);
    await refresh(true);
    if (config().session) {
      void follow();
      await Promise.all([
        resumeReader(),
        api.checkpoints().then((rows) => recovery.set(rows), () => {}),
      ]);
    }
  });
  function form(m: string) {
    if (!leave()) return;
    name.set("");
    if (studio() === "文档引用") studio.set("");
    mode.set(m);
  }
  const page = signal<Page | undefined>(undefined),
    links = signal<Citation[]>([]),
    rendered = signal(false);
  const range = signal<number[]>([]),
    anchor = signal<Location | undefined>(undefined);
  const citationFocus = signal<PdfCitationFocus | undefined>(undefined);
  function locateCitation(loc?: Location, onPage?: Page) {
    anchor.set(loc);
    citationFocus.set(loc && onPage ? { page: onPage } : undefined);
  }
  const first = () => Math.min(...range()),
    last = () => Math.max(...range());
  const selectedWords = () => (range().length ? (page()?.words.slice(first(), last() + 1) ?? []) : []);
  const highlights = (): Box[] => {
    const p = page(),
      loc = anchor();
    if (!p || !loc) return selectedWords();
    if (p.rotation !== 0) return [];
    return loc.rects.map((b) => ({
      left: b.left - p.x,
      right: b.right - p.x,
      top: p.height + p.y - b.top,
      bottom: p.height + p.y - b.bottom,
    }));
  };
  const excerpt = () =>
    anchor()?.quote ??
    selectedWords()
      .map((w, i, a) => (i ? (a[i - 1].line === w.line ? " " : "\n") : "") + w.text)
      .join("");
  let request = "";
  const maxTabs = 12; // crates/engine/src/layout.rs, MAX_TABS
  const tabs = signal<string[]>([]);
  const pinned = signal<Doc | undefined>(undefined),
    ratio = signal(0.7),
    wholePage = signal(false),
    zoomPercent = signal<number | undefined>(undefined);
  // Keep bounds in sync with the profile host (layout.rs). The default fit
  // modes aren't a numeric zoom, even when one happens to fit at 100%.
  const normalizeZoom = (n: number | undefined) =>
    n !== undefined && Number.isFinite(n) ? Math.round(Math.max(50, Math.min(400, n))) : undefined;
  let readerProfile: ReadingLayoutState | undefined,
    writeReader = Promise.resolve(),
    pendingReader: ReturnType<typeof setTimeout> | undefined;
  // Kept outside reactive state: a user's wheel movement updates the file
  // profile, not the already-positioned native Scroll view.
  type SavedPdf = NonNullable<ReadingLayout["pdf"]>;
  let scrollOrigin: { page: Page; position: PdfScrollPosition } | undefined;
  let citationOrigin: { page: Page; target: Box | undefined } | undefined;
  let readingIntent = 0;
  const positionAt = (p: Page) => scrollOrigin?.page === p ? scrollOrigin.position : undefined;
  const viewOrigin = (p: Page) => citationOrigin?.page === p
    ? { target: citationOrigin.target } : { position: positionAt(p) };
  function didRevealCitation(focus: PdfCitationFocus, target: Box | undefined) {
    if (citationFocus() !== focus || page() !== focus.page) return;
    // Keep a transient citation origin on relayout only until the user moves.
    // It never enters the device-local layout because positionAt ignores it.
    citationOrigin = { page: focus.page, target };
    citationFocus.set(undefined);
  }
  function recordPdfScroll(p: Page, position: PdfScrollPosition) {
    if (p !== page() || busy() || mode() !== "阅读") return;
    citationOrigin = undefined;
    const prev = positionAt(p);
    if (prev?.x_ppm === position.x_ppm && prev.y_ppm === position.y_ppm) return;
    scrollOrigin = { page: p, position };
    rememberReader(180);
  }
  function restorePdfView(p: Page, saved: SavedPdf) {
    wholePage.set(saved.whole_page);
    zoomPercent.set(normalizeZoom(saved.zoom_percent));
    scrollOrigin = saved.scroll_position && p.index === saved.page
      ? { page: p, position: saved.scroll_position } : undefined;
  }
  const layoutFingerprint = (layout: ReadingLayout | null) =>
    JSON.stringify([
      layout?.note, layout?.pdf?.id, layout?.pdf?.rev, layout?.pdf?.page,
      layout?.pdf?.whole_page, layout?.pdf?.zoom_percent,
      layout?.pdf?.scroll_position?.x_ppm, layout?.pdf?.scroll_position?.y_ppm,
      layout?.split, layout?.tabs ?? [],
    ]);
  function detachReaderProfile() {
    if (pendingReader !== undefined) clearTimeout(pendingReader);
    pendingReader = undefined;
    readerProfile = undefined;
  }
  cleanup(detachReaderProfile);

  function clearReader() {
    readingIntent++;
    scrollOrigin = undefined;
    citationOrigin = undefined;
    tabs.set([]);
    pinned.set(undefined);
    page.set(undefined);
    pick(-1);
    ratio.set(0.7);
    wholePage.set(false);
    zoomPercent.set(undefined);
  }

  function rememberReader(delay = 0) {
    const state = readerProfile;
    if (!state?.book || scope() !== state.book || stop.signal.aborted) return;
    const bookID = state.book, windowID = readerWindow();
    const current = mode() === "阅读" && note()?.book === bookID ? note() : undefined;
    const file = current && page() ? pinned() ?? current : undefined;
    const p = page(), position = p ? positionAt(p) : undefined;
    const pdf = p && file?.kind === "file" && file.book === bookID
      ? { id: file.id, rev: file.rev, page: p.index, whole_page: wholePage(),
          ...(zoomPercent() === undefined ? {} : { zoom_percent: zoomPercent() }),
          ...(position ? { scroll_position: position } : {}) }
      : null;
    const id = current?.kind === "note" ? current.id : null;
    const open = id ? tabs().filter((x) => x === id || docs().some(
      (d) => d.id === x && d.book === bookID && d.kind === "note",
    )) : [];
    if (id && !open.includes(id)) open.push(id);
    const layout: ReadingLayout | null = id || pdf
      ? { note: id, pdf, split: ratio(), ...(open.length > 1 ? { tabs: open } : {}) }
      : null;
    const key = layoutFingerprint(layout);
    if (pendingReader !== undefined) clearTimeout(pendingReader);
    const queue = () => {
      pendingReader = undefined;
      const ownsScope = () =>
        readerProfile === state && scope() === bookID && readerWindow() === windowID && !stop.signal.aborted;
      // Only one request at a time: an earlier save can advance the expected
      // generation, but a queued edit from a departed scope may not send.
      writeReader = writeReader.then(async () => {
        if (!ownsScope() || key === layoutFingerprint(state.layout)) return;
        try {
          const saved = await api.saveReadingLayout(bookID, state.generation, layout, windowID);
          state.generation = saved.generation;
          state.layout = saved.layout;
        } catch (e) {
          if (ownsScope()) {
            detachReaderProfile();
            if (!error())
              error.set(e instanceof ReadingLayoutConflict || e instanceof SessionChanged
                ? e.message : "阅读位置未保存。重新打开笔记本后可继续记录。");
          }
        }
      });
    };
    if (delay) pendingReader = setTimeout(queue, delay);
    else queue();
  }

  async function resumeReader(requestedBook?: string, reopen = true, profile?: ReadingLayoutState) {
    if (!config().session) return;
    let intent = readingIntent;
    const currentIntent = () => intent === readingIntent && !stop.signal.aborted;
    // A save already issued before this switch must settle before loading its
    // generation again. An aborted HTTP response may still commit; CAS protects a retry.
    await writeReader;
    if (!currentIntent() || (requestedBook && scope() !== requestedBook)) return;
    let saved: ReadingLayoutState;
    try {
      saved = profile ?? await api.readingLayout(requestedBook, readerWindow());
    } catch {
      return; // Layout storage is optional. Do not block drafts or reading.
    }
    if (!currentIntent()) return;
    if (!requestedBook && !saved.book) {
      const activeBook = scope();
      if (activeBook) await resumeReader(activeBook, reopen);
      return;
    }
    const target = books().find((b) => b.id === (requestedBook ?? saved.book));
    if (!target || (saved.book !== null && saved.book !== target.id)) return;
    if (scope() !== target.id) {
      book.set(target);
      clearReader();
      intent = readingIntent;
      await refresh(true);
    }
    const current = () => currentIntent() && scope() === target.id;
    if (!current()) return;
    readerProfile = { ...saved, book: target.id };
    const layout = saved.layout;
    if (!reopen || !layout) return;
    intent = ++readingIntent;
    if (Number.isFinite(layout.split)) ratio.set(Math.max(0.4, Math.min(0.85, layout.split)));

    // Active snapshot headers must match the current book, and reading never
    // restores draft text or the previous citation selection.
    const available = (id: string | null, kind: string) =>
      docs().find((d) => d.id === id && d.book === target.id && d.kind === kind);
    tabs.set((layout.tabs ?? []).filter((id) => !!available(id, "note")).slice(0, maxTabs));
    const memo = available(layout.note, "note") ?? available(tabs()[0] ?? null, "note");
    let openedNote = false;
    if (memo) {
      try {
        openedNote = await read(memo, undefined, false, undefined, undefined, intent);
      } catch {
        // The document may have moved since the snapshot.
      }
    }
    if (!current()) return;
    const savedPdf = layout.pdf;
    const file = available(savedPdf?.id ?? null, "file");
    if (savedPdf && file) {
      try {
        if (savedPdf.rev !== file.rev) throw Error("资料已变化");
        if (openedNote) {
          const restored = await reader.resumePage(file, savedPdf.page);
          if (current()) {
            restorePdfView(restored, savedPdf);
            pinned.set(file);
            page.set(restored);
            studio.set("");
          }
        } else {
          await read(file, undefined, false, undefined, savedPdf, intent);
        }
      } catch (e) {
        if (!current()) return;
        if (e instanceof SessionChanged) throw e;
        scrollOrigin = undefined;
        wholePage.set(false);
        zoomPercent.set(undefined);
        if (!stop.signal.aborted && !error()) {
          if (e instanceof PdfToolsUnavailable) {
            error.set(e.message + (openedNote ? " 已打开笔记。" : ""));
          } else {
            error.set(openedNote ? "未能恢复 PDF，已打开笔记。" : "未能恢复 PDF，请重新打开资料。");
          }
        }
      }
    }
  }
  const splitWidth = () => width() - 46;
  const paperWidth = () => Math.min(splitWidth() - 360, splitWidth() * ratio());
  function setPdfZoom(percent: number) {
    const next = normalizeZoom(percent);
    if (busy() || next === zoomPercent()) return;
    zoomPercent.set(next);
    rememberReader();
  }
  function togglePdfZoom() {
    setPdfZoom((zoomPercent() ?? 100) > 100 ? 100 : 200);
  }
  function PdfZoomControls() {
    return (
      <View style={{ ...row, gap: 1 }}>
        <Button icon="minus" accessibleLabel="缩小 PDF" action={() => setPdfZoom((zoomPercent() ?? 100) - 25)} />
        <Button
          icon="book-open"
          label={zoomPercent() === undefined ? wholePage() ? "适宽" : "整页" : "适宽 " + zoomPercent() + "%"}
          action={() => {
            if (busy()) return;
            if (zoomPercent() === undefined) wholePage.set(!wholePage());
            else {
              zoomPercent.set(undefined);
              wholePage.set(false);
            }
            rememberReader();
          }}
        />
        <Button icon="plus" accessibleLabel="放大 PDF" action={() => setPdfZoom((zoomPercent() ?? 100) + 25)} />
      </View>
    );
  }
  const paired = () => mode() === "阅读" && !!pinned() && !!page();
  const singlePage = () => !!page() && !paired();
  function pair(target: Doc) {
    if (!leave() || !page()) return;
    safe(async () => {
      await read(target, undefined, false, note());
      rememberReader();
    });
  }
  function unpin() {
    if (busy()) return;
    readingIntent++;
    scrollOrigin = undefined;
    page.set(undefined);
    pinned.set(undefined);
    pick(-1);
    rememberReader();
  }
  let noteEditor: InputRef | undefined;
  let noteSelection: { start: number; end: number } | undefined;
  let noteComposing = false;
  function trackNoteEditor(ref: InputRef | null | undefined) {
    if (noteEditor !== ref) {
      noteEditor = ref ?? undefined;
      noteSelection = undefined;
      noteComposing = false;
    }
  }
  effect(() => {
    const quote = focusQuote();
    if (!quote || rendered() || busy() || note()?.kind !== "note" || !noteEditor) return;
    const range = quotedRange(body(), quote);
    if (range) {
      noteEditor.focus();
      noteEditor.setSelection(range.start, range.end);
    }
  });
  async function appendSelection() {
    if (!range().length || !paired()) return;
    if (conflict()) {
      error.set("请先将冲突的笔记另存为副本");
      return;
    }
    if (selectedWords().length > 1024) {
      error.set("单条引用最多选择 1024 个词块");
      return;
    }
    if (historyOpen()) {
      error.set("请先返回笔记再插入引用");
      return;
    }
    if (noteComposing) {
      error.set("请先确认正在输入的文字，再插入引用");
      return;
    }
    const editor = noteEditor, selection = noteSelection, before = body(), doc = note()?.id;
    let appended = false;
    await safe(async () => {
      publishing.set(true);
      try {
        const hasEdits = dirty();
        await publishNote();
        const link = request;
        try {
          await reader.cite(pinned()!.id, page()!, first(), last(), note()!, link);
        } catch (e) {
          if (hasEdits) throw Error("正文已保存，引用尚未确认。请检查后重试。" + String(e));
          throw e;
        }
        pick(-1);
        try {
          await refresh();
        } catch {
          throw Error("引用已保存，但笔记未能刷新。请重新打开笔记，不要重复插入。");
        }
        appended = true;
        if (paired()) {
          try {
            const loc = await reader.resolve(link), rendered = page();
            if (rendered?.index === loc.page_index) locateCitation(loc, rendered);
          } catch {
            error.set("引用已保存，暂时无法定位原文。");
          }
        }
      } finally {
        publishing.set(false);
      }
    });
    // Citation writes append to the note. Restore UTF-16 offsets when the caret
    // was inside the original text; if it was collapsed at the end, keep it at
    // the new end so typing continues naturally after the appended citation.
    if (appended && editor && editor === noteEditor && note()?.id === doc && body().startsWith(before)) {
      editor.focus();
      if (selection && !(selection.start === before.length && selection.end === before.length)) {
        editor.setSelection(selection.start, selection.end);
      } else {
        const end = body().length;
        editor.setSelection(end, end);
      }
    }
  }
  function pick(i: number) {
    if (i >= 0 && busy()) return;
    locateCitation(undefined);
    range.set(i < 0 ? [] : range().length === 1 ? [range()[0], i] : [i]);
    request = crypto.randomUUID();
    if (i >= 0 && !paired() && studio() !== "文档引用") {
      studio.set("文档引用");
      if (!narrow()) showR.set(true);
    }
  }
  function navigate(delta: number) {
    const p = page();
    if (!p || p.index + delta < 0 || p.index + delta >= p.pages) return;
    safe(async () => {
      const intent = ++readingIntent;
      const next = await reader.page((paired() ? pinned()! : note()!).id, p.index + delta);
      if (intent !== readingIntent || stop.signal.aborted) return;
      scrollOrigin = undefined;
      pick(-1);
      page.set(next);
      rememberReader();
    });
  }
  function showLinks() {
    if (!leave()) return;
    safe(async () => {
      links.set(await reader.links(note()!.id));
      studio.set("文档引用");
      showR.set(true);
      if (narrow()) showL.set(false);
    });
  }
  function insertCitation(target: Doc) {
    if (!leave() || !page() || !range().length) return;
    if (selectedWords().length > 1024) {
      error.set("单条引用最多选择 1024 个词块");
      return;
    }
    safe(async () => {
      await reader.cite(note()!.id, page()!, first(), last(), target, request);
      await refresh();
      await read(target, undefined, true);
      rememberReader();
    });
  }
  const focusLink = signal("");
  let previewScroll: ScrollRef | undefined;
  function sections() {
    const text = markdown(),
      link = focusLink();
    const end = link ? text.indexOf("](#gewu-" + link + ")") : -1;
    if (end < 0) return [{ value: text, focus: false }];
    const after = end + ("](#gewu-" + link + ")").length;
    const quote = text.lastIndexOf("\n\n> ", end);
    const before = quote < 0 ? text.lastIndexOf("\n", end) + 1 : quote + 2;
    return [
      { value: text.slice(0, before), focus: false },
      { value: text.slice(before, after), focus: true },
      { value: text.slice(after), focus: false },
    ].filter((x) => x.value.trim());
  }
  function jump(c: Citation) {
    if (!busy() && paired() && c.active && c.source === pinned()?.id) {
      safe(async () => {
        const intent = ++readingIntent;
        const oldPage = page();
        const loc = await reader.resolve(c.link);
        const next = await reader.page(c.source, loc.page_index);
        if (intent !== readingIntent || stop.signal.aborted) return;
        const previous = oldPage && oldPage.index === next.index ? positionAt(oldPage) : undefined;
        // A same-page citation is temporary; resume the last manual reading
        // point unless the reader scrolls from the selected passage again.
        scrollOrigin = previous ? { page: next, position: previous } : undefined;
        pick(-1);
        page.set(next);
        locateCitation(loc, next);
        rememberReader();
      });
      return;
    }
    if (!leave()) return;
    if (!c.active) {
      error.set("引用来源已移动或归档");
      return;
    }
    safe(async () => {
      const back = note()?.id === c.source;
      const target = await api.get(back ? c.note : c.source);
      const loc = await reader.resolve(c.link);
      await read(target, back ? undefined : loc, true);
      if (back) focusLink.set(c.link);
      rememberReader();
    });
  }
  function markdown() {
    return body().replace(
      /\[PDF · p\. (\d+)\]\(\.\/([\da-f-]+)\.pdf#page=\d+\)\s*<!-- gewu:([\da-f-]+) -->/g,
      (_, num: string, source: string, id: string) =>
        links().some((c) => c.link === id && c.source === source && c.active && c.page + 1 === Number(num))
          ? "[返回原文 · 第 " + num + " 页](#gewu-" + id + ")"
          : "引用暂不可用",
    );
  }
  function taskPress(index: number, checked: boolean) {
    if (busy() || publishing() || writing() || noteComposing || note()?.kind !== "note") return;
    const updated = sections().length === 1 ? toggleMarkdownTask(body(), index, checked) : undefined;
    if (updated === undefined) {
      error.set("无法唯一定位清单项，请切换到编辑模式修改。");
      return;
    }
    clearTextSelection();
    edited(updated);
  }
  function followLink(url: string) {
    const request = /^#gewu-reading-([a-f0-9-]{36})$/i.exec(url)?.[1];
    if (request && note() && scope()) {
      if (!leave()) return;
      void safe(async () => {
        const pin = await api.readingNoteSource(scope()!, note()!.id, request);
        const d = docs().find((item) => item.id === pin.id && item.book === scope() && item.rev === pin.rev);
        if (!d) throw Error("笔记来源已移动或更新。");
        if (paired() && !narrow() && pinned()?.id === d.id && pinned()?.rev === d.rev) {
          await revealPaperQuote(d, pin.part, pin.quote);
          return;
        }
        if (!await openPart(d, pin.part)) return;
        highlightPart(pin.quote);
      });
      return;
    }
    const c = links().find((l) => url === "#gewu-" + l.link);
    if (c) jump(c);
    else error.set("此链接未在工作台中打开");
  }
  async function read(d: Doc & { exactRevision?: boolean; initialPart?: number; keepAgent?: boolean }, loc?: Location, render = false, beside?: Doc,
    restore?: SavedPdf, intent = ++readingIntent) {
    const sourceBook = scope(), start = restore?.page;
    // The reviewed head is the last read before opening it. An unrelated
    // citation lookup must not leave a window to display an obsolete receipt.
    const reviewedLinks = d.exactRevision ? await reader.links(d.id) : undefined;
    const v = await api.get(d.id).catch((e) => {
      if (d.exactRevision && !(e instanceof SessionChanged))
        throw Error("未能打开已保存笔记，请检查它是否仍在当前笔记本。");
      throw e;
    });
    if (d.exactRevision && (v.id !== d.id || v.book !== d.book || v.rev !== d.rev ||
      v.archived || v.content.kind !== d.kind)) {
      throw Error("已保存笔记已更新、移动或归档，请从资料列表打开当前版本。");
    }
    if (v.archived || v.book !== d.book) throw Error("资料已移动或归档");
    let text = v.content.text;
    let parts: Part[] = [];
    const citations = reviewedLinks ?? await reader.links(d.id);
    let pdf: Page | undefined, pdfFailure: string | undefined;
    if (v.content.kind === "file" && (loc || start !== undefined || v.title.toLowerCase().endsWith(".pdf"))) {
      const index = start ?? d.initialPart;
      try {
        pdf = index !== undefined && !loc
          ? await reader.resumePage(d, index)
          : await reader.page(d.id, loc?.page_index ?? 0);
      } catch (e) {
        if (e instanceof SessionChanged) throw e;
        const component = e instanceof PdfToolsUnavailable;
        if (loc || start !== undefined) {
          if (component) throw e;
          throw Error("无法打开 PDF 原页，请检查原件。");
        }
        pdfFailure = component ? e.message : "无法打开 PDF 原页，请检查原件。";
      }
    }
    if (v.content.kind === "file" && !pdf) {
      parts = await filePassages({ ...d, title: v.title, rev: v.rev });
      const readable = parts.some((item) => item.text.trim());
      text = readable ? "" : "已保留原件，暂无可预览的文本。";
      // A picture-only slide or Word paragraph still has a visual layout.
      if (!readable && !/\.(docx|pptx)$/i.test(v.title)) parts.length = 0;
      if (pdfFailure && readable) pdfFailure += " 已显示原有索引文本。";
    }
    if (intent !== readingIntent || stop.signal.aborted || sourceBook !== scope()) return false;
    // A saved layout can resume on a nearby page. A source link must
    // resolve to exactly the requested part before replacing the reader.
    let partIndex = 0;
    if (v.content.kind === "file" && d.initialPart !== undefined) {
      if (pdf) {
        if (pdf.index !== d.initialPart) throw Error("原文页码已变化。");
      } else {
        partIndex = parts.findIndex((part) => part.part === d.initialPart);
        if (partIndex < 0) throw Error("来源原文已不可用。");
      }
    }
    if (pdfFailure) error.set(pdfFailure);
    if (d.exactRevision && beside) {
      const live = reviewablePaper();
      beside = live?.id === beside.id && live.rev === beside.rev ? live : undefined;
      // The old note's citation jump is not an anchor for the new note.
      // Keep the user's underlying scroll position in scrollOrigin.
      citationOrigin = undefined;
    }
    const currentPdf = page() ? pinned() ?? note() : undefined;
    if (pdf && restore) {
      restorePdfView(pdf, restore);
    } else if (pdf && (currentPdf?.id !== v.id || currentPdf.rev !== v.rev)) {
      scrollOrigin = undefined;
      wholePage.set(false);
      zoomPercent.set(undefined);
    }
    resetDraft();
    closeHistory();
    readerReview.set(undefined);
    if (!d.keepAgent) closeGuide();
    clearTextSelection();
    // The active document and its Agent panel are one view. Publish
    // both together so a source jump cannot briefly look like a stale job.
    batch(() => {
      printMode.set(false);
      fileParts.set(parts);
      fileIndex.set(partIndex);
      note.set({ ...v, kind: v.content.kind });
      if (d.keepAgent && agent()) agent.set({ ...agent()!, doc: note()! });
      body.set(text ?? "");
      focusLink.set("");
      links.set(citations);
      rendered.set(render);
      pinned.set(beside);
    });
    if (v.content.kind === "note" && v.book === scope() && !tabs().includes(d.id)) {
      tabs.set([...tabs().slice(1 - maxTabs), d.id]);
    }
    if (beside) {
      range.set([]);
      locateCitation(undefined);
      studio.set("");
      mode.set("阅读");
      return true;
    }
    range.set([]);
    page.set(pdf);
    locateCitation(loc, pdf);
    if (pdf || render) {
      studio.set("文档引用");
      if (!narrow()) showR.set(true);
    } else if (studio() === "文档引用") studio.set("");
    dirty.set(false);
    mode.set("阅读");
    if (pdf || width() < 900) showL.set(false);
    return true;
  }
  function switchTab(d: Doc) {
    if (!leave() || d.id === note()?.id) return;
    safe(async () => {
      await read(d, undefined, false, paired() ? pinned() : undefined);
      rememberReader();
    });
  }
  function canMoveTab(delta: -1 | 1) {
    const open = visibleTabs();
    const current = open.findIndex((d) => d.id === note()?.id);
    return !busy() && current >= 0 && !!open[current + delta];
  }
  function moveTab(delta: -1 | 1) {
    if (busy() || noteComposing) return;
    const ids = visibleTabs().map((d) => d.id);
    const index = ids.findIndex((id) => id === note()?.id);
    const next = index + delta;
    if (index < 0 || next < 0 || next >= ids.length) return;
    // Reordering is metadata-only. Never reload the open note or touch a draft.
    [ids[index], ids[next]] = [ids[next], ids[index]];
    tabs.set(ids);
    rememberReader();
  }
  function removeTab(d: Doc) {
    if (!leave()) return;
    const remaining = tabs().filter((id) => id !== d.id);
    if (d.id === note()?.id) {
      const open = visibleTabs();
      const index = open.findIndex((v) => v.id === d.id);
      const next = open[index + 1] ?? open[index - 1];
      if (!next) return;
      safe(async () => {
        await read(next, undefined, false, paired() ? pinned() : undefined);
        tabs.set(remaining);
        rememberReader();
      });
    } else {
      tabs.set(remaining);
      rememberReader();
    }
  }
  const visibleTabs = () => tabs().flatMap((id) => {
    const d = docs().find((v) => v.id === id && v.book === scope() && v.kind === "note");
    return d ? [d] : [];
  });
  const tabStripWidth = signal(0);
  function NoteTab(props: { doc: Doc }) {
    let tab: ViewRef | undefined;
    const active = () => props.doc.id === note()?.id;
    effect(() => {
      // Loading the paired PDF or resizing a pane changes the viewport without
      // moving individual tabs. Keep the focused note visible in both cases.
      if (active() && tabStripWidth() > 0) tab?.reveal({ animated: false });
    });
    return (
      <View
        ref={tab}
        style={{
          ...row,
          flexShrink: 0,
          gap: 0,
          borderRadius: 999,
          borderWidth: 1,
          borderColor: active() ? tokens.mistBlueBorder : tokens.borderSubtle,
          backgroundColor: active() ? pale : tokens.paperSubtle,
        }}
        onLayout={() => {
          if (active()) tab?.reveal({ animated: false });
        }}
      >
        <View
          role="button"
          accessibilityLabel={"切换：" + props.doc.title}
          tooltip={tip(props.doc.title)}
          style={{ ...chip, height: 32, paddingHorizontal: 10 }}
          onPress={() => switchTab(props.doc)}
        >
          <Icon name="file-text" size={14} color={active() ? violet : muted} />
          <Text
            style={{
              numberOfLines: 1,
              maxWidth: 142,
              fontSize: 13,
              fontWeight: active() ? 600 : 500,
              color: active() ? violet : ink,
            }}
          >
            {props.doc.title}
          </Text>
        </View>
        <View
          role="button"
          accessibilityLabel={"关闭标签：" + props.doc.title}
          tooltip={tip("关闭标签")}
          onPress={() => removeTab(props.doc)}
          style={{ ...chip, height: 32, paddingHorizontal: 7 }}
        >
          <Icon name="x" size={13} color={muted} />
        </View>
      </View>
    );
  }
  function open(d: Doc) {
    if (!leave()) return;
    if (d.kind === "book") change(d);
    else safe(async () => {
      await read(d);
      rememberReader();
    });
  }
  const readerReview = signal<{ book: string; note: string } | undefined>(undefined);
  const canReviewResearch = () => !!config().research_publication && !!scope() && !archived();
  function reviewablePaper() {
    const paper = page() && mode() === "阅读" ? pinned() ?? note() : undefined;
    return paper?.kind === "file" && paper.book === scope() && docs().some(
      (d) => d.id === paper.id && d.book === paper.book && d.rev === paper.rev,
    ) ? paper : undefined;
  }
  const reviewingReader = () => {
    const previous = readerReview();
    return !!previous && canReviewResearch() && previous.book === scope() &&
      previous.note === note()?.id && !!reviewablePaper();
  };
  const reviewingResearch = () => canReviewResearch() && (mode() === "审阅稿" || reviewingReader());
  const researchSourceNotes = () => {
    const d = note();
    // Published note IDs use UUIDv8. This cheap filter avoids a request for
    // ordinary notes; only the host receipt can authorize displaying the UI.
    return !sessionInvalid() && canReviewResearch() && !historyOpen() && d?.kind === "note" &&
      d.book === scope() && d.rev === 1 && docs().some((item) =>
        item.id === d.id && item.book === d.book && item.rev === d.rev && item.kind === "note") &&
      /^[\da-f]{8}-[\da-f]{4}-8[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(d.id) ? [d] : [];
  };
  function researchSourceIsCurrent(pin: ResearchSourcePin) {
    const matches = (d: Doc) => d.id === pin.id && d.book === scope() && d.rev === pin.rev;
    return !sessionInvalid() && (docs().some(matches) || threads().some(matches));
  }
  effect(() => {
    if (readerReview() && !reviewingReader()) readerReview.set(undefined);
  });
  function openResearchReview() {
    if (!canReviewResearch() || !leave()) return;
    if (mode() === "阅读") {
      if (reviewablePaper()) readerReview.set({ book: scope()!, note: note()!.id });
    } else form("审阅稿");
  }
  function closeResearchReview() {
    if (reviewingReader() && leave()) readerReview.set(undefined);
  }
  async function openResearchReceipt(receipt: ResearchReceipt) {
    if (!leave() || !reviewingResearch()) return;
    await safe(async () => {
      if (scope() !== receipt.book || archived()) throw Error("请回到保存这篇笔记的笔记本。");
      const beside = reviewingReader() ? reviewablePaper() : undefined;
      // Open only the confirmed version's current head, never a same-title
      // search hit or an old body loaded behind a newer edit.
      if (await read({ ...receipt, title: "", kind: "note", exactRevision: true },
        undefined, false, beside)) rememberReader();
    });
  }
  function create() {
    safe(async () => {
      const t = name().trim();
      if (!t) throw Error("请输入标题");
      const newBook = mode() === "新建笔记本";
      const v = await api.create(t, newBook ? undefined : scope());
      if (newBook) {
        detachReaderProfile();
        clearReader();
        book.set({ id: v.id, book: v.id, rev: 1, kind: "book", title: t });
        mode.set("");
        studio.set("");
        parent.set(undefined);
        question.set("");
      }
      archived.set(false);
      filter.set("");
      await refresh(true);
      if (newBook) {
        await resumeReader(v.id, false);
      } else {
        await read(docs().find((d) => d.id === v.id)!);
        rememberReader();
      }
    });
  }
  function upload() {
    if (!leave()) return;
    safe(async () => {
      const files = await Picker.pickFiles({ multiple: true, maxSize: 32 * 1024 * 1024 });
      for (const item of files ?? []) {
        if (item.file) {
          const x = await api.import(scope()!, item.file);
          if (!x.indexed) error.set("原件已保存，文本提取未完成");
        }
      }
      archived.set(false);
      await refresh(true);
    });
  }
  let preview: { request: string; selection: string; practice: boolean } | undefined;
  const selectionKey = () => JSON.stringify([scope(), parent(), selected().map((d) => [d.id, d.rev])]);
  async function showPreview(context: object, q: string, practiceTopic?: string) {
    const selection = selectionKey();
    const v = await api.preview(scope()!, context, q, practiceTopic);
    const { instruction, evidence, note, topic, progress } = v.payload;
    const detail = evidence ? [
      ...evidence.sources.map((s) => s.title + " · v" + s.rev + " · 分段 " + s.part + "\n" + s.text),
      ...evidence.memory.map((m) => m.name + "\n" + m.body),
      ...evidence.turns.map((t) => t.user + "\n" + t.assistant),
      ...(evidence.truncated ? ["仅发送以上对话记录"] : []),
    ] : [
      "主题 · " + topic,
      progress ? "作答 " + progress.attempts + " 次 · 得分 " + progress.earned +
        " · 连对 " + progress.streak + " 次 · 复习时间 " + new Date(progress.due * 1000).toLocaleString() +
        "\n笔记本 " + progress.book : "无历史练习记录",
      note,
    ];
    preview = { request: v.request, selection, practice: !!topic };
    prompt.set(instruction);
    response.set([
      v.provider + " · " + v.model + "\n" + v.endpoint,
      "仅限本次发送 · " + new Date(v.expires * 1000).toLocaleTimeString() + " 前有效 · 费用未知",
      ...detail,
    ].join("\n\n"));
    mode.set("发送预览");
  }
  function review(d: Draft, approve: boolean) {
    safe(async () => {
      await run({ op: "review_activity", draft: d.draft, approve });
      await refresh();
      if (!drafts().length) studio.set("");
    });
  }
  function practice() {
    if (!leave()) return;
    const source = selected().find((d) => d.kind === "note");
    if (!source) {
      error.set("请先勾选一篇笔记");
      return;
    }
    safe(async () => {
      const context = { global: false, sources: [{ id: source.id, rev: source.rev, part: 0 }] };
      const q = question().trim() || "根据笔记与该主题的学习进度，生成一道有解析的练习题。";
      await showPreview(context, q, source.title);
    });
  }
  function send(q = question()) {
    if (!q.trim() || !leave()) return;
    safe(async () => {
      const source = selected();
      if (!source.length) throw Error("请先勾选资料或笔记本");
      prompt.set(q);
      if (cloud()) {
        const sources = [];
        for (const d of source) {
          if (d.kind === "file") {
            const first = (await agentPassages(d)).find((v) => v.text.trim());
            if (!first) throw Error("请先提取「" + d.title + "」的文字，或通过 Agent 指定其他可读段落。");
            sources.push({ id: d.id, rev: d.rev, part: first.part });
          } else sources.push({ id: d.id, rev: d.rev, part: 0 });
        }
        const context = {
          sources,
          global: false,
          parent: parent(),
        };
        await showPreview(context, q);
      } else {
        const list = await api.list(scope(), q.trim());
        const found = scope()
          ? list.filter((d) => chosen().includes(d.id))
          : (await Promise.all(source.map((d) => api.list(d.id, q.trim())))).flat();
        hits.set(found.filter((d) => d.kind === "note" || d.kind === "file"));
        mode.set("本地检索");
        question.set("");
      }
    });
  }
  function confirm() {
    safe(async () => {
      if (!preview) throw Error("请重新预览后再确认");
      const p = preview;
      preview = undefined;
      mode.set("新建对话");
      if (selectionKey() !== p.selection) throw Error("资料选择或版本已改变，请重新预览");
      const v = await api.ask(p.request);
      if (p.practice) {
        await refresh();
        mode.set("");
        question.set("");
        studio.set(v.draft ? "待审核练习" : "");
        return;
      }
      response.set((await api.get(v.id)).content.response);
      question.set("");
      parent.set(v.id);
      mode.set("对话");
      await refresh();
    });
  }
  const learning = signal<LearningPath | undefined>(undefined);
  const path = () => learning()?.book === scope() ? learning() : undefined;
  const goals = () => [...new Set(activities().filter((a) => a.book === scope()).map((a) => a.topic))];
  const reasonLabels: Record<string, string> = {
    diagnose: "先做一次诊断", retry: "重做错题", remediate: "补练薄弱知识点",
    reinforce: "巩固练习", review: "到期复习", ready: "已就绪", check_source: "来源已变更",
  };
  let practiceOrigin: { book: string; goal: string } | undefined;
  const stored = signal<LearningGoal | undefined>(undefined);
  const savedGoal = () => stored()?.book === scope() ? stored() : undefined;
  const courseHistory = signal<CoursePlanHistory | undefined>(undefined);
  const shownHistory = () => courseHistory()?.book === scope() ? courseHistory() : undefined;
  const adjustment = signal<LearningAdjustmentPreview | undefined>(undefined);
  const adjustmentNotice = signal<{ book: string; message: string } | undefined>(undefined);
  const shownAdjustment = () => {
    const preview = adjustment(), current = savedGoal();
    return preview && current && preview.book === current.book && preview.revision === current.revision &&
      preview.goal === current.goal && path()?.goal === current.goal ? preview : undefined;
  };
  const adjustmentEnabled = () => config().learning_adjustment === true && !!savedGoal()?.revision &&
    !!savedGoal()?.goal && savedGoal()?.goal === path()?.goal;
  function clearAdjustment() {
    adjustment.set(undefined);
    adjustmentNotice.set(undefined);
  }
  const recommendationLabel = (item: LearningNext | undefined) =>
    item ? item.topic + " · " + (reasonLabels[item.reason] ?? item.reason) : "";
  function compareAdjustment() {
    const current = savedGoal();
    if (!current?.revision || !adjustmentEnabled() || busy()) return;
    if (shownAdjustment()) {
      clearAdjustment();
      return;
    }
    safe(async () => {
      clearAdjustment();
      const preview = await api.learningAdjustment(current.book);
      if (preview.book !== current.book) throw Error("请重新打开当前笔记本");
      if (preview.revision !== current.revision || preview.goal !== current.goal) {
        await resumeGoal(current.book);
        adjustmentNotice.set({
          book: current.book,
          message: preview.status === "already_applied" && preview.goal === current.goal
            ? "当前建议已采用" : "学习计划已变化，请重新查看建议",
        });
        return;
      }
      adjustment.set(preview);
    });
  }
  function approveAdjustment() {
    const preview = shownAdjustment();
    if (!preview?.revision || !preview.adjustment || !leave()) return;
    const { book, revision, adjustment: { digest } } = preview;
    safe(async () => {
      clearAdjustment();
      try {
        await api.applyLearningAdjustment(book, revision, digest);
      } catch (e) {
        if (!(e instanceof LearningAdjustmentRejected)) throw e;
        // Read the new state for feedback, but don't arm another confirmation
        // with a fresh digest on the user's behalf.
        await resumeGoal(book);
        const fresh = await api.learningAdjustment(book);
        adjustmentNotice.set({
          book,
          message: fresh.status === "already_applied" && fresh.goal === preview.goal
            ? "当前建议已采用" : "建议或学习目标已变化，请重新查看后再确认",
        });
        return;
      }
      await resumeGoal(book);
      adjustmentNotice.set({ book, message: "已采用新顺序，可在目标历史中恢复" });
    });
  }
  function adjustmentPanel() {
    return (
      <If when={adjustmentEnabled()}>
        <Button icon="list-checks" label={shownAdjustment() ? "收起调整建议" : "查看调整建议"}
          action={compareAdjustment} />
        <If when={!!shownAdjustment()}>
          <If when={!!shownAdjustment()?.adjustment} else={
            <Text style={small}>{shownAdjustment()?.status === "already_applied"
              ? "当前建议已采用" : "现在不需要调整顺序"}</Text>
          }>
            <Text style={small}>现在：{recommendationLabel(shownAdjustment()?.adjustment?.change.before)}</Text>
            <Text style={small}>建议：{recommendationLabel(shownAdjustment()?.adjustment?.change.after)}</Text>
            <Text style={small}>{shownAdjustment()?.adjustment?.change.after.reason === "remediate"
              ? "这道题连续做错，先补练再做新主题诊断。" : "有未解决的错题，先重做再做新主题诊断。"}</Text>
            <Button icon="circle-check" label="采用新顺序" action={approveAdjustment} />
          </If>
        </If>
      </If>
    );
  }
  function showCourseHistory(more = false) {
    const b = scope(), current = shownHistory();
    if (!b) return;
    if (!more && current) {
      courseHistory.set(undefined);
      return;
    }
    if (more && current?.before == null) return;
    safe(async () => {
      const data = await api.courseHistory(b, more ? current?.before ?? undefined : undefined);
      const items = more && current ? [...current.items, ...data.items] : data.items;
      courseHistory.set({ ...data, items });
    });
  }
  function restoreCourse(revision: string) {
    const current = savedGoal();
    if (!current?.revision || !leave()) return;
    const expected = current.revision;
    safe(async () => {
      try {
        await api.restoreCourse(current.book, expected, revision);
      } catch (e) {
        if (!(e instanceof SessionChanged)) {
          await resumeGoal(current.book);
          courseHistory.set(await api.courseHistory(current.book));
        }
        throw e;
      }
      await resumeGoal(current.book);
      courseHistory.set(await api.courseHistory(current.book));
    });
  }
  async function resumeGoal(b: string) {
    clearAdjustment();
    stored.set(undefined);
    learning.set(undefined);
    courseHistory.set(undefined);
    const saved = await api.learningGoal(b);
    stored.set(saved);
    // Never cache a recommendation across sessions: an answer or a revision may have changed.
    if (saved.goal) learning.set(await api.learningPath(b, saved.goal));
  }
  function changeGoal(goal: string | null) {
    const current = savedGoal();
    if (!current || !leave()) return;
    safe(async () => {
      try {
        await api.changeGoal(current, goal);
      } catch (e) {
        // A concurrent writer or a lost receipt is not permission to retry with a new revision.
        if (!(e instanceof SessionChanged)) await resumeGoal(current.book);
        throw e;
      }
      await resumeGoal(current.book);
    });
  }
  function chooseGoal(goal: string) {
    const b = scope();
    if (!b || !leave()) return;
    safe(async () => {
      clearAdjustment();
      learning.set(undefined);
      learning.set(await api.learningPath(b, goal));
    });
  }
  function startRecommended() {
    const shown = path(), candidate = shown?.next;
    if (!shown || !candidate || !leave()) return;
    safe(async () => {
      const fresh = await api.learningPath(shown.book, shown.goal);
      learning.set(fresh);
      if (!fresh.next || fresh.next.activity !== candidate.activity || fresh.next.reason !== candidate.reason)
        throw Error("推荐已更新，请核对后再开始");
      const exercise = await query<Exercise>("activity", { id: fresh.next.activity });
      const a = activities().find((x) => x.id === candidate.activity && x.book === shown.book) ?? {
        id: candidate.activity, topic: candidate.topic, book: shown.book,
        kind: exercise.exercise.kind, step: candidate.reason, streak: 0, attempts: 0,
      };
      openExercise(a, exercise);
      practiceOrigin = { book: shown.book, goal: shown.goal };
    });
  }
  function learningPanel() {
    return (
      <View style={{ gap: 10 }}>
        <If when={!scope()}>
          <Text style={small}>打开笔记本后选择学习目标。</Text>
        </If>
        <If when={!!scope() && !goals().length}>
          <Text style={small}>本笔记本还没有学习主题。</Text>
        </If>
        <If when={!!savedGoal()?.goal}>
          <View style={row}>
            <View style={{ flex: 1 }}>
              <Button icon="circle-check" label={"已保存：" + savedGoal()?.goal} action={() => {
                const goal = savedGoal()?.goal;
                if (goal) chooseGoal(goal);
              }} />
            </View>
            <Button icon="x" label="清除目标" action={() => changeGoal(null)} />
          </View>
        </If>
        <If when={!!savedGoal()?.revision}>
          <Button icon="clock" label={shownHistory() ? "收起目标历史" : "目标历史"} action={() => showCourseHistory()} />
        </If>
        <If when={!!shownHistory()}>
          <View style={{ gap: 6 }}>
            <If when={!shownHistory()?.items.length}>
              <Text style={small}>暂无可恢复的历史版本。</Text>
            </If>
            <Each of={shownHistory()?.items ?? []} key={(item) => item.revision}>
              {(item) => (
                <If when={item().goal !== savedGoal()?.goal || (
                  shownHistory()?.items.find((v) => v.revision === savedGoal()?.revision)?.reason === "adjustment" &&
                  item().revision === shownHistory()?.items.find((v) => v.goal === savedGoal()?.goal &&
                    v.reason !== "adjustment")?.revision
                )} else={
                  <Text style={small}>{(item().goal ?? "未设定目标") +
                    (item().reason === "adjustment" ? " · 已调整顺序" : "") +
                    (item().revision === savedGoal()?.revision ? " · 当前" : item().reason === "restore" ? " · 已恢复" : "")}</Text>
                }>
                  <Button icon="rotate-ccw" label={item().goal === savedGoal()?.goal ? "恢复原顺序" :
                    "恢复：" + (item().goal ?? "未设定目标")} action={() => restoreCourse(item().revision)} />
                </If>
              )}
            </Each>
            <If when={shownHistory()?.before != null}>
              <Button icon="chevron-down" label="更早版本" action={() => showCourseHistory(true)} />
            </If>
          </View>
        </If>
        <Each of={goals().filter((topic) => topic !== savedGoal()?.goal)} key={(goal) => goal}>
          {(goal) => <Button icon="graduation-cap" label={"目标：" + goal()} action={() => chooseGoal(goal())} />}
        </Each>
        <If when={!!scope() && adjustmentNotice()?.book === scope()}>
          <Text style={small}>{adjustmentNotice()?.message}</Text>
        </If>
        <If when={!!path()}>
          <View style={{ backgroundColor: pale, borderRadius: 12, padding: 12, gap: 8 }}>
            <If when={savedGoal()?.goal !== path()?.goal}>
              <Text style={title}>{path()?.goal}</Text>
            </If>
            <If when={!!savedGoal() && savedGoal()?.goal !== path()?.goal &&
              !path()?.steps.some((step) => step.reason === "check_source")}>
              <Button icon="save" label="设为学习目标" action={() => {
                const goal = path()?.goal;
                if (goal) changeGoal(goal);
              }} />
            </If>
            <If when={!!path()?.next} else={
              <Text style={small}>{path()?.ready ? "目标已就绪，暂无推荐练习。" : "暂无可开始的练习，请检查关联资料。"}</Text>
            }>
              <Text style={small}>{path()?.next?.topic + " · " + reasonLabels[path()?.next?.reason ?? ""]}</Text>
              <Button primary icon="arrow-up-right" label="开始推荐练习" action={startRecommended} />
            </If>
            {adjustmentPanel()}
            <Each of={path()?.steps ?? []} key={(step) => step.topic}>
              {(step) => <Text style={small}>{
                step().topic + " · " + (step().blocked_by.length
                  ? "先完成 " + step().blocked_by.join("、")
                  : reasonLabels[step().reason] ?? step().reason)
              }</Text>}
            </Each>
          </View>
        </If>
      </View>
    );
  }
  const practicing = () => mode() === "答题";
  const scratch = signal(""),
    hideActivities = signal(false);
  function finishPractice() {
    if (busy()) return;
    const origin = practiceOrigin;
    practiceOrigin = undefined;
    mode.set("");
    if (origin?.book !== scope() || !origin) {
      studio.set("");
      return;
    }
    studio.set("学习计划");
    chooseGoal(origin.goal);
  }
  function openExercise(a: Activity, exercise: Exercise) {
    quiz.set(exercise);
    current.set(a);
    reply.set("");
    checks.set([]);
    result.set(undefined);
    if (!practicing()) hideActivities.set(false);
    scratch.set("");
    studio.set("");
    mode.set("答题");
  }
  function start(a: Activity) {
    if (!leave()) return;
    if (a.step === "check_source" || a.step === "locked") {
      error.set(a.step === "locked" ? "请先完成前置练习" : "来源版本已改变，请核对后重新制作练习");
      return;
    }
    safe(async () => {
      const exercise = await query<Exercise>("activity", { id: a.id });
      practiceOrigin = undefined;
      openExercise(a, exercise);
    });
  }
  function submit(value: unknown) {
    if (typeof value === "number" && (!reply().trim() || !Number.isFinite(value))) {
      error.set("请填写有效的数字答案");
      return;
    }
    if ((typeof value === "string" && !value.trim()) || (Array.isArray(value) && !value.length)) {
      error.set("请先作答");
      return;
    }
    safe(async () => {
      if (result()) return;
      result.set(await run<Answer>({ op: "submit", activity: current()!.id, reply: value }));
      await refresh();
    });
  }
  const cardQ = signal(""),
    cardA = signal("");
  function card() {
    safe(async () => {
      const d = selected().find((x) => x.kind === "note");
      if (!d || !cardQ().trim() || !cardA().trim()) throw Error("请勾选来源笔记，填写正反面");
      await run({
        op: "create_activity",
        activity: {
          source: d.id,
          rev: d.rev,
          topic: cardQ().slice(0, 40),
          prompt: cardQ(),
          explanation: cardA(),
          exercise: { kind: "flashcard", back: cardA() },
        },
      });
      cardQ.set("");
      cardA.set("");
      await refresh();
      studio.set("");
    });
  }
  function filtered() {
    const i = tools.indexOf(studio());
    return activities().filter((a) => {
      if (["locked", "check_source"].includes(a.step)) return false;
      if (i === 0 || i === 1) return (a.kind === "flashcard") === (i === 1);
      return i !== 3 || (!!a.attempts && !a.streak);
    });
  }
  const reviewHandoff = signal<ReviewContinuation | undefined>(undefined);
  const shownHandoff = () => reviewHandoff()?.book === scope() ? reviewHandoff() : undefined;
  const needsMaterial = () => shownHandoff()?.items.filter((item) =>
    ["verify_material", "need_material", "check_source"].includes(item.step)) ?? [];
  function checkHandoff(more = false) {
    const book = scope(), shown = shownHandoff();
    if (!book || (more && !shown?.after)) return;
    safe(async () => {
      const data = await api.reviewContinuation(book, more ? shown?.after ?? undefined : undefined);
      reviewHandoff.set({
        ...data, items: more && shown ? [...shown.items, ...data.items] : data.items,
      });
    });
  }
  function tool(i: number) {
    if (i === 3) {
      if (busy()) return;
      studio.set(tools[i]);
      checkHandoff();
      return;
    }
    if (i === 2) {
      const b = scope();
      if (busy()) return;
      studio.set(tools[i]);
      if (b) safe(() => resumeGoal(b));
      return;
    }
    if (i === 4 || i === 5) {
      if (archived()) {
        error.set("请先返回资料列表");
        return;
      }
      if (!book()) {
        error.set("请先打开一个笔记本");
        return;
      }
      if (i === 4) form("新建笔记");
      else studio.set(tools[i]);
      return;
    }
    studio.set(tools[i]);
  }
  function Divider() {
    let start = 0,
      initial = 0;
    return (
      <View
        style={{ width: 14, alignItems: "center", justifyContent: "center" }}
        hoverStyle={{ backgroundColor: pale }}
        onStartShouldSetResponder={() => true}
        onResponderGrant={(e) => {
          start = e.pageX;
          initial = paperWidth() / splitWidth();
        }}
        onResponderMove={(e) => {
          ratio.set(Math.max(0.4, Math.min(0.85, initial + (e.pageX - start) / splitWidth())));
          rememberReader(180);
        }}
      >
        <View style={{ width: 4, height: 42, borderRadius: 2, backgroundColor: "#ccd0e4" }} />
      </View>
    );
  }
  function Grip(p: { right: boolean }) {
    let x = 0,
      initial = 0;
    const size = p.right ? right : left;
    return (
      <View
        style={{ width: 10, borderRadius: 999 }}
        hoverStyle={{ backgroundColor: tokens.mistBlueSoft }}
        onStartShouldSetResponder={() => true}
        onResponderGrant={(e) => {
          x = e.pageX;
          initial = size();
        }}
        onResponderMove={(e) =>
          size.set(Math.min(width() * 0.34, Math.max(232, initial + (e.pageX - x) * (p.right ? -1 : 1))))
        }
      />
    );
  }
  function entry(d: Doc) {
    if (!archived()) {
      open(d);
      return;
    }
    if (!leave()) return;
    safe(async () => {
      await api.apply({ op: "archive", id: d.id, rev: d.rev, archived: false });
      await refresh(true);
    });
  }
  const narrow = () => width() < 930;
  const focusedReading = () => focused() && mode() === "阅读";
  const leftOn = () => !focusedReading() && !writing() && !guide() && !agent() && !practicing() && !paired() && showL() && (!narrow() || !showR()),
    rightOn = () =>
      practicing() ? !narrow() && !hideActivities() : !focusedReading() && !writing() && !guide() && !agent() && !paired() && showR() && (!narrow() || !showL());
  const solo = () => guideSolo() || (width() < 640 && (leftOn() || rightOn()));
  const suggestions = () =>
    archived()
      ? []
      : docs()
          .filter((x) => chosen().includes(x.id))
          .slice(0, 3);
  const doneActivities = () => activities().filter((a) => a.attempts > 0).length;
  const pendingActivities = () => activities().filter((a) => a.attempts === 0).length;
  const visualDoneCount = () =>
    defaultVisualExperiments.filter((ex) => !!visualUnderstood()[ex.id]).length;
  const masteryPct = () => {
    const total = activities().length + defaultVisualExperiments.length;
    if (!total) return 0;
    const done = doneActivities() + visualDoneCount();
    const scoreBoost = progress().possible > 0 ? progress().earned / progress().possible : 0;
    const raw = activities().length
      ? (doneActivities() / activities().length) * 0.65 + scoreBoost * 0.35
      : visualDoneCount() / defaultVisualExperiments.length;
    return Math.min(100, Math.round(raw * 100));
  };
  const studioFilteredActivities = () => {
    const f = studioFilter();
    if (f === "all") return activities();
    if (f === "flashcard") return activities().filter((a) => a.kind === "flashcard");
    if (f === "choice") return activities().filter((a) => a.kind === "multiple");
    if (f === "input") return activities().filter((a) => a.kind !== "flashcard" && a.kind !== "multiple");
    return [];
  };
  function closeGuide() {
    guide.set(undefined);
    agent.set(undefined);
    guidePaused.set(false);
    focusQuote.set("");
  }
  function clearTextSelection() {
    selectedText = "";
    selectionIssue = "";
    noteSelection = undefined;
    focusQuote.set("");
  }
  function movePart(index: number) {
    if (busy() || !fileParts()[index]) return;
    clearTextSelection();
    fileIndex.set(index);
  }
  function fileSelection(text: string, issue = "") {
    selectedText = text;
    selectionIssue = issue;
    if (text && text !== focusQuote()) focusQuote.set("");
  }
  const activeGuide = () => !!writing() || (!!(guide() || agent()) && !guidePaused());
  const paperGuide = () => activeGuide() && paired() && (writing() ?? guide() ?? agent())?.doc.id === pinned()?.id;
  const guideSolo = () => activeGuide() && width() < 840;
  const guideWidth = () => guideSolo() ? width() - 20 : Math.min(660, Math.floor(width() * 0.46));
  effect(() => {
    const g = guide() ?? agent();
    if (!g) return;
    const current = g.doc.id === pinned()?.id ? pinned() : note();
    if (mode() !== "阅读" || archived() || sessionInvalid() || reviewingReader() || historyOpen() ||
        scope() !== g.doc.book || current?.id !== g.doc.id || current.rev !== g.doc.rev ||
        !docs().some((d) => d.id === g.doc.id && d.rev === g.doc.rev && d.book === g.doc.book)) {
      closeGuide();
    }
  });
  function availableReader() {
    return !printMode() && mode() === "阅读" && !reviewingReader() && !historyOpen() && !archived() &&
      !!scope() && note()?.book === scope() && !sessionInvalid();
  }
  async function captureSource(d: Doc) {
    if (printMode()) throw Error("请先返回阅读模式选取原文。");
    if (d.book !== scope() || !availableReader()) throw Error("请从当前笔记本打开资料。");
    const pdf = page() && (pinned() ?? note())?.id === d.id ? page() : undefined;
    const current = fileParts()[fileIndex()];
    const part = pdf?.index ?? current?.part ?? 0;
    let text: string, selection: string, label: string | undefined;
    if (pdf) {
      selection = excerpt();
      const indexed = (await query<Part[]>("parts", { id: d.id, offset: part })).find((item) => item.part === part);
      if (!indexed) throw Error("当前 PDF 页没有索引文字，请先提取文本或进行 OCR。");
      text = indexed.text;
      label = indexed.label;
    } else if (d.kind === "file") {
      if (selectionIssue) throw Error(selectionIssue);
      if (!current) throw Error("这份文件尚无可读的索引文字。");
      text = current.text;
      label = current.label;
      selection = selectedText || focusQuote();
    } else {
      text = body();
      const range = noteSelection;
      selection = rendered() ? selectedText :
        range ? text.slice(Math.min(range.start, range.end), Math.max(range.start, range.end)) : "";
    }
    const quote = exactExcerpt(text, selection);
    if (!quote) throw Error("当前部分没有可读文字，请另选一段。");
    if (Array.from(quote).length > excerptLimit) throw Error("选文超过 8000 个字符，请划选较短的段落。");
    return {
      doc: d, label: partLabel(d.title, part, label), selected: !!selection.trim(),
      equations: !pdf && d.kind === "file" ? wordEquations(current, quote) : undefined,
      source: { id: d.id, rev: d.rev, part, quote },
    };
  }
  async function prepareGuide(d: Doc, goal?: string) {
    const seed = await captureSource(d);
    agent.set(undefined);
    guide.set({ ...seed, key: crypto.randomUUID(), goal });
    guidePaused.set(false);
  }
  effect(() => {
    if (mode() !== "工作空间设置") {
      settingsAgent.set(undefined);
      aiKeyInput.set("");
    }
  });
  function configureModel(resume?: AgentSeed) {
    if (!leave()) return;
    if (pendingReader !== undefined) rememberReader();
    windowInput.set("");
    batch(() => {
      form("工作空间设置");
      settingsAgent.set(resume);
    });
    if (config().ai_config) void loadAiSettings();
  }
  function beginAgent(fromComposer = false, fromPaper = false) {
    if (!leave()) return;
    if (agent()) {
      guidePaused.set(false);
      return;
    }
    const book = scope();
    const current = fromPaper ? pinned() : note();
    const items = fromComposer ? selected() : current ? [current] : [];
    if (!book || !items.length || archived()) return;
    void safe(async () => {
      const clips: Clip[] = [];
      let warning = "";
      if (fromComposer) {
        if (!await read({ ...items[0], exactRevision: true })) return;
        rememberReader();
        for (const d of items.slice(0,16)) {
          const first = (await agentPassages(d)).find((v) => v.text.trim());
          if (!first) continue;
          const clip = agentClip(d,first);
          if (Array.from(clip.source.quote).length <= excerptLimit) clips.push(clip);
        }
        warning = "每份资料预选第一段可读原文，最多 16 份。篇幅过长或无文字的资料请手动选段。";
      } else {
        try { clips.push(await captureSource(items[0])); }
        catch (e) {
          if (e instanceof SessionChanged) throw e;
          warning = selectionIssue || "当前部分无法直接添加。请划选较短的文字，或通过「选资料」指定其他段落。";
        }
      }
      const opened = fromPaper ? pinned() : note();
      if (!availableReader() || scope() !== book || opened?.id !== items[0].id || opened.rev !== items[0].rev) return;
      closeGuide();
      agent.set({ key: crypto.randomUUID(), doc: opened, goal: fromComposer ? question().trim() : "", clips, warning });
    });
  }
  async function showAgentSource({ doc, source }: Clip) {
    if (paired() && pinned()?.id === doc.id && pinned()?.rev === source.rev)
      return revealPaperQuote(doc, source.part, source.quote);
    if (!await read({ ...doc, exactRevision: true, initialPart: source.part, keepAgent: true })) return false;
    rememberReader();
    highlightPart(source.quote);
    return true;
  }
  function locateAgentSource(clip: Clip) {
    if (!leave() || !agent()) return;
    void safe(async () => {
      if (!await showAgentSource(clip)) return;
      if (guideSolo()) guidePaused.set(true);
    });
  }
  function writeFromAgent(clip: Clip, reference: WritingSeed["reference"]) {
    if (!agent() || !leave()) return;
    void safe(async () => {
      if (!await showAgentSource(clip)) return;
      writing.set({ ...clip, reference, selected: true, equations: wordEquations(fileParts()[fileIndex()], clip.source.quote) });
    });
  }
  async function openAgentNote(receipt: ResearchReceipt) {
    if (!agent() || !leave() || scope() !== receipt.book) return;
    await safe(async () => {
      if (await read({ ...receipt, title: "", kind: "note", exactRevision: true }, undefined, true)) rememberReader();
    });
  }
  function writeBeside(fromPaper = false) {
    const doc = fromPaper ? pinned() : note();
    if (!doc || !leave()) return;
    void safe(async () => {
      try {
        writing.set(await captureSource(doc));
      } catch (e) {
        if (e instanceof SessionChanged) throw e;
        // Writing a personal memo remains possible on a scan or a long page.
        writing.set({ doc, label: "未选取原文" });
        error.set("当前内容无法附加为摘录，仍可写下自己的笔记。");
      }
    });
  }
  function writeFromGuide(view: ReadingGuide, checked: number[]) {
    const seed = guide();
    if (!seed || !leave()) return;
    writing.set({ doc: seed.doc, label: seed.label, source: seed.source, guide: view, checked,
      equations: wordEquations(fileParts()[fileIndex()],seed.source.quote) });
  }
  function openWrittenNote(doc: Doc) {
    const beside = width() >= 930 ? reviewablePaper() : undefined;
    void safe(async () => {
      if (await read({ ...doc, exactRevision: true }, undefined, false, beside)) {
        writing.set(undefined);
        rememberReader();
      }
    });
  }
  function beginGuide(fromPaper = false, goal?: string) {
    const d = fromPaper ? pinned() ?? note() : note();
    if (!d || !leave()) return;
    if (guidePaused() && guide()?.doc.id === d.id) {
      guidePaused.set(false);
      return;
    }
    void safe(() => prepareGuide(d, goal));
  }
  function askFromSelection() {
    if (excerpt().trim()) beginGuide(true);
  }
  function chooseGuide(d?: Doc) {
    if (!leave()) return;
    const chosenDoc = d ?? (selected().length === 1 ? selected()[0] : undefined);
    if (!chosenDoc) {
      if (!selected().length) error.set("请先勾选要阅读的资料");
      else form("选择伴读资料");
      return;
    }
    const goal = question().trim();
    void safe(async () => {
      if (!await read({ ...chosenDoc, exactRevision: true })) return;
      rememberReader();
      await prepareGuide(note()!, goal);
    });
  }
  async function openPart(doc: Doc, part: number) {
    if (!await read({ ...doc, exactRevision: true, initialPart: part })) return false;
    rememberReader();
    return true;
  }
  async function revealPaperQuote(doc: Doc, part: number, quote: string) {
    const previous = page(), intent = ++readingIntent;
    const pdf = previous?.index === part ? previous : await reader.resumePage(doc, part);
    if (intent !== readingIntent || stop.signal.aborted || (pinned() ?? note())?.id !== doc.id) return false;
    if (pdf.index !== part) throw Error("原文页码已变化。");
    if (pdf !== previous) scrollOrigin = undefined;
    page.set(pdf);
    highlightPart(quote);
    rememberReader();
    return true;
  }
  function highlightPart(quote: string) {
    const pdf = page();
    if (pdf) {
      const loc = pdfLocation(pdf, quote);
      pick(-1);
      locateCitation(loc, pdf);
      if (!loc) error.set("已打开对应页，未能唯一定位引句，请对照原文核实。");
      return;
    }
    const text = fileParts()[fileIndex()]?.text ?? body();
    if (!quotedRange(text, quote)) throw Error("无法在此部分唯一定位该引句。");
    clearTextSelection();
    rendered.set(false);
    focusQuote.set(quote);
  }
  async function reopenGuide(id: string) {
    const book = scope();
    if (!book || archived()) return;
    const old = await api.readingGuide(book, id);
    const source = old.source;
    const doc = docs().find((d) => d.id === source.id && d.book === book && d.rev === source.rev);
    if (!doc || !await openPart(doc, source.part)) throw Error("伴读来源已更新或归档。");
    guide.set({
      key: crypto.randomUUID(), doc, saved: old,
      source: { id: doc.id, rev: doc.rev, part: source.part, quote: source.quote },
      label: partLabel(doc.title, source.part, fileParts()[fileIndex()]?.label),
    });
    guidePaused.set(false);
  }
  function locateGuide(g: ReadingGuide, quote: string) {
    if (!leave()) return;
    void safe(async () => {
      const { source } = await api.readingGuide(g.book, g.id);
      const d = guide()?.doc;
      if (!d || d.id !== source.id || d.rev !== source.rev || !source.quote.includes(quote))
        throw Error("伴读来源已变动，请重新打开。");
      if (d.kind === "file" && page()) {
        if (!await revealPaperQuote(d, source.part, quote)) return;
      } else {
        if (d.kind === "file") {
          const i = fileParts().findIndex((item) => item.part === source.part);
          if (i < 0) throw Error("来源原文已不可用。");
          fileIndex.set(i);
        }
        highlightPart(quote);
      }
      if (guideSolo()) guidePaused.set(true);
    });
  }
  effect(() => {
    if (mode() !== "阅读" || width() < 760) focused.set(false);
  });
  effect(() => {
    if (width() > 960 && !practicing()) return keymap.bind("mod+k", () => globalField?.focus(), { repeat: false });
  });
  effect(() => {
    if (!availableReader() || writing()) return;
    return keymap.bind({
      "alt+a": () => beginAgent(false, paired() && !!range().length),
      "alt+n": () => writeBeside(paired() && !!range().length),
      "alt+r": () => { if (width() >= 760 && !activeGuide() && !paired()) focused.set(!focused()); },
    }, { when: "notEditing", repeat: false });
  });
  function activityList(list: () => Activity[]) {
    return (
      <View style={{ gap: 7 }}>
        <Each of={list()} key={(a) => a.id}>
          {(a, i) => (
            <View
              role="button"
              onPress={() => {
                if (!practicing() || current()?.id !== a().id) start(a());
              }}
              style={{
                ...row,
                paddingHorizontal: 10,
                backgroundColor:
                  practicing() && current()?.id === a().id ? pale : "rgba(255, 255, 255, 0.88)",
                borderWidth: 1,
                borderColor:
                  practicing() && current()?.id === a().id ? tokens.mistBlueBorder : tokens.borderSubtle,
                paddingVertical: 10,
                borderRadius: 13,
                borderCurve: "continuous",
                gap: 11,
              }}
              hoverStyle={{ backgroundColor: "#FFFFFF", borderColor: tokens.mistBlueBorder }}
            >
              <View
                style={{
                  ...chip,
                  width: 36,
                  height: 36,
                  paddingHorizontal: 0,
                  borderRadius: 10,
                  backgroundColor: tints[i() % 3],
                }}
              >
                <Icon name={glyphs[i() % 3]} color={colors[i() % 3]} size={18} />
              </View>
              <View style={{ flex: 1, gap: 3 }}>
                <Text style={{ numberOfLines: 1, fontSize: 13.5, fontWeight: 600, color: ink }}>
                  {a().topic}
                </Text>
                <Text style={{ ...small, fontSize: 11.5, ...tabularNums }}>
                  {a().step === "check_source"
                    ? "需核对来源"
                    : a().step === "locked"
                      ? "等待前置练习"
                      : a().step === "review"
                        ? "到期复习"
                        : a().attempts
                          ? "已练习 " + a().attempts + " 次  ·  连续答对 " + a().streak + " 次"
                          : "未开始  ·  " + (books().find((b) => b.id === a().book)?.title || "练习")}
                </Text>
              </View>
              <Icon name="chevron-right" size={15} color={tokens.tertiary} />
            </View>
          )}
        </Each>
        <If when={!list().length}>
          <Text style={small}>暂无学习活动</Text>
        </If>
      </View>
    );
  }
  return (
    <View
      style={{
        flex: 1,
        backgroundColor: tokens.canvas,
        backgroundImage: tokens.ambientAura,
      }}
      onLayout={(e) => width.set(e.bounds.size.width)}
    >
      <View
        desktop={{ windowDrag: true }}
        style={{
          ...row,
          height: Math.max(48, desktopAvailable ? windowTitleBar().height : 48),
          paddingLeft: 12 + (desktopAvailable ? windowTitleBar().left : 0),
          paddingRight: 12 + (desktopAvailable ? windowTitleBar().right : 0),
          gap: width() < 560 ? 3 : 8,
          backgroundColor: tokens.glassHeader,
          glassEffect: "regular",
          glassTintColor: tokens.glassTint,
          backdropFilter: "blur(22px) saturate(165%)",
          borderBottomWidth: 1,
          borderColor: tokens.borderSubtle,
          boxShadow: "inset 0 1px 0 rgba(255, 255, 255, 0.90)",
        }}
      >
        <View
          role="button"
          testID="library-home"
          accessibilityLabel="格物，返回全部笔记本"
          tooltip={tip("格物 · 返回全部笔记本")}
          onPress={() => change()}
          style={{ ...row, height: 34, paddingHorizontal: 8, borderRadius: 10, gap: 7 }}
          hoverStyle={{ backgroundColor: "rgba(28, 33, 48, 0.05)" }}
        >
          <Logo size={24} />
          <If when={width() >= 560}>
            <Text style={{ fontSize: 13.5, fontWeight: 650, color: ink }}>格物</Text>
          </If>
        </View>
        <If when={width() >= 560}><Text style={{ fontSize: 14, color: tokens.tertiary }}>/</Text></If>
        <View
          role="button"
          onPress={() => form("切换笔记本")}
          style={{ ...row, height: 32, paddingHorizontal: 9, gap: 6, borderRadius: 10 }}
          hoverStyle={{ backgroundColor: "rgba(28, 33, 48, 0.05)" }}
        >
          <View
            style={{
              width: 8,
              height: 8,
              borderRadius: 999,
              backgroundColor: scope() ? tokens.mistBlue : tokens.lavender,
            }}
          />
          <Text style={{ numberOfLines: 1, fontSize: 13, fontWeight: 550, maxWidth: Math.max(46, Math.min(196, width() - 322)), color: ink }}>
            {heading()}
          </Text>
          <Icon name="chevron-down" size={14} color={tokens.tertiary} />
        </View>
        <If when={width() > 960 && !practicing()}>
          <View style={{ flex: 1, minWidth: 0, alignItems: "center", paddingHorizontal: 10 }}>
            <View
              style={{
                ...row,
                width: "100%",
                maxWidth: 340,
                height: 32,
                paddingHorizontal: 11,
                borderRadius: 999,
                backgroundColor: "rgba(255, 255, 255, 0.78)",
                borderWidth: 1,
                borderColor: tokens.borderSubtle,
                gap: 6,
              }}
            >
              <Icon name="search" size={14} color={tokens.tertiary} />
              <Input
                style={{ flex: 1, fontSize: 12.5, color: ink }}
                ref={globalField}
                placeholder="搜索文献、笔记或概念…"
                value={globalSearch()}
                onChange={(e) => {
                  globalSearch.set(e.value);
                  filter.set(e.value);
                }}
                onSubmit={(e) => {
                  const q = e.text.trim();
                  if (q) send(q);
                }}
              />
              <View
                style={{
                  paddingHorizontal: 5,
                  paddingVertical: 1,
                  borderRadius: 5,
                  backgroundColor: "rgba(118, 134, 174, 0.10)",
                  borderWidth: 1,
                  borderColor: tokens.borderSubtle,
                }}
              >
                <Text style={{ fontSize: 10, color: tokens.tertiary }}>{keymap.label("mod+k")}</Text>
              </View>
            </View>
          </View>
        </If>
        <If when={width() <= 960 || practicing()}>
          <View style={{ flex: 1 }} />
        </If>
        <If when={width() > 740}>
          <View style={{ ...row, gap: 5 }}>
            <View
              style={{
                width: 7,
                height: 7,
                borderRadius: 999,
                backgroundColor: busy() ? tokens.lavender : tokens.emerald,
              }}
            />
            <Text style={{ fontSize: 12, color: muted }}>
              {busy() ? "处理中…" : dirty() ? draftState() : config().demo ? "本地示例库" : "本地工作库"}
            </Text>
          </View>
        </If>
        <View
          role="button"
          accessibilityLabel="查看学习进度"
          tooltip={tip("查看学习进度明细")}
          onPress={() => progressOpen.set(!progressOpen())}
          style={{
            ...row,
            height: 30,
            paddingHorizontal: width() < 560 ? 6 : 10,
            borderRadius: 999,
            backgroundColor: "rgba(255, 255, 255, 0.84)",
            borderWidth: 1,
            borderColor: progressOpen() ? tokens.lavenderBorder : tokens.borderSubtle,
            gap: 7,
          }}
          hoverStyle={{ borderColor: tokens.lavenderBorder }}
        >
          <View style={{ display: width() < 560 ? "none" : "flex", width: 48, height: 5, borderRadius: 999, backgroundColor: "rgba(118, 134, 174, 0.18)", overflow: "hidden" }}>
            <View
              style={{
                height: 5,
                borderRadius: 999,
                backgroundImage: tokens.brandGradient,
                width: (masteryPct() + "%") as `${number}%`,
              }}
            />
          </View>
          <Text style={{ fontSize: 11.5, fontWeight: 650, color: ink, ...tabularNums }}>
            {masteryPct() + "%"}
          </Text>
        </View>
        <If when={recovery().length > 0}>
          <Button icon="clock" label={"待恢复 " + recovery().length} action={listRecovery} />
        </If>
        <View style={{ ...row, gap: 3, paddingLeft: 6, borderLeftWidth: 1, borderColor: tokens.divider }}>
          <If when={!practicing() && !paired()}>
            <View
              role="button"
              accessibilityLabel="切换左栏"
              tooltip={tip("显示 / 收起左栏（资料与笔记）")}
              onPress={() => {
                if (writing() || (busy() && (guide() || agent()))) return;
                const next = !leftOn();
                if (guide() || agent()) closeGuide();
                focused.set(false);
                showL.set(next);
                if (next && narrow()) showR.set(false);
              }}
              style={{
                width: 30,
                height: 30,
                borderRadius: 8,
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: leftOn() ? pale : "#ffffff00",
                borderWidth: 1,
                borderColor: leftOn() ? tokens.mistBlueBorder : "transparent",
              }}
              hoverStyle={{ backgroundColor: pale }}
            >
              <Icon name="panel-left" size={16} color={leftOn() ? violet : muted} />
            </View>
          </If>
          <If when={!paired() && (!practicing() || !narrow())}>
            <View
              role="button"
              accessibilityLabel="切换右栏"
              tooltip={tip("显示 / 收起右栏（对话与 Studio）")}
              onPress={() => {
                if (practicing()) {
                  hideActivities.set(!hideActivities());
                  return;
                }
                if (writing() || (busy() && (guide() || agent()))) return;
                const next = !rightOn();
                if (guide() || agent()) closeGuide();
                focused.set(false);
                showR.set(next);
                if (next && narrow()) showL.set(false);
              }}
              style={{
                width: 30,
                height: 30,
                borderRadius: 8,
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: rightOn() ? pale : "#ffffff00",
                borderWidth: 1,
                borderColor: rightOn() ? tokens.mistBlueBorder : "transparent",
              }}
              hoverStyle={{ backgroundColor: pale }}
            >
              <Icon name="panel-right" size={16} color={rightOn() ? violet : muted} />
            </View>
          </If>
          <Button
            icon="settings"
            accessibleLabel="工作空间设置"
            action={() => configureModel()}
          />
        </View>
      </View>
      <If when={progressOpen()}>
        <Overlay
          style={{
            position: "fixed",
            top: 54,
            right: 14,
            width: 272,
          }}
        >
          <View style={{ ...glassStrongStyle, padding: 14, gap: 10 }}>
            <View style={{ ...row, justifyContent: "space-between" }}>
              <Text style={{ fontSize: 13, fontWeight: 650, color: ink }}>学习进度概览</Text>
              <View style={{ paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999, backgroundColor: tokens.lavenderSoft }}>
                <Text style={{ fontSize: 10.5, fontWeight: 600, color: tokens.lavenderText }}>
                  {scope() ? "当前笔记本" : "全局汇总"}
                </Text>
              </View>
            </View>
            <View style={{ gap: 7 }}>
              <View style={{ ...row, justifyContent: "space-between" }}>
                <Text style={small}>{scope() ? "资料与笔记" : "笔记本数量"}</Text>
                <Text style={{ fontSize: 12.5, fontWeight: 600, color: ink, ...tabularNums }}>
                  {docs().length + (scope() ? " 份" : " 本")}
                </Text>
              </View>
              <View style={{ ...row, justifyContent: "space-between" }}>
                <Text style={small}>Studio 练习完成</Text>
                <Text style={{ fontSize: 12.5, fontWeight: 600, color: ink, ...tabularNums }}>
                  {doneActivities() + " / " + activities().length}
                </Text>
              </View>
              <View style={{ ...row, justifyContent: "space-between" }}>
                <Text style={small}>交互图解已理解</Text>
                <Text style={{ fontSize: 12.5, fontWeight: 600, color: tokens.lavenderText, ...tabularNums }}>
                  {visualDoneCount() + " / " + defaultVisualExperiments.length}
                </Text>
              </View>
              <View style={{ ...row, justifyContent: "space-between" }}>
                <Text style={small}>累计得分</Text>
                <Text style={{ fontSize: 12.5, fontWeight: 600, color: violet, ...tabularNums }}>
                  {progress().earned + " / " + progress().possible}
                </Text>
              </View>
            </View>
            <View style={{ alignItems: "flex-end" }}>
              <Button icon="x" label="关闭" action={() => progressOpen.set(false)} />
            </View>
          </View>
        </Overlay>
      </If>
      <If when={!!connection()}>
        <Text style={{ padding: 10, color: tokens.dangerText }}>{connection()}</Text>
      </If>
      <If when={!!error()}>
        <View
          style={{
            ...row,
            marginHorizontal: 14,
            marginTop: 8,
            paddingHorizontal: 14,
            paddingVertical: 6,
            backgroundColor: tokens.dangerBg,
            borderWidth: 1,
            borderColor: "rgba(243, 166, 192, 0.45)",
            borderRadius: 12,
            borderCurve: "continuous",
          }}
        >
          <Text style={{ ...field, fontSize: 13.5, color: tokens.dangerText }}>{error()}</Text>
          <Button icon="x" action={() => error.set("")} />
        </View>
      </If>
      <View style={{ flex: 1, flexDirection: "row", padding: 10, gap: 0 }}>
        <If when={leftOn()}>
          <View style={{ ...glassPanel, width: solo() ? width() - 20 : Math.min(left(), width() * 0.32) }}>
            <View style={h}>
              <Text style={title}>{scope() ? "资料" : "笔记本"}</Text>
              <View style={{ paddingHorizontal: 7, paddingVertical: 2, borderRadius: 999, backgroundColor: pale }}>
                <Text style={{ fontSize: 11.5, color: violet, fontWeight: 650, ...tabularNums }}>{docs().length}</Text>
              </View>
              <View style={{ flex: 1 }} />
              <Button icon="panel-left" action={() => showL.set(false)} />
            </View>
            <View style={{ paddingHorizontal: 12, paddingTop: 11, gap: 9 }}>
              <View
                role="button"
                onPress={() => (book() ? upload() : form("新建笔记本"))}
                style={{
                  ...chip,
                  backgroundColor: pale,
                  borderWidth: 1,
                  borderColor: tokens.mistBlueBorder,
                  height: 38,
                  borderRadius: 12,
                }}
                hoverStyle={{ backgroundColor: tokens.mistBlueHover }}
              >
                <Icon name="plus" size={16} color={violet} />
                <Text style={{ fontSize: 13.5, color: violet, fontWeight: 600 }}>
                  {scope() ? "添加资料" : "新建笔记本"}
                </Text>
              </View>
              <View
                style={{
                  ...row,
                  borderRadius: 999,
                  height: 34,
                  backgroundColor: "rgba(255, 255, 255, 0.80)",
                  borderWidth: 1,
                  borderColor: tokens.borderSubtle,
                  paddingHorizontal: 11,
                }}
              >
                <Icon name="search" size={14} color={tokens.tertiary} />
                <Input
                  style={{ ...field, fontSize: 13 }}
                  placeholder={scope() ? "搜索资料" : "搜索笔记本"}
                  value={filter()}
                  onChange={(e) => filter.set(e.value)}
                />
              </View>
            </View>
            <Checkbox
              checked={!!docs().length && chosen().length === docs().length}
              focusVisibleStyle={toolFocus}
              style={{ ...row, paddingHorizontal: 16, height: 42 }}
              onChange={() => chosen.set(chosen().length === docs().length ? [] : docs().map((d) => d.id))}
            >
              <Text style={{ ...small, fontSize: 12, flex: 1 }}>
                {archived() ? "点击恢复归档" : scope() ? "选择全部资料" : "选择全部笔记本"}
              </Text>
              <Box on={!!docs().length && chosen().length === docs().length} />
            </Checkbox>
            <Scroll style={{ flex: 1 }}>
              <View style={{ paddingHorizontal: 10, gap: 4, paddingBottom: 8 }}>
                <Each
                  of={docs().filter((d) => d.title.toLowerCase().includes(filter().toLowerCase()))}
                  key={(d) => d.id}
                >
                  {(d, i) => (
                    <View
                      style={{
                        ...row,
                        borderRadius: 12,
                        borderCurve: "continuous",
                        paddingLeft: 8,
                        height: 48,
                        gap: 0,
                        borderWidth: 1,
                        borderColor:
                          mode() === "阅读" && note()?.id === d().id ? tokens.mistBlueBorder : "transparent",
                        backgroundColor:
                          mode() === "阅读" && note()?.id === d().id ? "rgba(255, 255, 255, 0.94)" : "transparent",
                        boxShadow:
                          mode() === "阅读" && note()?.id === d().id
                            ? "0 2px 8px rgba(42, 58, 102, 0.06)"
                            : undefined,
                      }}
                      hoverStyle={{ backgroundColor: "rgba(255, 255, 255, 0.62)" }}
                    >
                      <BaseButton onPress={() => entry(d())} tooltip={hint(d().title)}
                        focusVisibleStyle={toolFocus} activeStyle={{ opacity: 0.75 }}
                        style={{ ...row, flex: 1, minWidth: 0, height: 44, gap: 9, borderRadius: 8 }}>
                        <FileBadge doc={d()} />
                        <Text style={{ ...field, fontSize: 13.5, lineHeight: 18,
                          fontWeight: mode() === "阅读" && note()?.id === d().id ? 650 : 500, numberOfLines: 2 }}>
                          {d().title}
                        </Text>
                      </BaseButton>
                      <Checkbox checked={chosen().includes(d().id)} accessibilityLabel={"勾选 " + d().title}
                        style={{ padding: 9, borderRadius: 8 }} focusVisibleStyle={toolFocus}
                        onChange={() => chosen.set(toggle(chosen(),d().id))}>
                        <Box on={chosen().includes(d().id)} />
                      </Checkbox>
                    </View>
                  )}
                </Each>
              </View>
            </Scroll>
            <If when={!scope()}>
              <View
                style={{
                  marginHorizontal: 10,
                  marginBottom: 8,
                  padding: 11,
                  borderRadius: 12,
                  borderCurve: "continuous",
                  backgroundColor: "rgba(255, 255, 255, 0.74)",
                  borderWidth: 1,
                  borderColor: tokens.borderSubtle,
                  gap: 4,
                }}
              >
                <View style={{ ...row, gap: 6 }}>
                  <View style={{ width: 7, height: 7, borderRadius: 999, backgroundColor: tokens.emerald }} />
                  <Text style={{ fontSize: 12, fontWeight: 600, color: ink }}>本地优先模式已就绪</Text>
                </View>
                <Text style={{ fontSize: 11, lineHeight: 16, color: muted }}>
                  无需配置模型也可阅读文献、写 Markdown 笔记并双向回跳原文。
                </Text>
              </View>
            </If>
            <If when={!!scope()}>
              <View
                style={{
                  marginHorizontal: 10,
                  marginBottom: 8,
                  padding: 10,
                  borderRadius: 12,
                  borderCurve: "continuous",
                  backgroundColor: "rgba(255, 255, 255, 0.76)",
                  borderWidth: 1,
                  borderColor: tokens.borderSubtle,
                  gap: 6,
                }}
              >
                <View style={{ ...row, justifyContent: "space-between" }}>
                  <Text style={{ fontSize: 11.5, fontWeight: 550, color: muted }}>本笔记本进度</Text>
                  <Text style={{ fontSize: 11.5, fontWeight: 650, color: tokens.mistBlue, ...tabularNums }}>
                    {masteryPct() + "%"}
                  </Text>
                </View>
                <Meter label="本笔记本进度" value={masteryPct()} />
              </View>
            </If>
            <View style={{ ...row, borderTopWidth: 1, borderColor: tokens.divider, padding: 9 }}>
              <Button
                icon="archive"
                label={archived() ? "返回列表" : "归档"}
                action={() => {
                  if (!leave()) return;
                  archived.set(!archived());
                  mode.set("");
                  safe(() => refresh(true));
                }}
              />
              <View style={{ flex: 1 }} />
              <If when={!!scope()}>
                <Button icon="square-pen" label="写笔记" action={() => availableReader() ? writeBeside() : form("新建笔记")} />
              </If>
            </View>
          </View>
          <Grip right={false} />
        </If>
        <If when={paired() && !guideSolo() && (activeGuide() ? paperGuide() : !narrow())}>
          <View style={{ ...panel, width: paperGuide() ? width() - guideWidth() - 30 : paperWidth() }}>
            <View style={h}>
              <Icon name="book-open" color={violet} size={21} />
              <Text style={{ ...title, flex: 1 }}>{pinned()?.title}</Text>
              <PdfZoomControls />
              <If when={!reviewingReader()}>
                <Button icon="x" label="结束分屏" action={unpin} />
              </If>
            </View>
            <View style={{ flex: 1, paddingHorizontal: 9, paddingBottom: 6, gap: 4 }}>
              <Paper
                whole={wholePage()}
                zoom={zoomPercent()}
                toggleZoom={togglePdfZoom}
                viewOrigin={viewOrigin}
                moved={recordPdfScroll}
                citationFocus={citationFocus()}
                didReveal={didRevealCitation}
                page={page()!}
                highlights={highlights()}
                pick={pick}
              />
              <View style={{ ...row, paddingTop: 4 }}>
                <Button icon="minus" action={() => navigate(-1)} />
                <View
                  style={{
                    paddingHorizontal: 9,
                    paddingVertical: 3,
                    borderRadius: 999,
                    backgroundColor: tokens.paperSubtle,
                    borderWidth: 1,
                    borderColor: tokens.borderSubtle,
                  }}
                >
                  <Text style={{ ...small, fontWeight: 600, ...tabularNums }}>
                    {(page()?.index ?? 0) + 1 + " / " + page()?.pages}
                  </Text>
                </View>
                <Button icon="plus" action={() => navigate(1)} />
                <Text style={{ ...small, flex: 1 }}>
                  {paperWidth() > 640
                    ? range().length
                      ? selectedWords().length + " 个词块已选中"
                      : page()?.words.length
                        ? "点击首尾词选取原文"
                        : "本页只读"
                    : ""}
                </Text>
                <If when={!reviewingReader() && range().length > 0}>
                  <View
                    style={{
                      ...row,
                      gap: 4,
                      paddingHorizontal: 6,
                      paddingVertical: 3,
                      borderRadius: 999,
                      backgroundColor: tokens.glassStrong,
                      borderWidth: 1,
                      borderColor: tokens.mistBlueBorder,
                      boxShadow: "0 6px 18px rgba(34, 48, 86, 0.10)",
                    }}
                  >
                    <Button
                      primary
                      icon="pencil-line"
                      label={dirty() ? "保存并引用" : "引用到笔记"}
                      action={appendSelection}
                    />
                    <Button icon="sparkles" label="问 AI" action={askFromSelection} />
                    <If when={!activeGuide()}>
                      <Tool icon="network" label={paperWidth() > 570 ? "Agent" : undefined} name="用 PDF 选文启动 Agent"
                        onPress={() => beginAgent(false,true)} kind="subtle" />
                    </If>
                  </View>
                </If>
              </View>
            </View>
          </View>
          <If when={!activeGuide()}><Divider /></If>
        </If>
        <If when={practicing()}>
          <View style={{ ...panel, flex: 1, minWidth: 0 }}>
            <View style={{ ...h, borderBottomWidth: 1, borderColor: line }}>
              <Icon
                name={quiz()?.exercise.kind === "flashcard" ? "layers" : "list-checks"}
                color={violet}
                size={22}
              />
              <Text style={title}>{quiz()?.exercise.kind === "flashcard" ? "学习卡片" : "练习测试"}</Text>
              <View style={{ flex: 1 }} />
              <Button icon="x" label="退出练习" action={finishPractice} />
            </View>
            <Scroll style={{ flex: 1 }}>
              <View style={{ paddingHorizontal: width() < 700 ? 18 : 48, paddingVertical: 36, gap: 24 }}>
                <Text style={{ color: violet, fontSize: 17, fontWeight: 600 }}>{current()?.topic}</Text>
                <Text
                  style={{ fontSize: width() < 700 ? 22 : 28, lineHeight: 42, fontWeight: 650, color: ink }}
                >
                  {quiz()?.prompt}
                </Text>
                <If
                  when={!!result()}
                  else={
                    <View style={{ gap: 14 }}>
                      <If
                        when={quiz()?.exercise.kind === "flashcard"}
                        else={
                          <View style={{ gap: 16 }}>
                            <If
                              when={quiz()?.exercise.kind === "multiple"}
                              else={
                                <Input
                                  style={{
                                    height: 60,
                                    fontSize: 19,
                                    borderWidth: 1,
                                    borderColor: "#c9c6f0",
                                    borderRadius: 12,
                                    backgroundColor: "#f8f8ff",
                                    padding: 16,
                                  }}
                                  value={reply()}
                                  onChange={(e) => reply.set(e.value)}
                                  placeholder="填写答案"
                                />
                              }
                            >
                              <Each of={quiz()?.exercise.choices ?? []}>
                                {(c, i) => (
                                  <View
                                    style={{
                                      ...row,
                                      padding: 16,
                                      borderRadius: 12,
                                      backgroundColor: checks().includes(i()) ? pale : "#f7f8fc",
                                    }}
                                    onPress={() =>
                                      checks.set(
                                        checks().includes(i())
                                          ? checks().filter((v) => v !== i())
                                          : [...checks(), i()],
                                      )
                                    }
                                  >
                                    <Box on={checks().includes(i())} />
                                    <Text style={field}>{c()}</Text>
                                  </View>
                                )}
                              </Each>
                            </If>
                            <Text style={{ ...title, fontSize: 16 }}>演算草稿</Text>
                            <Input
                              multiline
                              value={scratch()}
                              onChange={(e) => scratch.set(e.value)}
                              placeholder="写下解题思路，仅本题可见，不参与评分"
                              style={{
                                height: 144,
                                fontSize: 16,
                                lineHeight: 26,
                                padding: 16,
                                borderRadius: 12,
                                borderWidth: 1,
                                borderColor: line,
                              }}
                            />
                            <Button
                              primary
                              icon="check"
                              label="提交答案"
                              action={() =>
                                submit(
                                  quiz()?.exercise.kind === "multiple"
                                    ? checks()
                                    : quiz()?.exercise.kind === "polynomial"
                                      ? Number(reply())
                                      : reply(),
                                )
                              }
                            />
                          </View>
                        }
                      >
                        <If
                          when={!!quiz()?.back}
                          else={
                            <Button
                              primary
                              icon="layers"
                              label="翻看答案"
                              action={() =>
                                safe(async () => {
                                  quiz.set({
                                    ...quiz()!,
                                    ...(await query<{ back: string }>("activity", {
                                      id: current()?.id,
                                      reveal: true,
                                    })),
                                  });
                                })
                              }
                            />
                          }
                        >
                          <Text style={title}>{quiz()?.back}</Text>
                          <Button primary icon="check" label="记住了" action={() => submit(true)} />
                          <Button icon="rotate-ccw" label="还需复习" action={() => submit(false)} />
                        </If>
                      </If>
                    </View>
                  }
                >
                  <If when={quiz()?.exercise.kind !== "flashcard"}>
                    <Text style={title}>
                      {"你的答案  ·  " +
                        (quiz()?.exercise.kind === "multiple"
                          ? checks()
                              .map((i) => quiz()?.exercise.choices?.[i])
                              .join("、")
                          : reply())}
                    </Text>
                  </If>
                  <View
                    style={{
                      gap: 12,
                      padding: 20,
                      borderRadius: 16,
                      borderCurve: "continuous",
                      borderWidth: 1,
                      borderColor: result()?.correct ? tokens.mistBlueBorder : "rgba(243, 166, 192, 0.45)",
                      backgroundColor: result()?.correct ? tokens.mistBlueSoft : tokens.blushSoft,
                    }}
                  >
                    <Text
                      style={{
                        ...title,
                        color: result()?.correct ? tokens.mistBlueText : tokens.blushText,
                      }}
                    >
                      {result()?.correct ? "回答正确" : "加入复习"}
                    </Text>
                    <Text style={{ fontSize: 16.5, lineHeight: 28, color: ink }}>{result()?.explanation}</Text>
                  </View>
                  <If when={!!scratch().trim()}>
                    <Text style={small}>演算草稿</Text>
                    <Text style={{ fontSize: 16, lineHeight: 26, color: ink }}>{scratch()}</Text>
                  </If>
                  <Button icon="rotate-ccw" label="再练一次" action={() => start(current()!)} />
                  <Button primary icon="check" label="完成" action={finishPractice} />
                </If>
              </View>
            </Scroll>
          </View>
        </If>
        <If when={!solo() && !practicing() && !paperGuide()}>
          <View style={{ ...panel, flex: 1, minWidth: 0 }}>
            <View style={{ ...h, paddingHorizontal: width() < 530 ? 10 : 15, gap: width() < 530 ? 3 : 8 }}>
              <If when={mode() === "阅读" && !!note() && !reviewingReader()} else={<Icon name={mode() === "工作空间设置" ? "settings" : "message-square"} color={violet} size={20} />}>
                <FileBadge doc={note()!} small />
              </If>
              <Text style={title}>{reviewingReader() ? "审阅稿" : paired() ? "笔记" : mode() || "对话"}</Text>
              <View style={{ flex: 1 }} />
              <If when={mode() === "阅读" && !paired() && !activeGuide() && !reviewingReader() && !historyOpen() && width() >= 760}>
                <Tool name={focusedReading() ? "退出专注阅读" : "专注阅读"} icon="maximize-2"
                  label={readerSpan() > 660 && note()?.kind === "file" && !singlePage() ? (focusedReading() ? "退出专注" : "专注阅读") : undefined}
                  tip={"切换专注阅读 · " + keymap.label("alt+r")} selected={focusedReading()}
                  onPress={() => focused.set(!focused())} />
              </If>
              <If when={!reviewingReader() && singlePage() && mode() === "阅读"}>
                <PdfZoomControls />
              </If>
              <If when={!reviewingReader() && mode() === "阅读" && note()?.kind === "note" && !historyOpen()}>
                <Button icon="clock" label={width() < 470 ? undefined : "历史"} accessibleLabel="历史" action={openHistory} />
                <Button
                  icon="book-open"
                  label={rendered() ? "编辑" : "预览"}
                  action={() => {
                    if (!busy() && !noteComposing) {
                      clearTextSelection();
                      rendered.set(!rendered());
                    }
                  }}
                />
                <If when={!paired()}>
                  <Button icon="layers" label={width() < 470 ? undefined : "引用 " + links().length}
                    accessibleLabel={"引用 " + links().length} action={showLinks} />
                </If>
                <If when={paired() && narrow()}>
                  <Button icon="x" label="结束分屏" action={unpin} />
                </If>
              </If>
              <If when={threads().length > 0 && !mode()}>
                <Button icon="clock" action={() => form("对话历史")} />
              </If>
              <If when={canReviewResearch() && !reviewingResearch() &&
                (!mode() || mode() === "对话历史" || !!reviewablePaper())}>
                <Button icon="file-text" label="审阅稿" action={openResearchReview} />
              </If>
              <If
                when={!!mode()}
                else={
                  <Button
                    icon="plus"
                    label="新建对话"
                    action={() => {
                      parent.set(undefined);
                      question.set("");
                      chosen.set(docs().map((d) => d.id));
                      form("新建对话");
                    }}
                  />
                }
              >
                <If when={reviewingReader()} else={
                  <Button icon={settingsAgent() ? "chevron-left" : "x"} label={settingsAgent() ? "返回 Agent" : dirty() ? "放弃编辑" : ""} action={closeEditor}
                    accessibleLabel={mode() === "工作空间设置" ? "关闭工作空间设置" : undefined} />
                }>
                  <Button icon="x" label="返回阅读" action={closeResearchReview} />
                </If>
              </If>
            </View>
            <If
              when={mode() === "阅读" && !reviewingReader()}
              else={
                <Scroll style={{ flex: 1 }}>
                  <View style={{ paddingHorizontal: 22, paddingTop: 14, paddingBottom: 18, gap: 16 }}>
                    <If when={!mode()}>
                      <View
                        style={{
                          borderRadius: 16,
                          borderCurve: "continuous",
                          overflow: "hidden",
                          borderWidth: 1,
                          borderColor: tokens.borderSubtle,
                        }}
                      >
                        <Landscape />
                      </View>
                      <View style={{ gap: 8 }}>
                        <View
                          style={{
                            ...row,
                            alignSelf: "flex-start",
                            paddingHorizontal: 10,
                            paddingVertical: 3,
                            borderRadius: 999,
                            backgroundColor: tokens.lavenderSoft,
                            gap: 5,
                          }}
                        >
                          <Icon name="sparkles" size={12} color={tokens.lavenderText} />
                          <Text style={{ fontSize: 11, fontWeight: 600, color: tokens.lavenderText }}>
                            探究万物，知其所以然
                          </Text>
                        </View>
                        <Text style={{ fontSize: 21, fontWeight: 650, color: ink }}>{heading()}</Text>
                        <Text style={{ ...small, fontSize: 13.5, ...tabularNums }}>
                          {docs().length +
                            (scope() ? " 份资料" : " 个笔记本") +
                            "    ·    " +
                            activities().length +
                            " 个学习活动"}
                        </Text>
                      </View>
                      <Text style={{ fontSize: 14.5, lineHeight: 24, color: tokens.secondary }}>
                        {scope()?.endsWith("000000000064") && config().demo
                          ? "从函数与极限出发，理解导数、微分与积分之间的联系，探索微积分如何描述变化与累积。"
                          : scope()
                            ? "选择左侧资料，在这里查找内容，或前往 Studio 进行交互式练习与图解实验。"
                            : "各笔记本的阅读、笔记与 Studio 练习记录会自动汇总到这里。"}
                      </Text>
                      <View style={{ flexDirection: "row", gap: 10, flexWrap: "wrap" }}>
                        <View
                          style={{
                            ...row,
                            flex: 1,
                            minWidth: 112,
                            padding: 11,
                            borderRadius: 13,
                            borderCurve: "continuous",
                            backgroundColor: "#F7F9FE",
                            borderWidth: 1,
                            borderColor: tokens.borderSubtle,
                          }}
                        >
                          <View
                            style={{
                              width: 32,
                              height: 32,
                              borderRadius: 9,
                              backgroundColor: tokens.mistBlueSoft,
                              alignItems: "center",
                              justifyContent: "center",
                            }}
                          >
                            <Icon name="file-text" size={16} color={tokens.mistBlueText} />
                          </View>
                          <View style={{ flex: 1, gap: 2 }}>
                            <Text style={{ fontSize: 13.5, fontWeight: 650, color: ink, ...tabularNums }}>
                              {docs().length + (scope() ? " 份资料" : " 个笔记本")}
                            </Text>
                            <Text style={{ fontSize: 11, color: muted }}>双向引用本地索引</Text>
                          </View>
                        </View>
                        <View
                          style={{
                            ...row,
                            flex: 1,
                            minWidth: 112,
                            padding: 11,
                            borderRadius: 13,
                            borderCurve: "continuous",
                            backgroundColor: "#F8F7FE",
                            borderWidth: 1,
                            borderColor: tokens.borderSubtle,
                          }}
                        >
                          <View
                            style={{
                              width: 32,
                              height: 32,
                              borderRadius: 9,
                              backgroundColor: tokens.lavenderSoft,
                              alignItems: "center",
                              justifyContent: "center",
                            }}
                          >
                            <Icon name="graduation-cap" size={16} color={tokens.lavenderText} />
                          </View>
                          <View style={{ flex: 1, gap: 2 }}>
                            <Text style={{ fontSize: 13.5, fontWeight: 650, color: ink, ...tabularNums }}>
                              {"已练 " + doneActivities() + " / " + activities().length}
                            </Text>
                            <Text style={{ fontSize: 11, color: muted }}>Studio 动态调整练习</Text>
                          </View>
                        </View>
                        <View
                          style={{
                            ...row,
                            flex: 1,
                            minWidth: 112,
                            padding: 11,
                            borderRadius: 13,
                            borderCurve: "continuous",
                            backgroundColor: "#FFFDF5",
                            borderWidth: 1,
                            borderColor: "rgba(246, 214, 115, 0.35)",
                          }}
                        >
                          <View
                            style={{
                              width: 32,
                              height: 32,
                              borderRadius: 9,
                              backgroundColor: tokens.creamSoft,
                              alignItems: "center",
                              justifyContent: "center",
                            }}
                          >
                            <Icon name="bookmark" size={16} color={tokens.creamText} />
                          </View>
                          <View style={{ flex: 1, gap: 2 }}>
                            <Text style={{ fontSize: 13.5, fontWeight: 650, color: ink, ...tabularNums }}>
                              {"得分 " + progress().earned + " / " + progress().possible}
                            </Text>
                            <Text style={{ fontSize: 11, color: muted }}>掌握度实时汇总</Text>
                          </View>
                        </View>
                      </View>
                      <If when={docs().length === 0 && !archived()}>
                        <Button
                          primary
                          icon="plus"
                          label={book() ? "写第一篇笔记" : "创建第一个笔记本"}
                          action={() => form(book() ? "新建笔记" : "新建笔记本")}
                        />
                      </If>
                      <If when={suggestions().length > 0}>
                        <View style={{ ...row, marginTop: 4 }}>
                          <Icon name="sparkles" color={tokens.lavenderText} size={16} />
                          <Text style={{ ...small, fontSize: 13.5, fontWeight: 600, color: ink }}>
                            {scope() ? "从这里开始" : "继续学习"}
                          </Text>
                        </View>
                      </If>
                      <View style={{ gap: 9 }}>
                        <Each of={suggestions()} key={(d) => d.id}>
                          {(d, i) => (
                            <View
                              role="button"
                              onPress={() => entry(d())}
                              style={{
                                ...row,
                                borderWidth: 1,
                                borderColor: tokens.borderSubtle,
                                borderRadius: 14,
                                borderCurve: "continuous",
                                backgroundColor: tokens.paperSubtle,
                                height: 48,
                                paddingHorizontal: 14,
                              }}
                              hoverStyle={{ backgroundColor: "#FFFFFF", borderColor: tokens.mistBlueBorder }}
                            >
                              <View
                                style={{
                                  width: 26,
                                  height: 26,
                                  borderRadius: 8,
                                  backgroundColor: tints[i() % 6],
                                  alignItems: "center",
                                  justifyContent: "center",
                                }}
                              >
                                <Icon
                                  name={scope() ? "file-text" : "book-open"}
                                  size={14}
                                  color={colors[i() % 6]}
                                />
                              </View>
                              <Text style={{ ...field, fontSize: 14, fontWeight: 500, color: ink }}>
                                {(scope() ? "阅读  ·  " : "打开  ·  ") + d().title}
                              </Text>
                              <Icon name="arrow-up-right" size={15} color={tokens.mistBlueText} />
                            </View>
                          )}
                        </Each>
                      </View>
                    </If>
                    <If when={mode() === "新建笔记" || mode() === "新建笔记本"}>
                      <Input
                        style={{
                          ...field,
                          flex: undefined,
                          height: 50,
                          backgroundColor: "#f7f7fb",
                          padding: 12,
                        }}
                        value={name()}
                        onChange={(e) => name.set(e.value)}
                        placeholder="输入标题"
                        onSubmit={create}
                      />
                      <Button icon="plus" primary label="创建" action={create} />
                    </If>
                    <If when={reviewingResearch()}>
                      <ResearchPublication book={scope()!} onOpen={openResearchReceipt}
                        onSaved={() => void refresh().catch(() => {})} />
                    </If>
                    <If when={mode() === "选择伴读资料"}>
                      <Text style={title}>选择一份资料开始阅读</Text>
                      <Text style={small}>伴读只使用当前部分或你划选的文字。</Text>
                      <Each of={selected()} key={(d) => d.id}>
                        {(d) => <Button icon="book-open" label={d().title} action={() => chooseGuide(d())} />}
                      </Each>
                    </If>
                    <If when={mode() === "对话历史"}>
                      <Each of={threads()} key={(d) => d.id}>
                        {(d) => (
                          <Button
                            icon="message-square"
                            label={d().title + " · " + d().id.slice(0, 6)}
                            action={() =>
                              safe(async () => {
                                const v = await api.get(d().id);
                                if (v.reading_guide) {
                                  await reopenGuide(v.id);
                                  return;
                                }
                                parent.set(v.id);
                                prompt.set(v.content.prompt);
                                response.set(v.content.response);
                                mode.set("对话");
                              })
                            }
                          />
                        )}
                      </Each>
                    </If>
                    <If when={mode() === "移动到"}>
                      <Each of={books().filter((b) => b.id !== note()?.book)} key={(b) => b.id}>
                        {(b) => (
                          <Button
                            icon="book-open"
                            label={b().title}
                            action={() =>
                              safe(async () => {
                                const d = note()!;
                                await api.apply({ op: "move", id: d.id, rev: d.rev, book: b().id });
                                mode.set("");
                                rememberReader();
                                await refresh();
                              })
                            }
                          />
                        )}
                      </Each>
                    </If>
                    <If when={mode() === "切换笔记本"}>
                      <Button icon="library" label="全部笔记本" action={() => change()} />
                      <Each of={books()} key={(d) => d.id}>
                        {(d) => <Button icon="book-open" label={d().title} action={() => change(d())} />}
                      </Each>
                      <Button icon="plus" primary label="新建笔记本" action={() => form("新建笔记本")} />
                    </If>
                    <If when={mode() === "草稿恢复"}>
                      <Text style={small}>
                        恢复将创建独立的笔记副本。其他窗口正在编辑的草稿也可能出现在这里。
                      </Text>
                      <If when={!recovery().length}>
                        <Text style={title}>没有待恢复的草稿</Text>
                      </If>
                      <Each of={recovery()} key={(r) => r.slot}>
                        {(r) => (
                          <View style={{ gap: 8 }}>
                            <Text style={title}>{r().title}</Text>
                            <Text style={small}>
                              {(books().find((b) => b.id === r().book)?.title ??
                                "恢复到 " + (book()?.title ?? "其他笔记本")) +
                                " · 版本 " +
                                r().rev +
                                " · " +
                                new Date(r().updated * 1000).toLocaleString()}
                            </Text>
                            <Button primary icon="save" label="恢复为副本" action={() => recover(r())} />
                          </View>
                        )}
                      </Each>
                    </If>
                    <If when={mode() === "工作空间设置"}>
                      <If when={!settingsAgent()} else={
                        <View style={{ gap: 5 }}>
                          <Text style={{ ...title, fontSize: 20 }}>为本次研读选择模型</Text>
                          <Text style={{ ...small, lineHeight: 20 }}>
                            {settingsAgent()?.clips.length + " 段选文和问题已保留。保存配置后点「返回 Agent」，核对内容再发送。"}
                          </Text>
                        </View>
                      }>
                        <If when={!!config().session}>
                          <View style={{ gap: 8 }}>
                            <Text style={title}>{"本机窗口 · " + readerWindow()}</Text>
                            <Text style={small}>每个窗口名独立记住上次阅读的位置和标签。新窗口默认使用 main。</Text>
                            <View style={row}>
                              <Input style={{ ...field, height: 40, backgroundColor: "#f7f7fb", padding: 10 }}
                                value={windowInput()} onChange={(e) => windowInput.set(e.value)}
                                placeholder="窗口名，如 study" onSubmit={() => change(undefined, windowInput())} />
                              <Button icon="arrow-up-right" label="切换窗口布局"
                                action={() => change(undefined, windowInput())} />
                            </View>
                            <If when={readerWindow() !== "main"}>
                              <Button icon="panel-left" label="返回主窗口布局" action={() => change(undefined, "main")} />
                            </If>
                          </View>
                        </If>
                        <Button icon="clock" label="查看未保存草稿" action={listRecovery} />
                        <Button icon="circle-check" label="检查数据库完整性" action={checkDatabase} />
                        <If when={!!checking()}>
                          <Text style={small}>{checking()}</Text>
                        </If>
                      </If>
                      <If
                        when={!!config().ai_config}
                        else={
                          <>
                            <Text style={title}>{config().model || "模型未配置"}</Text>
                            <Text style={field}>
                              {
                                "单机模式 · 127.0.0.1\n在启动前设置 GEWU_MODEL、GEWU_PROVIDER 和对应的 API 密钥即可在笔记本内启用云端对话。"
                              }
                            </Text>
                          </>
                        }
                      >
                        <View
                          style={{
                            gap: 12,
                            padding: 16,
                            borderRadius: 16,
                            borderCurve: "continuous",
                            backgroundColor: tokens.paperSubtle,
                            borderWidth: 1,
                            borderColor: tokens.borderSubtle,
                          }}
                        >
                          <View style={{ ...row, justifyContent: "space-between", flexWrap: "wrap" }}>
                            <View style={{ ...row, gap: 7 }}>
                              <Icon name="sparkles" size={16} color={tokens.lavender} />
                              <Text style={{ fontSize: 15, fontWeight: 650, color: ink }}>模型与 API 配置</Text>
                            </View>
                            <View
                              style={{
                                paddingHorizontal: 9,
                                paddingVertical: 3,
                                borderRadius: 999,
                                backgroundColor:
                                  aiKeySource() === "credential"
                                    ? tokens.mistBlueSoft
                                    : aiKeySource() === "env"
                                      ? tokens.lavenderSoft
                                      : "rgba(118, 134, 174, 0.12)",
                              }}
                            >
                              <Text
                                style={{
                                  fontSize: 11,
                                  fontWeight: 600,
                                  color:
                                    aiKeySource() === "credential"
                                      ? violet
                                      : aiKeySource() === "env"
                                        ? tokens.lavenderText
                                        : muted,
                                }}
                              >
                                {aiKeySource() === "credential"
                                  ? "已配置 · 凭据管理器"
                                  : aiKeySource() === "env"
                                    ? "已配置 · 环境变量"
                                    : aiHasKey()
                                      ? "本地回环 · 无需密钥"
                                      : aiLoaded() && loadedAi?.provider !== aiProvider() ? "保存后检查" : "未配置"}
                              </Text>
                            </View>
                          </View>

                          <View style={{ gap: 6 }}>
                            <Text style={{ ...small, fontWeight: 600 }}>供应商</Text>
                            <Scroll horizontal style={{ height: 40, flexShrink: 0 }}>
                              <Modes options={Object.values(providers)} active={providers[aiProvider()]} onChange={chooseProvider}
                                disabled={!aiLoaded() || aiSaving()} />
                            </Scroll>
                          </View>

                          <View style={{ gap: 5 }}>
                            <Text style={{ ...small, fontWeight: 600 }}>模型名称</Text>
                            <Input
                              testID="ai-model-input"
                              style={{
                                height: 38,
                                fontSize: 13.5,
                                color: ink,
                                backgroundColor: "#FFFFFF",
                                borderWidth: 1,
                                borderColor: tokens.borderSubtle,
                                borderRadius: 10,
                                paddingHorizontal: 11,
                              }}
                              value={aiModel()}
                              onChange={(e) => aiModel.set(e.value)}
                              placeholder={
                                aiProvider() === "deepseek"
                                  ? "例如：deepseek-chat"
                                  : aiProvider() === "gemini" ? "填写 Google AI Studio 中可用的模型 ID"
                                    : "例如：gpt-4o-mini / qwen2.5:14b"
                              }
                            />
                          </View>

                          <If when={aiProvider() === "gemini"} else={
                            <View style={{ gap: 5 }}>
                              <Text style={{ ...small, fontWeight: 600 }}>自定义接口地址（Base URL，可选）</Text>
                              <Input
                                testID="ai-baseurl-input"
                                style={{
                                  height: 38,
                                  fontSize: 13.5,
                                  color: ink,
                                  backgroundColor: "#FFFFFF",
                                  borderWidth: 1,
                                  borderColor: tokens.borderSubtle,
                                  borderRadius: 10,
                                  paddingHorizontal: 11,
                                }}
                                value={aiBaseUrl()}
                                onChange={(e) => aiBaseUrl.set(e.value)}
                                placeholder="留空使用官方地址，如 https://api.openai.com/v1 或 http://127.0.0.1:11434/v1"
                              />
                              <If when={aiLoaded() && !!aiEndpoint()}>
                                <Text style={{ fontSize: 11.5, color: tokens.tertiary }}>
                                  {"当前实际请求地址：" + aiEndpoint()}
                                </Text>
                              </If>
                            </View>
                          }>
                            <View style={{ gap: 5, padding: 10, borderRadius: 9, backgroundColor: tokens.paperSubtle }}>
                              <Text style={{ ...small, fontWeight: 600 }}>Google Gemini · 官方兼容接口</Text>
                              <Text style={{ ...small, lineHeight: 19 }}>https://generativelanguage.googleapis.com/v1beta/openai/chat/completions</Text>
                              <Text style={{ ...small, lineHeight: 19 }}>使用独立的 Gemini API Key。保存后可在阅读器里预览任务。</Text>
                            </View>
                          </If>

                          <View style={{ gap: 5 }}>
                            <Text style={{ ...small, fontWeight: 600 }}>API Key</Text>
                            <Input
                              testID="ai-key-input"
                              masked
                              style={{
                                height: 38,
                                fontSize: 13.5,
                                color: ink,
                                backgroundColor: "#FFFFFF",
                                borderWidth: 1,
                                borderColor: tokens.borderSubtle,
                                borderRadius: 10,
                                paddingHorizontal: 11,
                              }}
                              value={aiKeyInput()}
                              onChange={(e) => aiKeyInput.set(e.value)}
                              placeholder={
                                aiHasKey() && aiKeySource() !== "none"
                                  ? "已保存密钥（留空保持不变，输入新密钥覆盖）"
                                  : "输入 API Key（Windows 上保存至系统凭据管理器）"
                              }
                            />
                            <Text style={{ fontSize: 11, lineHeight: 16, color: tokens.tertiary }}>
                              Windows 使用系统凭据管理器。密钥不会写入笔记数据库或回传界面。远程地址须使用 https://。
                            </Text>
                          </View>

                          <View style={{ ...row, flexWrap: "wrap", gap: 8 }}>
                            <Button
                              primary
                              icon="save"
                              label={aiSaving() ? "保存中…" : "保存模型配置"}
                              action={() => void saveAiSettings(false)}
                            />
                            <If when={aiKeySource() === "credential"}>
                              <Button
                                icon="x"
                                label="清除已存密钥"
                                action={() => void saveAiSettings(true)}
                              />
                            </If>
                          </View>

                          <If when={!!aiNotice()}>
                            <Text
                              style={{
                                fontSize: 12.5,
                                color: aiNotice().includes("失败") || aiNotice().includes("Error")
                                  ? tokens.dangerText
                                  : violet,
                              }}
                            >
                              {aiNotice()}
                            </Text>
                          </If>
                        </View>
                      </If>
                      <If when={!settingsAgent()}>
                        <Button
                          icon="panel-left"
                          label="还原布局"
                          action={() => {
                            left.set(248);
                            right.set(328);
                            showL.set(true);
                            showR.set(true);
                            mode.set("");
                          }}
                        />
                      </If>
                    </If>
                    <If when={mode() === "新建对话"}>
                      <Text style={title}>
                        {cloud() ? "选好资料后，在下方输入问题。" : "在下方输入关键词，检索已选资料。"}
                      </Text>
                    </If>
                    <If when={mode() === "本地检索"}>
                      <Text style={title}>{"“" + prompt() + "”  ·  " + hits().length + " 条结果"}</Text>
                      <Each of={hits()} key={(d) => d.id}>
                        {(d) => <Button icon="file-text" label={d().title} action={() => open(d())} />}
                      </Each>
                    </If>
                    <If when={mode() === "对话" || mode() === "发送预览"}>
                      <Text style={title}>{prompt()}</Text>
                      <If when={mode() === "对话"} else={
                        <View selectable><Text style={{ fontSize: 16, lineHeight: 26, color: ink }}>{response()}</Text></View>
                      }>
                        <ReadingText text={response()} />
                      </If>
                      <If when={mode() === "发送预览"}>
                        <Button
                          primary
                          icon="arrow-up"
                          label={"确认发送至 " + config().model}
                          action={confirm}
                        />
                      </If>
                    </If>
                  </View>
                </Scroll>
              }
            >
              <View style={{ flex: 1, padding: paired() || width() < 560 ? 14 : 19, gap: 12 }}
                onLayout={(e) => readerSpan.set(e.bounds.size.width)}>
                <If when={note()?.kind === "note" && visibleTabs().length > 1 && !historyOpen()}>
                  <View style={{ ...row, gap: 4 }}>
                    <Scroll horizontal testID="note-tabs" style={{ flex: 1, height: 44 }}
                      onLayout={(e) => tabStripWidth.set(e.bounds.size.width)}>
                      <View style={{ ...row, gap: 4 }}>
                        <Each of={visibleTabs()} key={(d) => d.id}>
                          {(d) => <NoteTab doc={d()} />}
                        </Each>
                      </View>
                    </Scroll>
                    <Each of={[-1, 1] as const} key={(dir) => dir}>
                      {(dir) => (
                        <View role="button" accessibilityLabel={dir() < 0 ? "左移标签" : "右移标签"}
                          disabled={!canMoveTab(dir())} disabledStyle={{ opacity: 0.35 }}
                          tooltip={tip(dir() < 0 ? "左移标签" : "右移标签")} onPress={() => moveTab(dir())}
                          style={{ ...chip, width: 32, paddingHorizontal: 0 }} hoverStyle={{ backgroundColor: pale }}>
                          <Text style={{ color: muted, fontSize: 16 }}>{dir() < 0 ? "←" : "→"}</Text>
                        </View>
                      )}
                    </Each>
                  </View>
                </If>
                <View style={{ ...row, flexDirection: readerSpan() < 598 ? "column" : "row",
                  alignItems: readerSpan() < 598 ? "stretch" : "center", gap: 7 }}>
                  <Text role="header" tooltip={hint(note()?.title ?? "")}
                    style={{ ...title, flex: readerSpan() < 598 ? undefined : 1, minWidth: 100, numberOfLines: 2,
                      fontSize: readerSpan() < 598 || paired() ? 18 : note()?.kind === "file" ? 20 : 23 }}>
                    {note()?.title}
                  </Text>
                  <If when={availableReader() && !writing() && !printMode()}>
                    <Toolbar accessibilityLabel="阅读工具" style={{ ...rail, flexWrap: "wrap" }}>
                      <Tool icon="square-pen" label="写笔记" name="边读边写" tip={"边读边写 · " + keymap.label("alt+n")} onPress={() => writeBeside()} />
                      <Tool icon="sparkles" label={guidePaused() && guide() ? "返回伴读" : guide() ? "重新选文" : "交互伴读"}
                        tip="生成要点图、清单与自测题" kind="subtle" onPress={() => beginGuide()} />
                      <Tool icon="network" label={guidePaused() && agent() ? "返回 Agent" : "Agent"}
                        selected={!!agent()} kind={agent() ? undefined : "solid"} testID="reader-agent"
                        tip={"四步研读任务 · " + keymap.label("alt+a")} onPress={() => beginAgent()} />
                    </Toolbar>
                  </If>
                </View>
                <Each of={researchSourceNotes()} key={(d) => d.id}>
                  {(d) => <ResearchSources note={d()} canOpen={leave} isCurrent={researchSourceIsCurrent} />}
                </Each>
                <If when={conflict()}>
                  <Text style={{ color: "#a34c41" }}>原文已在其他位置更改。已保留你的编辑，可另存副本。</Text>
                </If>
                <If
                  when={historyOpen()}
                  else={
                    <>
                      <If
                        when={singlePage()}
                        else={
                          <If
                            when={rendered() && note()?.kind === "note"}
                            else={
                              <If when={note()?.kind === "file" && !!fileParts().length} else={
                                <>
                                  <If when={note()?.kind === "note" && !writing()}>
                                    <MarkdownTools text={body()} editor={() => noteEditor} selection={() => noteSelection}
                                      disabled={busy() || publishing()} composing={() => noteComposing}
                                      onComposing={() => error.set("请先确认正在输入的文字")} />
                                  </If>
                                  <Input
                                    multiline
                                    testID="note-editor"
                                    ref={trackNoteEditor}
                                    onSelectionChange={(e) => { noteSelection = { start: e.start, end: e.end }; }}
                                    onCompositionChange={(e) => { noteComposing = e.composing; }}
                                    style={{ ...field, lineHeight: 27, fontSize: 16 }}
                                    readonly={busy() || publishing() || !!writing() || note()?.kind !== "note"}
                                    value={body()}
                                    onChange={(e) => edited(e.value)}
                                    placeholder="开始写 Markdown…"
                                  />
                                </>
                              }>
                                <If when={printMode()} else={
                                  <IndexedReader doc={note()!} parts={fileParts()} index={fileIndex()}
                                    focus={focusQuote()} move={movePart} select={fileSelection} clearFocus={() => focusQuote.set("")}
                                    print={!activeGuide() ? () => { clearTextSelection(); printMode.set(true); } : undefined} />
                                }>
                                  <OfficePrint doc={note()!} parts={fileParts()} close={() => printMode.set(false)}
                                    locate={(index,text) => {
                                      if (busy()) return;
                                      movePart(index);
                                      fileSelection(text);
                                      focusQuote.set(text);
                                      printMode.set(false);
                                    }} />
                                </If>
                              </If>
                            }
                          >
                            <Scroll ref={previewScroll} style={{ flex: 1 }}>
                              <View style={{ gap: 12 }}>
                                <Each of={sections()}>
                                  {(section) => (
                                    <View
                                      testID={section().focus ? "focused-note-citation" : undefined}
                                      style={{
                                        padding: section().focus ? 12 : 0,
                                        backgroundColor: section().focus ? tokens.creamSoft : "#ffffff",
                                        borderRadius: 12,
                                        borderCurve: "continuous",
                                      }}
                                      onLayout={(e) => {
                                        if (section().focus)
                                          previewScroll?.scrollTo({ y: Math.max(0, e.bounds.origin.y - 32) });
                                      }}
                                    >
                                      <ReadingText text={section().value} select={fileSelection} link={followLink} task={taskPress} />
                                    </View>
                                  )}
                                </Each>
                              </View>
                            </Scroll>
                          </If>
                        }
                      >
                        <Paper
                          whole={wholePage()}
                          zoom={zoomPercent()}
                          toggleZoom={togglePdfZoom}
                          viewOrigin={viewOrigin}
                          moved={recordPdfScroll}
                          citationFocus={citationFocus()}
                          didReveal={didRevealCitation}
                          page={page()!}
                          highlights={highlights()}
                          pick={pick}
                        />
                        <View style={{ ...row, justifyContent: "center" }}>
                          <Button icon="minus" label="上一页" action={() => navigate(-1)} />
                          <Text style={small}>{(page()?.index ?? 0) + 1 + " / " + page()?.pages}</Text>
                          <Button icon="plus" label="下一页" action={() => navigate(1)} />
                          <Button primary icon="pencil-line" label="引用" action={showLinks} />
                        </View>
                      </If>
                      <View style={row}>
                        <Text style={{ ...small, flex: 1, numberOfLines: 1 }}>
                          {(note()?.kind === "file" && formatOf(note()) ? formatOf(note())![1] + "   /   " : "") + "版本 " + note()?.rev}
                        </Text>
                        <If when={scope() === note()?.book}>
                          <If when={books().length > 1}>
                            <Button icon="folder-open" label="移动" action={() => form("移动到")} />
                          </If>
                          <Button
                            icon="archive"
                            label="归档"
                            action={() => {
                              if (!leave()) return;
                              const d = note()!;
                              safe(async () => {
                                await api.apply({ op: "archive", archived: true, id: d.id, rev: d.rev });
                                mode.set("");
                                rememberReader();
                                await refresh();
                              });
                            }}
                          />
                        </If>
                        <If when={note()?.kind === "note"}>
                          <Button primary icon="save" label={conflict() ? "另存副本" : "保存"} action={save} />
                        </If>
                      </View>
                    </>
                  }
>
                  {historyPanel()}
                </If>
              </View>
            </If>
            <If when={!archived() && ["", "新建对话", "本地检索", "对话"].includes(mode())}>
              <View
                style={{
                  borderRadius: 16,
                  borderCurve: "continuous",
                  backgroundColor: "rgba(248, 250, 254, 0.92)",
                  borderWidth: 1,
                  borderColor: tokens.mistBlueBorder,
                  boxShadow: "0 4px 16px rgba(42, 58, 102, 0.05)",
                  marginHorizontal: 20,
                  marginBottom: 16,
                  paddingHorizontal: 14,
                  paddingVertical: 10,
                  gap: 6,
                }}
              >
                <Input
                  style={{ fontSize: 14.5, height: 34, color: ink }}
                  placeholder={cloud() ? "基于已选资料提问…" : "输入关键词，搜索已选内容…"}
                  value={question()}
                  onChange={(e) => question.set(e.value)}
                  onSubmit={(e) => send(e.text)}
                />
                <View style={{ ...row, flexWrap: "wrap", gap: 4 }}>
                  <If when={width() >= 650}><Icon name="layers" color={violet} size={15} /></If>
                  <Text style={{ ...small, fontWeight: 550, color: violet, ...tabularNums }}>
                    {"已选 " + chosen().length + " 项"}
                  </Text>
                  <View style={{ flex: 1 }} />
                  <If when={!!scope() && !!selected().length}>
                    <Tool icon="sparkles" label="交互伴读" onPress={() => chooseGuide()} />
                    <Tool icon="network" label="Agent" name="用已选资料启动 Agent" kind="subtle" onPress={() => beginAgent(true)} />
                  </If>
                  <If when={width() >= 730}><Text style={small}>{cloud() ? config().model : "本地检索"}</Text></If>
                  <View
                    role="button"
                    onPress={() => send()}
                    style={{
                      ...chip,
                      width: 34,
                      height: 34,
                      borderRadius: 999,
                      paddingHorizontal: 0,
                      backgroundColor: tokens.mistBlue,
                      backgroundImage: tokens.brandGradient,
                      boxShadow: "0 2px 8px rgba(94, 140, 242, 0.30)",
                    }}
                    hoverStyle={{ opacity: 0.92 }}
                  >
                    <Icon name="arrow-up" color="#ffffff" size={18} />
                  </View>
                </View>
              </View>
            </If>
          </View>
        </If>
        <If when={!!writing()}>
          <View style={{ ...panel, width: guideWidth(), marginLeft: guideSolo() ? 0 : 10 }}>
            <ReadingNotes seed={writing()!} notes={docs()} busy={busy()} task={safe} refresh={refresh}
              close={() => writing.set(undefined)} open={openWrittenNote} />
          </View>
        </If>
        <Each of={agent() ? [agent()!] : []} key={(a) => a.key}>
          {(a) => (
            <View style={{ ...panel, display: writing() || guidePaused() ? "none" : "flex",
              width: guideWidth(), marginLeft: guideSolo() ? 0 : 10 }}>
              <ReaderAgent seed={a()} docs={docs()} model={config().model} close={closeGuide} refresh={refresh}
                returnToReader={guideSolo() && !paired() ? () => guidePaused.set(true) : undefined}
                configure={config().ai_config ? configureModel : undefined} offline={() => beginGuide()}
                capture={() => captureSource(a().doc)} publish={canReviewResearch()} onOpen={openAgentNote}
                onLocate={locateAgentSource} write={writeFromAgent} />
            </View>
          )}
        </Each>
        <Each of={guide() ? [guide()!] : []} key={(g) => g.key}>
          {(g) => (
            <View style={{
              ...panel, display: writing() || guidePaused() ? "none" : "flex", width: guideWidth(), marginLeft: guideSolo() ? 0 : 10,
            }}>
              <GuidePanel seed={g()} model={config().model} busy={busy()} drafts={drafts()} task={safe}
                refresh={refresh} close={closeGuide} onSource={locateGuide} write={writeFromGuide} />
            </View>
          )}
        </Each>
        <If when={rightOn()}>
          <Grip right={true} />
          <View style={{ ...glassPanel, width: solo() ? width() - 20 : Math.min(right(), width() * 0.32) }}>
            <View style={h}>
              <If
                when={!practicing() && !studio()}
                else={
                  <>
                    <Text style={{ ...title, flex: 1 }}>
                      {practicing() ? "学习活动" : studio() || "Studio"}
                    </Text>
                    <Button
                      icon={studio() ? "x" : "panel-right"}
                      action={() =>
                        practicing() ? hideActivities.set(true) : studio() ? studio.set("") : showR.set(false)
                      }
                    />
                  </>
                }
              >
                <StudioTabs current={rightTab()} set={(value) => rightTab.set(value)} pending={pendingActivities()} />
                <Button icon="panel-right" action={() => showR.set(false)} />
              </If>
            </View>
            <Scroll style={{ flex: 1 }}>
              <View style={{ paddingHorizontal: 14, paddingTop: 12, gap: 11, paddingBottom: 14 }}>
                <If when={studio() === "文档引用" && mode() === "阅读"}>
                  <If when={singlePage()}>
                    <Text style={small}>
                      {page()?.rotation
                        ? "旋转页暂不支持选词"
                        : !page()?.words.length
                          ? "本页没有可选择的文字层"
                          : "依次点击首词和末词，点击空白取消选区"}
                    </Text>
                    <If when={!!excerpt()}>
                      <View
                        style={{
                          padding: 12,
                          backgroundColor: tokens.creamSoft,
                          borderRadius: 12,
                          borderCurve: "continuous",
                          gap: 8,
                        }}
                      >
                        <Text style={{ fontSize: 14, lineHeight: 22, color: ink }}>{excerpt()}</Text>
                        <Button icon="sparkles" label="问 AI" action={askFromSelection} />
                      </View>
                    </If>
                    <If when={range().length > 0}>
                      <Text style={title}>引用到笔记</Text>
                      <If when={!docs().some((d) => d.kind === "note" && d.book === note()?.book)}>
                        <Text style={small}>请进入对应笔记本并创建笔记。</Text>
                      </If>
                      <Each
                        of={docs().filter((d) => d.kind === "note" && d.book === note()?.book)}
                        key={(d) => d.id}
                      >
                        {(d) => <Button icon="plus" label={d().title} action={() => insertCitation(d())} />}
                      </Each>
                    </If>
                  </If>
                  <If when={singlePage() && !range().length && width() >= 930}>
                    <Text style={title}>并排写作</Text>
                    <Each
                      of={docs().filter((d) => d.kind === "note" && d.book === note()?.book)}
                      key={(d) => d.id}
                    >
                      {(d) => <Button icon="columns-2" label={d().title} action={() => pair(d())} />}
                    </Each>
                  </If>
                  <Text style={title}>{singlePage() ? "引用此文的笔记" : "原文定位"}</Text>
                  <If when={!links().length}>
                    <Text style={small}>暂无引用</Text>
                  </If>
                  <Each of={links()} key={(c) => c.link}>
                    {(c) => (
                      <View
                        role="button"
                        onPress={() => jump(c())}
                        style={{
                          padding: 12,
                          gap: 7,
                          borderRadius: 13,
                          borderCurve: "continuous",
                          backgroundColor: "rgba(255, 255, 255, 0.90)",
                          borderWidth: 1,
                          borderColor: tokens.mistBlueBorder,
                        }}
                        hoverStyle={{ backgroundColor: "#FFFFFF" }}
                      >
                        <View style={citePillStyle}>
                          <Icon name="corner-up-left" size={12} color={violet} />
                          <Text style={{ fontSize: 11.5, fontWeight: 600, color: violet, ...tabularNums }}>
                            {(singlePage() ? c().noteTitle : c().sourceTitle) +
                              " · 第 " +
                              (c().page + 1) +
                              " 页"}
                          </Text>
                        </View>
                        <Text style={{ fontSize: 13.5, color: ink, lineHeight: 20 }}>
                          {c().active ? c().quote : "来源已失效"}
                        </Text>
                      </View>
                    )}
                  </Each>
                </If>
                <If when={studio() === "待审核练习"}>
                  <Each of={drafts()} key={(d) => d.draft}>
                    {(d) => (
                      <View
                        style={{
                          gap: 10,
                          padding: 13,
                          borderRadius: 14,
                          borderCurve: "continuous",
                          backgroundColor: "rgba(255, 255, 255, 0.92)",
                          borderWidth: 1,
                          borderColor: tokens.borderSubtle,
                        }}
                      >
                        <Text style={title}>{d().activity.topic}</Text>
                        <Text style={{ fontSize: 14.5, color: ink }}>{d().activity.prompt}</Text>
                        <Text style={small}>{JSON.stringify(d().activity.exercise)}</Text>
                        <Text style={small}>{d().activity.explanation}</Text>
                        <View style={row}>
                          <Button primary icon="check" label="加入学习活动" action={() => review(d(), true)} />
                          <Button icon="x" label="驳回" action={() => review(d(), false)} />
                        </View>
                      </View>
                    )}
                  </Each>
                </If>
                <If when={practicing()}>{activityList(activities)}</If>
                <If when={!practicing() && !studio() && rightTab() === "chat"}>
                  <View style={{ gap: 10 }}>
                    <View
                      style={{
                        padding: 12,
                        borderRadius: 14,
                        borderCurve: "continuous",
                        backgroundColor: "rgba(255, 255, 255, 0.90)",
                        borderWidth: 1,
                        borderColor: tokens.borderSubtle,
                        gap: 6,
                      }}
                    >
                      <Text style={{ fontSize: 13, lineHeight: 20, color: ink }}>
                        {cloud()
                          ? "已连接模型 " + config().model + "。勾选左侧资料后可直接提问，或在 PDF 划选段落点击「问 AI」。"
                          : "当前为本地优先模式，输入关键词即可在已选资料中快速检索；配置模型后可开启流式问答。"}
                      </Text>
                    </View>
                    <If when={!!prompt() && !!response()}>
                      <View style={{ alignItems: "flex-end" }}>
                        <View
                          style={{
                            maxWidth: "88%",
                            paddingHorizontal: 12,
                            paddingVertical: 9,
                            borderRadius: 14,
                            backgroundImage: tokens.brandGradient,
                          }}
                        >
                          <Text style={{ fontSize: 13, lineHeight: 19, color: "#FFFFFF" }}>{prompt()}</Text>
                        </View>
                      </View>
                      <View
                        style={{
                          padding: 12,
                          borderRadius: 14,
                          backgroundColor: "rgba(255, 255, 255, 0.92)",
                          borderWidth: 1,
                          borderColor: tokens.borderSubtle,
                        }}
                      >
                        <ReadingText text={response()} plain={mode() === "发送预览"} compact />
                      </View>
                    </If>
                    <If when={!!scope() && !archived() && !!selected().length}>
                      <Button icon="sparkles" label="随文生成要点和练习"
                        action={() => availableReader() ? beginGuide(false, question().trim()) : chooseGuide()} />
                    </If>
                    <View
                      style={{
                        ...row,
                        padding: 6,
                        paddingLeft: 12,
                        borderRadius: 14,
                        backgroundColor: "rgba(255, 255, 255, 0.92)",
                        borderWidth: 1,
                        borderColor: tokens.lavenderBorder,
                      }}
                    >
                      <Input
                        style={{ flex: 1, fontSize: 13, color: ink, height: 32 }}
                        placeholder={cloud() ? "结合本笔记本资料提问…" : "搜索本笔记本内容…"}
                        value={question()}
                        onChange={(e) => question.set(e.value)}
                        onSubmit={(e) => send(e.text)}
                      />
                      <View
                        role="button"
                        onPress={() => send()}
                        style={{
                          width: 30,
                          height: 30,
                          borderRadius: 10,
                          backgroundImage: tokens.brandGradient,
                          alignItems: "center",
                          justifyContent: "center",
                        }}
                      >
                        <Icon name="arrow-up" size={16} color="#FFFFFF" />
                      </View>
                    </View>
                    <If when={threads().length > 0}>
                      <Button icon="clock" label={"历史对话 · " + threads().length} action={() => form("对话历史")} />
                    </If>
                  </View>
                </If>
                <If when={!practicing() && !studio() && rightTab() === "studio"}>
                  <View style={{ gap: 12, paddingTop: 4, paddingBottom: 10, borderBottomWidth: 1, borderColor: tokens.divider }}>
                    <View style={row}>
                      <Text role="header" style={{ ...title, fontSize: 14, flex: 1 }}>交互式学习 Studio</Text>
                      <Text style={{ ...small, ...tabularNums }}>{"已完成 " + doneActivities() + " / " + activities().length}</Text>
                    </View>
                    <ToggleGroup style={{ ...rail, flexWrap: "wrap", gap: 3 }}>
                      {([["all","全部"],["visual","交互图解"],["flashcard","卡片"],["choice","选项"],["input","输入"]] as const).map(([id,label]) => (
                        <Toggle pressed={studioFilter() === id} onChange={() => studioFilter.set(id)}
                          style={{ paddingHorizontal: 7, paddingVertical: 6, borderRadius: 7, borderWidth: 1, borderColor: "transparent" }}
                          pressedStyle={{ backgroundColor: pale, borderColor: tokens.mistBlueBorder }}
                          focusVisibleStyle={toolFocus} hoverStyle={{ backgroundColor: tokens.glassStrong }}>
                          <Text style={{ fontSize: 12, fontWeight: studioFilter()===id ? 650 : 500,
                            color: studioFilter() === id ? violet : muted }}>{label}</Text>
                        </Toggle>
                      ))}
                    </ToggleGroup>
                  </View>
                  <If when={drafts().length > 0}>
                    <Button
                      icon="list-checks"
                      label={"待审核练习 · " + drafts().length}
                      action={() => studio.set("待审核练习")}
                    />
                  </If>
                  <If when={cloud() && !archived() && selected().some((d) => d.kind === "note")}>
                    <Tool kind="subtle" icon="sparkles" label="基于首篇已选笔记出题" onPress={practice} />
                  </If>
                  <If when={studioFilter() === "visual"}>
                    <StudioVisualLab
                      understood={visualUnderstood}
                      toggleUnderstood={(id) =>
                        visualUnderstood.set({
                          ...visualUnderstood(),
                          [id]: !visualUnderstood()[id],
                        })
                      }
                    />
                  </If>
                  <If when={studioFilter() !== "visual"}>
                    {[0, 2, 4].map((n) => (
                      <View style={row}>
                        {[n, n + 1].map((i) => (
                          <StudioTool index={i} name={tools[i]} icon={glyphs[i]} action={() => tool(i)} />
                        ))}
                      </View>
                    ))}
                    <View
                      style={{ ...row, marginTop: 8, borderTopWidth: 1, borderColor: tokens.divider, paddingTop: 14 }}
                    >
                      <Text style={{ ...title, fontSize: 14.5, flex: 1 }}>学习活动</Text>
                      <Text style={{ ...small, ...tabularNums }}>{studioFilteredActivities().length + " 项"}</Text>
                    </View>
                    {activityList(studioFilteredActivities)}
                  </If>
                </If>
                <If when={studio() === "学习计划"}>{learningPanel()}</If>
                <If when={studio() === "错题复习"}>
                  <If when={needsMaterial().length > 0}>
                    <View
                      style={{
                        gap: 6,
                        backgroundColor: tokens.blushSoft,
                        borderWidth: 1,
                        borderColor: "rgba(243, 166, 192, 0.40)",
                        borderRadius: 12,
                        padding: 11,
                      }}
                    >
                      <Text style={title}>{"核对资料 · " + needsMaterial().length + " 题"}</Text>
                      <Text style={small}>成绩已同步。请先核对来源，必要时从可信备份合入题目和原作答。</Text>
                      <Button icon="rotate-ccw" label="重新核对" action={() => checkHandoff()} />
                    </View>
                  </If>
                  <If when={!!shownHandoff()?.after}>
                    <Button icon="chevron-down" label="更多同步错题" action={() => checkHandoff(true)} />
                  </If>
                </If>
                <If when={studio() !== "学习计划" && tools.slice(0, 4).includes(studio())}>{activityList(filtered)}</If>
                <If when={studio() === "制作卡片"}>
                  <Text style={small}>
                    {"来源  ·  " + (selected().find((d) => d.kind === "note")?.title || "请先选择笔记")}
                  </Text>
                  <Input
                    style={{
                      height: 54,
                      backgroundColor: "rgba(255, 255, 255, 0.90)",
                      borderWidth: 1,
                      borderColor: tokens.borderSubtle,
                      borderRadius: 12,
                      padding: 10,
                    }}
                    value={cardQ()}
                    onChange={(e) => cardQ.set(e.value)}
                    placeholder="卡片正面"
                  />
                  <Input
                    style={{
                      height: 84,
                      backgroundColor: "rgba(255, 255, 255, 0.90)",
                      borderWidth: 1,
                      borderColor: tokens.borderSubtle,
                      borderRadius: 12,
                      padding: 10,
                    }}
                    multiline
                    value={cardA()}
                    onChange={(e) => cardA.set(e.value)}
                    placeholder="卡片背面"
                  />
                  <Button primary icon="plus" label="加入学习活动" action={card} />
                </If>
              </View>
            </Scroll>
            <View
              style={{
                backgroundColor: "rgba(255, 255, 255, 0.84)",
                borderWidth: 1,
                borderColor: tokens.borderSubtle,
                borderRadius: 14,
                borderCurve: "continuous",
                padding: 13,
                margin: 12,
                gap: 9,
              }}
            >
              <View style={row}>
                <Icon name="chart-no-axes-column" size={16} color={violet} />
                <Text style={{ ...field, fontSize: 13.5, fontWeight: 600 }}>{scope() ? "学习进度" : "全局进度"}</Text>
                <Text style={{ ...small, fontWeight: 650, color: violet, ...tabularNums }}>
                  {doneActivities() + " / " + activities().length}
                </Text>
              </View>
              <View style={{ height: 6, borderRadius: 999, backgroundColor: "rgba(118, 134, 174, 0.18)", overflow: "hidden" }}>
                <View
                  style={{
                    height: 6,
                    borderRadius: 999,
                    backgroundImage: tokens.brandGradient,
                    width: ((100 * doneActivities()) / Math.max(1, activities().length) + "%") as `${number}%`,
                  }}
                />
              </View>
              <Text style={{ ...small, fontSize: 11.5, ...tabularNums }}>
                {"累计练习 " +
                  progress().attempts +
                  " 次    ·    得分 " +
                  progress().earned +
                  " / " +
                  progress().possible}
              </Text>
            </View>
          </View>
        </If>
      </View>
    </View>
  );
}
function Box(p: { on: boolean }) {
  return (
    <View
      style={{
        width: 17,
        height: 17,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: p.on ? tokens.mistBlue : "#ffffff",
        borderWidth: 1,
        borderRadius: 5,
        borderColor: p.on ? tokens.mistBlue : "rgba(118, 134, 174, 0.36)",
      }}
    >
      <If when={p.on}>
        <Icon name="check" color="#ffffff" size={12} />
      </If>
    </View>
  );
}
mount(App);
