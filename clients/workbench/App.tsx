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
  computed,
  signal,
  token,
  Picker,
} from "nsh";
import { Application, currentWindow, isAvailable as desktopAvailable, titleBar as windowTitleBar } from "nsh/desktop";
import { Paper, type PdfCitationFocus } from "./Paper";
import { pdfView, PdfMode, PdfFontSize } from "./PdfText";
import { ResearchPublication, ResearchSources } from "./ResearchPublication";
import { createVisualLab, StudioVisualLab, VisualDialog, defaultVisualExperiments } from "./StudioVisuals";
import { Button as BaseButton, Input, Toolbar, Toggle, ToggleGroup, ResizablePanelGroup, ResizablePanel } from "nsh/base";
import { ActivityRow, FileBadge, StudioTabs, StudioTool, formatOf } from "./LibraryControls";
import { Meter, Modes, Tool, hint, rail, toolFocus } from "./ReaderControls";
import { ReaderAgent } from "./ReaderAgent";
import { passages as agentPassages, sourceClips, type AgentSeed, type Clip } from "./AgentSources";
import { StudyShelf } from "./StudyShelf";
import { MarkdownTools, toggleMarkdownTask } from "./MarkdownTools";
import { ReadingNotes, type WritingSeed } from "./ReadingNotes";
import { noteSources, NoteSources } from "./NoteSources";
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
  type StudyPack,
  type StudySelection,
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
import { Logo, Icon } from "./Art";
import { WorkspaceSearch, ProgressMenu, PanelSwitch, type WorkspaceAction } from "./WorkspaceChrome";
import { appearancePreference, AppearanceSettings, AppearanceSwitch } from "./Appearance";
import { WorkspaceComposer } from "./WorkspaceComposer";
import { ChatTranscript, type ChatTurn, type Review } from "./ChatTranscript";
import { ChoiceList, DraftReview, referenceAnswer, SubmitAnswer } from "./StudyReview";
import { orderByTitle, SourceNavigator } from "./SourceNavigator";
import { LibraryHome, ThreadRow } from "./LibraryHome";
import {
  citePillStyle,
  ui,
  tabularNums,
  tokens,
} from "./theme";
const row = { flexDirection: "row", alignItems: "center", gap: 8 } as const;
const title = () => ({ fontSize: 15.5, fontWeight: 650, color: tokens.ink });
const small = () => ({ fontSize: 12.5, color: tokens.secondary });
const field = () => ({ fontSize: 14.5, color: tokens.ink, flex: 1 });
const chip = {
  ...row,
  borderRadius: 10,
  borderCurve: "continuous",
  paddingHorizontal: 12,
  height: 34,
  justifyContent: "center",
} as const;
const tools = ["练习测试", "学习卡片", "学习计划", "错题复习", "新建笔记", "制作卡片"];
const glyphs = ["list-checks", "layers", "graduation-cap", "rotate-ccw", "square-pen", "sparkles"];
const tip = hint;
function Button(p: { icon: string; label?: string; action: () => void; primary?: boolean; accessibleLabel?: string }) {
  return (
    <BaseButton
      focusVisibleStyle={toolFocus()} activeStyle={{ opacity: 0.72 }}
      tooltip={!p.label && p.accessibleLabel ? hint(p.accessibleLabel) : undefined}
      accessibilityLabel={p.accessibleLabel}
      onPress={p.action}
      style={{
        ...chip,
        borderRadius: ui.radius,
        paddingHorizontal: p.label ? 12 : 8,
        backgroundColor: p.primary ? tokens.mistBlueText : "transparent",
      }}
      hoverStyle={{ backgroundColor: p.primary ? tokens.selectionText : tokens.hover }}
    >
      <Icon name={p.icon} size={15} color={p.primary ? tokens.paper : tokens.secondary} />
      <If when={!!p.label}>
        <Text style={{ fontSize: 13, flexShrink: 1, numberOfLines: 1, fontWeight: p.primary ? 600 : 500, color: p.primary ? tokens.paper : tokens.ink }}>
          {p.label}
        </Text>
      </If>
    </BaseButton>
  );
}
function App() {
  const appearance = appearancePreference();
  const visualLab = createVisualLab();
  const width = signal(1440),
    left = signal(248),
    right = signal(328),
    showL = signal(true),
    showR = signal(true);
  const palette = signal<"all" | "docs" | undefined>(undefined), height = signal(900),
    rightTab = signal<"chat" | "studio">("studio"),
    studioFilter = signal<"all" | "visual" | "flashcard" | "choice" | "input">("all"),
    visualUnderstood = signal<Record<string, boolean>>({});
  const readerSpan = signal(780), focused = signal(false);
  const companionWidth = signal<number | undefined>(undefined);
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
  const providers = { deepseek: "DeepSeek", openai: "OpenAI / 兼容", gemini: "Gemini", sensenova: "商汤日日新" } as const;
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
      aiModel.set(stored?.model ?? (id === "sensenova" ? "sensenova-6.8-flash-lite" : ""));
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
    turns = signal<ChatTurn[]>([]),
    preview = signal<Review | undefined>(undefined),
    pendingQuestion = signal(""),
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
  const byTitle = signal(true);
  const displayDocs = computed(() => byTitle() ? orderByTitle(docs()) : docs());
  // Sorting the library must not reorder the source list under a pending preview.
  const selected = computed(() => {
    const ids = new Set(chosen());
    return docs().filter((d) => ids.has(d.id));
  });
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
    // NSH closes the last window and exits under the application capability.
    // Cancel host requests before the Rust service waits for the runner.
    cleanup(main.on("closePress", () => stop.abort()));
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
      resetConversation();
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
        agent.set({ ...resume, clips, selection: clips.length === resume.clips.length ? resume.selection : undefined, warning: clips.length === resume.clips.length ? resume.warning : "已移除版本发生变化的资料，请重新选取。" });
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
        if (conversationMode() || centerChat()) resetConversation();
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
          <Text style={{ ...title(), flex: 1 }}>版本历史</Text>
          <Button icon="x" label="返回笔记" action={() => { if (!busy()) closeHistory(); }} />
        </View>
        <If when={!!comparison()}>
          <View style={{ flex: 1, flexDirection: "column", gap: 8 }}>
            <View style={{ flex: 1, gap: 10, flexDirection: !paired() && width() >= 1160 ? "row" : "column" }}>
              <View style={{ flex: 1, flexDirection: "column", gap: 6, backgroundColor: tokens.paperSubtle, padding: 10, borderRadius: 10 }}>
                <Text style={small()}>{"比较基准 · 版本 " + comparison()?.base}</Text>
                <Input multiline readonly testID="history-current" style={field()} value={comparison()?.current ?? ""} />
              </View>
              <View style={{ flex: 1, flexDirection: "column", gap: 6, backgroundColor: tokens.paperSubtle, padding: 10, borderRadius: 10 }}>
                <Text style={small()}>{"历史正文 · 版本 " + comparison()?.version}</Text>
                <Input multiline readonly testID="history-previous" style={field()} value={comparison()?.previous ?? ""} />
              </View>
            </View>
            <If when={note()?.rev !== comparison()?.base}>
              <Text style={small()}>当前笔记已有新版本，请重新选择后比较。</Text>
            </If>
            <If when={note()?.rev === comparison()?.base && comparison()?.current === comparison()?.previous}>
              <Text style={small()}>这两个版本的正文相同。</Text>
            </If>
            <If when={note()?.rev === comparison()?.base && comparison()?.current !== comparison()?.previous}>
              <View style={{ gap: 5 }}>
                <If when={confirmingRestore()}>
                  <Text style={small()}>仅恢复正文，会另建一个版本。标题、位置和所有旧版本保留。</Text>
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
              <Text style={small()}>还没有可比较的旧版本。</Text>
            </If>
            <Each of={history()?.rows.filter((item) => item.rev < (note()?.rev ?? 0)) ?? []} key={(item) => item.rev}>
              {(item) => (
                <View style={{ ...row, backgroundColor: comparison()?.version === item().rev ? tokens.mistBlueSoft : tokens.paper }}>
                  <Button icon="clock" label={"比较版本 " + item().rev} action={() => compareVersion(item().rev)} />
                  <Text style={small()}>{item().created ? new Date(item().created! * 1000).toLocaleString() : ""}</Text>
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
      resetConversation();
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
      resetConversation();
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
    revealContent();
    name.set("");
    if (studio() === "文档引用") studio.set("");
    mode.set(m);
  }
  const page = signal<Page | undefined>(undefined),
    links = signal<Citation[]>([]),
    rendered = signal(false);
  const noteLinks = noteSources(() => {
    const d = note();
    return d?.kind === "note" && mode() === "阅读" && d.book === scope() && !archived() && !sessionInvalid()
      && !dirty() && body().includes("](#gewu-reading-") ? d : undefined;
  });
  const citationLabel = () => dirty() || noteLinks.status() !== "ready"
    ? "引用" : "引用 " + (links().length + noteLinks.rows().length);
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
        openedNote = await read(memo, undefined, "study", undefined, undefined, intent);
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
  const splitWidth = () => Math.max(1,width());
  const paperWidth = () => Math.max(320,Math.min(splitWidth() - 360, splitWidth() * ratio()));
  function setPdfZoom(percent: number) {
    const next = normalizeZoom(percent);
    if (busy() || next === zoomPercent()) return;
    zoomPercent.set(next);
    rememberReader();
  }
  function togglePdfZoom() {
    setPdfZoom((zoomPercent() ?? 100) > 100 ? 100 : 200);
  }
  const pdfDisplay = pdfView(page, () => (pinned() ?? note())?.id);
  function PdfZoomControls() {
    return (
      <If when={pdfDisplay.text()} else={<PageZoomControls />}>
        <PdfFontSize view={pdfDisplay} />
      </If>
    );
  }
  function PageZoomControls() {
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
      focused.set(false);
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
      if (!await read(target, back ? undefined : loc, true)) return;
      revealContent();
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
    const saved = /^#gewu-study-([a-f0-9-]{36})$/i.exec(url)?.[1];
    if (saved && note() && scope()) {
      if (!leave()) return;
      void safe(async () => {
        const current = note()!;
        const origin = agent()?.origin;
        if (origin?.request === saved && origin.note.id === current.id && origin.note.rev === current.rev) {
          guidePaused.set(false);
          return;
        }
        const pack = await api.readingNotePack(scope()!,current.id,saved);
        if (note() === current && current.book === scope())
          await reopenPack(pack.id, { note: current, request: saved });
      });
      return;
    }
    const request = /^#gewu-reading-([a-f0-9-]{36}(?:-[1-9][0-9]?)?)$/i.exec(url)?.[1];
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
        const origin = agent()?.origin?.note;
        const keep = !!origin && origin.id === note()?.id && origin.rev === note()?.rev;
        if (!await openPart(d, pin.part, keep)) return;
        if (keep && guideSolo()) guidePaused.set(true);
        revealContent();
        highlightPart(pin.quote);
      });
      return;
    }
    const c = links().find((l) => url === "#gewu-" + l.link);
    if (c) jump(c);
    else error.set("此链接未在工作台中打开");
  }
  async function read(d: Doc & { exactRevision?: boolean; initialPart?: number; keepAgent?: boolean }, loc?: Location, render: boolean | "study" = false, beside?: Doc,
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
    const opened = { ...v, kind: v.content.kind };
    const preview = render === true || (render === "study" && !beside && !archived() &&
      opened.kind === "note" && opened.book === sourceBook && await noteLinks.prepare(opened, text ?? ""));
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
      note.set(opened);
      if (d.keepAgent && agent()) agent.set({ ...agent()!, doc: note()! });
      body.set(text ?? "");
      focusLink.set("");
      links.set(citations);
      rendered.set(preview);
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
    if (pdf || preview) {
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
      await read(d, undefined, "study", paired() ? pinned() : undefined);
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
        await read(next, undefined, "study", paired() ? pinned() : undefined);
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
          backgroundColor: active() ? tokens.mistBlueSoft : tokens.paperSubtle,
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
          <Icon name="file-text" size={14} color={active() ? tokens.mistBlueText : tokens.secondary} />
          <Text
            style={{
              numberOfLines: 1,
              maxWidth: 142,
              fontSize: 13,
              fontWeight: active() ? 600 : 500,
              color: active() ? tokens.mistBlueText : tokens.ink,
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
          <Icon name="x" size={13} color={tokens.secondary} />
        </View>
      </View>
    );
  }
  function open(d: Doc) {
    if (!leave()) return;
    if (d.kind === "book") change(d);
    else safe(async () => {
      await read(d, undefined, "study");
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
        resetConversation();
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
  function resetConversation() {
    parent.set(undefined);
    turns.set([]);
    preview.set(undefined);
    pendingQuestion.set("");
  }
  function newConversation() {
    if (!leave()) return;
    resetConversation();
    question.set("");
    if (sideChat()) {
      if (conversationMode()) mode.set("");
    } else form("新建对话");
  }
  const conversationMode = () => ["新建对话", "对话", "本地检索", "发送预览"].includes(mode());
  const sideChat = () => rightOn() && rightTab() === "chat" && !practicing() && !studio() && !archived();
  const centerChat = () => !sideChat() && !archived() &&
    (conversationMode() || (!mode() && (!!turns().length || !!preview() || !!pendingQuestion())));
  const showHome = () => !centerChat() && (!mode() || conversationMode());
  const paneTitle = () => showHome() ? (book() ? "学习空间" : "工作台") :
    centerChat() ? preview() ? "发送预览" : turns().at(-1)?.hits ? "本地检索" : "对话" : mode();
  const canCompose = () => !archived() && !preview();
  function showConversation(next: string) {
    // Keep the document open when the inspector owns the conversation.
    if (!sideChat()) {
      revealContent();
      mode.set(next);
    } else if (conversationMode()) mode.set("");
  }
  function appendTurn(turn: ChatTurn) {
    turns.set([...turns().slice(-11), turn]);
  }
  function cancelPreview() {
    preview.set(undefined);
    if (mode() === "发送预览") mode.set("新建对话");
  }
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
    preview.set({
      request: v.request, selection, practice: !!topic, question: instruction, model: v.model,
      text: [
        v.provider + " · " + v.model + "\n" + v.endpoint,
        "仅限本次发送 · " + new Date(v.expires * 1000).toLocaleTimeString() + " 前有效 · 费用未知",
        ...detail,
      ].join("\n\n"),
    });
    showConversation("发送预览");
  }
  function review(d: Draft, approve: boolean, explanation?: string) {
    safe(async () => {
      await api.reviewActivity(d.draft, approve, explanation);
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
  function send(q = question(), localOnly = false) {
    const text = q.trim();
    if (!text || !leave() || preview()) return;
    safe(async () => {
      const source = selected();
      if (!source.length) throw Error("请先勾选资料或笔记本");
      pendingQuestion.set(text);
      try {
        if (cloud() && !localOnly) {
          const sources = [];
          for (const d of source) {
            if (d.kind === "file") {
              const first = (await agentPassages(d)).find((v) => v.text.trim());
              if (!first) throw Error("请先提取「" + d.title + "」的文字，或通过 Agent 指定其他可读段落。");
              sources.push({ id: d.id, rev: d.rev, part: first.part });
            } else sources.push({ id: d.id, rev: d.rev, part: 0 });
          }
          await showPreview({ sources, global: false, parent: parent() }, text);
        } else {
          const found = scope()
            ? (await api.list(scope(), text)).filter((d) => source.some((s) => s.id === d.id))
            : (await Promise.all(source.map((d) => api.list(d.id, text)))).flat();
          const hits = found.filter((d) => d.kind === "note" || d.kind === "file");
          appendTurn({ id: crypto.randomUUID(), question: text, answer: "", hits });
          showConversation("本地检索");
          if (!localOnly) question.set("");
        }
      } finally {
        pendingQuestion.set("");
      }
    });
  }
  function confirm() {
    safe(async () => {
      const p = preview();
      if (!p) throw Error("请重新预览后再确认");
      cancelPreview();
      if (selectionKey() !== p.selection) throw Error("资料选择或版本已改变，请重新预览");
      pendingQuestion.set(p.question);
      try {
        const v = await api.ask(p.request);
        if (p.practice) {
          await refresh();
          mode.set("");
          question.set("");
          studio.set(v.draft ? "待审核练习" : "");
          return;
        }
        const answer = (await api.get(v.id)).content.response;
        appendTurn({ id: v.id, question: p.question, answer });
        question.set("");
        parent.set(v.id);
        showConversation("对话");
        await refresh();
      } finally {
        pendingQuestion.set("");
      }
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
            <Text style={small()}>{shownAdjustment()?.status === "already_applied"
              ? "当前建议已采用" : "现在不需要调整顺序"}</Text>
          }>
            <Text style={small()}>现在：{recommendationLabel(shownAdjustment()?.adjustment?.change.before)}</Text>
            <Text style={small()}>建议：{recommendationLabel(shownAdjustment()?.adjustment?.change.after)}</Text>
            <Text style={small()}>{shownAdjustment()?.adjustment?.change.after.reason === "remediate"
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
          <Text style={small()}>打开笔记本后选择学习目标。</Text>
        </If>
        <If when={!!scope() && !goals().length}>
          <Text style={small()}>本笔记本还没有学习主题。</Text>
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
              <Text style={small()}>暂无可恢复的历史版本。</Text>
            </If>
            <Each of={shownHistory()?.items ?? []} key={(item) => item.revision}>
              {(item) => (
                <If when={item().goal !== savedGoal()?.goal || (
                  shownHistory()?.items.find((v) => v.revision === savedGoal()?.revision)?.reason === "adjustment" &&
                  item().revision === shownHistory()?.items.find((v) => v.goal === savedGoal()?.goal &&
                    v.reason !== "adjustment")?.revision
                )} else={
                  <Text style={small()}>{(item().goal ?? "未设定目标") +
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
          <Text style={small()}>{adjustmentNotice()?.message}</Text>
        </If>
        <If when={!!path()}>
          <View style={{ backgroundColor: tokens.mistBlueSoft, borderRadius: 12, padding: 12, gap: 8 }}>
            <If when={savedGoal()?.goal !== path()?.goal}>
              <Text style={title()}>{path()?.goal}</Text>
            </If>
            <If when={!!savedGoal() && savedGoal()?.goal !== path()?.goal &&
              !path()?.steps.some((step) => step.reason === "check_source")}>
              <Button icon="save" label="设为学习目标" action={() => {
                const goal = path()?.goal;
                if (goal) changeGoal(goal);
              }} />
            </If>
            <If when={!!path()?.next} else={
              <Text style={small()}>{path()?.ready ? "目标已就绪，暂无推荐练习。" : "暂无可开始的练习，请检查关联资料。"}</Text>
            }>
              <Text style={small()}>{path()?.next?.topic + " · " + reasonLabels[path()?.next?.reason ?? ""]}</Text>
              <Button primary icon="arrow-up-right" label="开始推荐练习" action={startRecommended} />
            </If>
            {adjustmentPanel()}
            <Each of={path()?.steps ?? []} key={(step) => step.topic}>
              {(step) => <Text style={small()}>{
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
  function toggleSources() {
    if (writing() || (busy() && (guide() || agent()))) return;
    const next = !leftOn();
    if (guide() || agent()) closeGuide();
    focused.set(false);
    showL.set(next);
    if (next && narrow()) showR.set(false);
  }
  function toggleInspector() {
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
  }
  function toggleArchive() {
    if (!leave()) return;
    resetConversation();
    archived.set(!archived());
    mode.set("");
    filter.set("");
    safe(() => refresh(true));
  }
  function showSources() {
    focused.set(false);
    showL.set(true);
    if (narrow()) showR.set(false);
  }
  function createSource() {
    if (book()) upload();
    else form("新建笔记本");
  }
  function writeHere() {
    if (availableReader()) writeBeside(paired() && !!range().length);
    else form("新建笔记");
  }
  function revealContent() {
    if (width() < 730) {
      showL.set(false);
      showR.set(false);
    }
  }
  function openThread(d: Doc) {
    if (!leave() || archived() || !threads().some((t) => t.id === d.id && t.book === scope())) return;
    revealContent();
    void safe(async () => {
      const v = await api.get(d.id);
      if (v.study_pack) {
        await reopenPack(v.id);
        return;
      }
      if (v.reading_guide) {
        await reopenGuide(v.id);
        return;
      }
      resetConversation();
      parent.set(v.id);
      appendTurn({ id: v.id, question: v.content.prompt, answer: v.content.response });
      showConversation("对话");
    });
  }
  function entry(d: Doc) {
    if (!archived()) {
      revealContent();
      open(d);
      return;
    }
    if (!leave()) return;
    safe(async () => {
      await api.apply({ op: "archive", id: d.id, rev: d.rev, archived: false });
      await refresh(true);
    });
  }
  // Reserve the native window controls before deciding what fits on the bar.
  const chromeWidth = () => width() - (desktopAvailable ? windowTitleBar().left + windowTitleBar().right : 0);
  const bookRoom = () => chromeWidth() - (chromeWidth() >= 340 ? 256 : 215) - (recovery().length ? 36 : 0);
  const narrow = () => width() < 930;
  const focusedReading = () => focused() && mode() === "阅读";
  const leftOn = () => !focusedReading() && !writing() && !guide() && !agent() && !practicing() && !paired() && showL() && (!narrow() || !showR()),
    rightOn = () =>
      practicing() ? !narrow() && !hideActivities() : !focusedReading() && !writing() && !guide() && !agent() && !paired() && showR() && (!narrow() || !showL());
  const solo = () => guideSolo() || (width() < 730 && (leftOn() || rightOn()));
  const doneActivities = () => activities().filter((a) => a.attempts > 0).length;
  const pendingActivities = () => activities().filter((a) => a.attempts === 0).length;
  const visualDoneCount = () =>
    defaultVisualExperiments.filter((ex) => !!visualUnderstood()[ex.id]).length;
  const completionPct = () => Math.round(100 * doneActivities() / Math.max(1,activities().length));
  const packs = computed(() => threads().filter((d) => d.study_pack && d.book===scope()));
  const savedPacks = computed(() => {
    const ids=new Set<string>();
    return noteLinks.rows().flatMap((link) => {
      if (!link.pack || ids.has(link.pack)) return [];
      ids.add(link.pack);
      return [{ id:link.pack, request:link.request.slice(0,36), title:packs().find((d) => d.id===link.pack)?.title }];
    });
  });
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
  const guideWidth = () => Math.min(width() - 402, companionWidth() ?? Math.min(670, Math.round(width() * 0.44)));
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
  async function reopenPack(id: string, origin?: AgentSeed["origin"]) {
    const book = scope();
    if (!book || archived()) return;
    const value = await api.study.get(book,id);
    if (value.id !== id || value.book !== book) throw Error("学习包与当前笔记本不匹配。");
    const clips = await sourceClips(docs(),value.sources);
    if (scope() !== book || sessionInvalid() || archived()) return;
    if (origin) {
      if (origin.note !== note() || origin.note.book !== book || !availableReader() || dirty()) return;
      // Keep the saved snapshot in the reader. Only a deliberate source
      // jump replaces it, without remounting the exercise or grading a draft.
      clearTextSelection();
      batch(() => {
        guide.set(undefined);
        rendered.set(true);
        agent.set({ key: crypto.randomUUID(), doc: origin.note, origin, clips, goal: value.prompt ?? "", study: true, pack: value });
        guidePaused.set(false);
      });
      return;
    }
    const first = clips[value.points[0].source-1];
    if (!first || !await openPart(first.doc,first.source.part))
      throw Error("请检查学习包的原文是否仍在本册。");
    revealContent();
    highlightPart(value.points[0].quote);
    agent.set({key:crypto.randomUUID(),doc:first.doc,clips,goal:value.prompt ?? "",study:true,pack:value});
    guidePaused.set(false);
  }
  function detachStudyNote(key: string) {
    const current = agent();
    if (current?.origin && current.key === key) agent.set({ ...current, origin: undefined });
  }
  function returnToStudyNote() {
    const current = agent(), saved = current?.origin?.note;
    if (!current || !saved || !leave() || scope() !== saved.book) return;
    void safe(async () => {
      if (saved.id !== note()?.id || saved.rev !== note()?.rev) {
        if (!await read({ ...saved, exactRevision: true, keepAgent: true }, undefined, true)) return;
        rememberReader();
      }
      if (guideSolo()) guidePaused.set(true);
      revealContent();
    });
  }
  function writePack(pack: StudyPack, studyLabels: string[], metric?: string) {
    const current=agent();
    if (!current || !leave() || pack.book!==scope()) return;
    writing.set({ doc: current.doc, label: pack.title, pack, studyLabels, metric });
  }
  function beginAgent(fromComposer = false, fromPaper = false, study = false) {
    if (!leave()) return;
    if (agent()) {
      guidePaused.set(false);
      return;
    }
    const book = scope();
    const current = fromPaper ? pinned() : note();
    // Snapshot the library order only when starting a new task. A later
    // sort must never renumber an open preview or an existing citation.
    const available = displayDocs().filter((d) => d.book===book && (d.kind==="file" || d.kind==="note"));
    const ids = new Set(chosen());
    const picked = available.filter((d) => ids.has(d.id));
    const items = fromComposer ? (picked.length ? picked : study ? available.slice(0,1) : []) : current ? [current] : [];
    if (!book || !items.length || archived()) return;
    const goal=fromComposer ? question().trim().slice(0,2000) : "";
    void safe(async () => {
      let clips: Clip[] = [];
      let warning = "";
      let selection: StudySelection | undefined;
      if (fromComposer) {
        // A document is a collection of addressable parts. Pick a bounded,
        // reviewable set across all the selected files, including later pages.
        if (picked.length>0 && items.length<=16) {
          selection=await api.study.select(book,items,goal,study?64:16);
          clips=await sourceClips(items,selection.sources);
          if (!study && selection.coverage.some((s) => s.used<s.chars || !s.used))
            warning="已在各份资料中选取部分原文。请核对选段，也可切换到交互学习包。";
        } else if (items.length>16) {
          warning="一次最多自动取材 16 份。请从本册选择要用的资料。";
        } else {
          warning="请先选择要用的资料或手动加入原文。";
        }
        const initial=clips[0]?.doc ?? items[0];
        if (!await read({ ...initial, exactRevision:true, initialPart:clips[0]?.source.part })) return;
        rememberReader();
      } else {
        try { clips.push(await captureSource(items[0])); }
        catch (e) {
          if (e instanceof SessionChanged) throw e;
          warning = selectionIssue || "当前部分无法直接添加。请划选较短的文字，或通过「选资料」指定其他段落。";
        }
      }
      const opened = fromPaper ? pinned() : note();
      const first=clips[0]?.doc ?? items[0];
      if (!availableReader() || scope() !== book || opened?.id !== first.id || opened.rev !== first.rev) return;
      closeGuide();
      agent.set({ key: crypto.randomUUID(), doc: opened, goal, clips, warning, selection, study });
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
      if (await read({ ...receipt, title: "", kind: "note", exactRevision: true }, undefined, true)) {
        revealContent();
        rememberReader();
      }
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
      if (await read({ ...doc, exactRevision: true }, undefined, !!writing()?.pack, beside)) {
        // A narrow window may still have Studio selected beneath the
        // writer. Reveal the saved note before dismissing the writer.
        revealContent();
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
  async function openPart(doc: Doc, part: number, keepAgent = false) {
    if (!await read({ ...doc, exactRevision: true, initialPart: part, keepAgent })) return false;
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
  // Ctrl/Cmd+K only navigates locally. Other shortcuts remain inactive in inputs.
  function navigationActions(): WorkspaceAction[] {
    const actions: WorkspaceAction[] = [];
    if (!archived()) {
      if (availableReader() || (scope() && selected().length)) {
        if (selected().length) actions.push({ id:"study-pack",label:"从已选资料生成交互学习包",icon:"sparkles",
          keywords:["图解","题目","清单","图表","学习包"],run:() => beginAgent(true,false,true) });
        actions.push({ id: "agent", label: "Agent 研读", icon: "network", keywords: ["智能体","研读","分析"],
          shortcut: availableReader() ? "alt+a" : undefined, run: () => beginAgent(!availableReader(), paired() && !!range().length) });
        actions.push({ id: "guide", label: "交互伴读", icon: "sparkles", keywords: ["自测","清单","练习"],
          run: () => availableReader() ? beginGuide() : chooseGuide() });
      }
      if (scope()) {
        actions.push({ id: "write", label: availableReader() ? "边读边写" : "新建笔记", icon: "square-pen",
          keywords: ["写笔记","摘录","记录"], shortcut: availableReader() ? "alt+n" : undefined, run: writeHere });
        actions.push({ id: "import", label: "添加资料", icon: "plus", keywords: ["导入","文件"], run: upload });
      }
      if (availableReader() && !paired() && !activeGuide() && width() >= 760) {
        actions.push({ id: "focus", label: focusedReading() ? "退出专注阅读" : "专注阅读", icon: "maximize-2",
          shortcut: "alt+r", run: () => focused.set(!focused()) });
      }
      if (threads().length) actions.push({ id: "history", label: "对话历史", icon: "clock", run: () => form("对话历史") });
    }
    if (scope()) actions.push({ id: "library", label: "全部笔记本", icon: "library", run: () => change() });
    actions.push({ id: "create", label: "新建笔记本", icon: "notebook-text", run: () => form("新建笔记本") });
    actions.push({ id: "settings", label: "工作空间设置", icon: "settings", keywords: ["模型", "Gemini", "API", "商汤", "SenseNova"], run: () => configureModel() });
    return actions;
  }
  const documentHeading = () => mode() === "阅读" && !reviewingReader() && note()?.kind === "file" && !singlePage();
  const headerActions = () => documentHeading() && readerSpan() >= 610;
  // Linked notes have at least one additional action. Use the actual reader
  // width so opening citations or an exercise can't squeeze a long title.
  const stackReadingActions = () => {
    const count = savedPacks().length;
    return count > 1 || readerSpan() < (count ? 756 : 598);
  };
  const headingSize = () => stackReadingActions() || paired() ? 18 : note()?.kind === "file" ? 20 : 23;
  function ReadingActions() {
    return (
      <If when={availableReader() && !writing() && !printMode()}>
        <Toolbar accessibilityLabel="阅读工具" style={{ ...rail, flexWrap: "wrap" }}>
          <Each of={savedPacks()} key={(s) => s.id}>
            {(s) => <Tool label={savedPacks().length>1?s().title?.slice(0,13):"打开学习包"} name={"打开交互学习包 "+(s().title??"")}
              tip={s().title} icon="network" kind="subtle" selected={agent()?.origin?.request === s().request && !guidePaused()}
              onPress={() => followLink("#gewu-study-"+s().request)} />}
          </Each>
          <Tool icon="square-pen" label="写笔记" name="边读边写" tip={"边读边写 · " + keymap.label("alt+n")} onPress={() => writeBeside()} />
          <Tool icon="sparkles" label={guidePaused() && guide() ? "返回伴读" : guide() ? "重新选文" : "交互伴读"}
            tip="生成要点图、清单与自测题" kind="subtle" onPress={() => beginGuide()} />
          <Tool icon="network" label={guidePaused() && agent() ? "返回 Agent" : "Agent"} compact
            selected={!!agent()} kind={agent() ? undefined : "solid"} testID="reader-agent"
            tip={"四步研读任务 · " + keymap.label("alt+a")} onPress={() => beginAgent()} />
        </Toolbar>
      </If>
    );
  }
  const canSearch = () => !visualLab.expanded() && !practicing() && !writing() && !activeGuide() && !reviewingResearch() && !historyOpen() && !archived();
  effect(() => {
    if (!canSearch()) { palette.set(undefined); return; }
    return keymap.bind("mod+k", () => palette.set("all"), {repeat: false});
  });
  effect(() => {
    if (!availableReader() || writing() || palette() || visualLab.expanded()) return;
    return keymap.bind({
      "alt+a": () => beginAgent(false, paired() && !!range().length),
      "alt+n": () => writeBeside(paired() && !!range().length),
      "alt+r": () => { if (width() >= 760 && !activeGuide() && !paired()) focused.set(!focused()); },
    }, { when: "notEditing", repeat: false });
  });
  function Composer(p: { side?: boolean }) {
    return (
      <WorkspaceComposer side={p.side} value={question()} setValue={(value) => question.set(value)} busy={busy()}
        selected={selected()} send={(value) => send(value)} model={cloud() ? config().model : null}
        inBook={!!scope()} add={createSource} sources={showSources}
        remove={(id) => chosen.set(chosen().filter((item) => item !== id))}
        configure={config().ai_config ? () => configureModel() : undefined}
        guide={!!scope() && !!chosen().length ? () => chooseGuide() : undefined}
        agent={!!scope() && !!chosen().length ? () => beginAgent(true) : undefined} />
    );
  }
  let sideScroll: ScrollRef | undefined, mainScroll: ScrollRef | undefined;
  function Transcript(p: { side?: boolean }) {
    const empty = () => !turns().length && !preview() && !pendingQuestion();
    return (
      <View style={{ gap: 12, width: "100%", maxWidth: 760, alignSelf: "center" }}>
        <If when={empty()}>
          <If when={threads().length > 0} else={
            <View style={{ alignItems: "center", paddingVertical: height() < 520 ? 6 : 36, gap: 9 }}>
              <Icon name={cloud() ? "sparkles" : "message-circle"} color={tokens.mistBlueText} size={26} />
              <Text style={{ ...ui.section, fontSize: 16 }}>{cloud() ? "想弄懂什么？" : "查找学习资料"}</Text>
              <Text style={{ ...ui.text, textAlign: "center", color: tokens.secondary, maxWidth: 260 }}>
                {!docs().length ? scope() ? "导入资料后，就可以在这里提问。" : "新建笔记本，开始整理学习资料。" :
                 !selected().length ? "选择本次要用的资料。" : cloud() ? "提问后可以先核对引用的原文。" : "输入关键词，在选中的内容里查找。"}
              </Text>
              <If when={!docs().length} else={
                <If when={!selected().length} else={
                  <If when={!!scope() && !cloud() && !!config().ai_config}>
                    <Tool label="配置模型" icon="settings" kind="subtle" onPress={() => configureModel()} />
                  </If>
                }>
                  <Tool label={scope() ? "选择资料" : "选择笔记本"} icon="layers" kind="subtle" onPress={showSources} />
                </If>
              }>
                <Tool label={scope() ? "导入资料" : "新建笔记本"} icon="plus" kind="subtle"
                  name={scope() ? "对话中导入资料" : "对话中新建笔记本"} onPress={createSource} />
              </If>
            </View>
          }>
            <View style={{ gap: 3 }}>
              <View style={{ ...row, justifyContent: "space-between" }}>
                <Text style={ui.section}>最近对话</Text>
                <Tool icon="clock" label={"历史对话 · " + threads().length} onPress={() => form("对话历史")} />
              </View>
              <Each of={threads().slice(0,6)} key={(d) => d.id}>
                {(d) => <ThreadRow doc={d()} compact open={openThread} />}
              </Each>
            </View>
          </If>
          <If when={!!scope() && (availableReader() || !!selected().length)}>
            <Tool icon="sparkles" label="随文生成要点和练习" kind="subtle"
              onPress={() => availableReader() ? beginGuide(false, question().trim()) : chooseGuide()} />
          </If>
        </If>
        <ChatTranscript turns={turns()} review={preview()} busy={busy()} side={p.side}
          open={entry} confirm={confirm} cancel={cancelPreview}
          reveal={(y) => (p.side ? sideScroll : mainScroll)?.scrollTo({ y, animated: false })} />
        <If when={!!pendingQuestion()}>
          <View style={{ gap: 6 }}>
            <Text style={{ ...ui.text, numberOfLines: 3, alignSelf: "flex-end" }}>{pendingQuestion()}</Text>
            <Text style={ui.caption}>{cloud() ? "正在处理提问…" : "正在检索…"}</Text>
          </View>
        </If>
      </View>
    );
  }
  function activityList(list: () => Activity[]) {
    return (
      <View style={{ gap: 2 }}>
        <Each of={list()} key={(a) => a.id}>
          {(a) => (
            <ActivityRow activity={a()} inBook={!!scope()} book={books().find((b) => b.id === a().book)?.title}
              active={practicing() && current()?.id === a().id}
              action={() => { if (!practicing() || current()?.id !== a().id) start(a()); }} />
          )}
        </Each>
        <If when={!list().length}>
          <Text style={{ ...small(), paddingVertical: 12 }}>暂无学习活动</Text>
        </If>
      </View>
    );
  }
  return (
    <View testID="workspace" style={{ flex: 1, backgroundColor: tokens.canvas }}
      onLayout={(e) => { width.set(e.bounds.size.width); height.set(e.bounds.size.height); }}>
      <View testID="title-bar" desktop={{ windowDrag: true }}
        style={{
          ...row, height: Math.max(48, desktopAvailable ? windowTitleBar().height : 48),
          paddingLeft: (width() < 530 ? 5 : 12) + (desktopAvailable ? windowTitleBar().left : 0),
          paddingRight: (width() < 530 ? 5 : 12) + (desktopAvailable ? windowTitleBar().right : 0),
          gap: width() < 600 ? 2 : 7, backgroundColor: tokens.titlebar,
          borderBottomWidth: 1, borderColor: tokens.hairline,
        }}>
        <BaseButton testID="library-home" accessibilityLabel="格物，返回全部笔记本"
          tooltip={tip("格物 · 返回全部笔记本")} onPress={() => change()}
          style={{ ...rail, width: chromeWidth() < 245 ? 27 : 34, height: 34, justifyContent: "center", borderRadius: 9 }}
          focusVisibleStyle={toolFocus()} hoverStyle={{ backgroundColor: tokens.hover }} activeStyle={{ opacity: 0.7 }}>
          <Logo size={chromeWidth() < 245 ? 24 : 27} />
        </BaseButton>
        <BaseButton onPress={() => form("切换笔记本")} accessibilityLabel={"切换笔记本 · " + heading()}
          tooltip={hint(heading())} focusVisibleStyle={toolFocus()} activeStyle={{ opacity: 0.7 }}
          style={{ ...rail, minWidth: 21, flexShrink: 1, height: 32, paddingHorizontal: chromeWidth() < 245 ? 3 : 6, gap: 4, borderRadius: 7 }}
          hoverStyle={{ backgroundColor: tokens.hover }}>
          <If when={bookRoom() > 32}>
            <Text style={{ numberOfLines: 1, fontSize: 13.5, fontWeight: 550, flexShrink: 1,
              maxWidth: Math.min(210,bookRoom()), color: tokens.ink }}>
              {heading()}
            </Text>
          </If>
          <Icon name="chevron-down" size={14} color={tokens.secondary} />
        </BaseButton>
        <If when={canSearch()} else={<View style={{ flex: 1 }} />}>
          <WorkspaceSearch width={width()} height={height()} open={!!palette()} setOpen={(v) => palette.set(v ? "all" : undefined)}
            docs={displayDocs()} threads={palette() === "all" ? threads() : []}
            actions={palette() === "all" ? navigationActions() : []} read={entry} reopen={openThread}
            lookup={palette() === "all" && chosen().length ? (q) => send(q,true) : undefined} />
        </If>
        <If when={width() > 780}>
          <View style={{ ...rail, gap: 6, maxWidth: width() > 1200 ? 200 : 119 }}>
            <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor:
              connection() ? tokens.dangerText : busy() ? tokens.lavender : tokens.emeraldText }} />
            <Text style={{ ...ui.caption, numberOfLines: 1, flexShrink: 1 }}>
              {connection() ? "连接中断" : busy() ? "处理中…" : dirty() ? draftState() : config().demo ? "本地示例库" : "本地工作库"}
            </Text>
          </View>
        </If>
        <If when={chromeWidth() >= 340}>
          <ProgressMenu inBook={!!scope()} count={docs().length} done={doneActivities()} total={activities().length}
            stats={progress()} understood={visualDoneCount()} diagrams={defaultVisualExperiments.length}
            compact={width() < 840} percent={completionPct()} />
        </If>
        <If when={recovery().length > 0 && chromeWidth() >= 250}>
          <Tool icon="clock" label={width() > 600 ? "待恢复 " + recovery().length : undefined}
            name={"待恢复 " + recovery().length} onPress={listRecovery} />
        </If>
        <View style={{ ...rail, gap: 3, paddingLeft: width() > 600 ? 9 : 3, borderLeftWidth: 1, borderColor: tokens.hairline }}>
          <If when={!practicing() && !paired()}>
            <PanelSwitch side="left" on={leftOn()} toggle={toggleSources}
              disabled={!!writing() || (busy() && !!(guide() || agent()))} />
          </If>
          <If when={!paired() && (!practicing() || !narrow())}>
            <PanelSwitch side="right" on={rightOn()} toggle={toggleInspector}
              disabled={!!writing() || (busy() && !!(guide() || agent()))} />
          </If>
          <If when={width() >= 940}><AppearanceSwitch preference={appearance} /></If>
          <Tool icon="settings" name="工作空间设置" onPress={() => configureModel()} />
        </View>
      </View>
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
            borderColor: token("danger-border"),
            borderRadius: 12,
            borderCurve: "continuous",
          }}
        >
          <Text style={{ ...field(), fontSize: 13.5, color: tokens.dangerText }}>{error()}</Text>
          <Button icon="x" action={() => error.set("")} />
        </View>
      </If>
      <ResizablePanelGroup axis="horizontal" style={{ flex: 1 }} handleAccessibilityLabel="调整工作区分栏"
        handleStyle={{ backgroundColor: tokens.hairline }}
        handleThumbClass="group-hover:bg-handle group-active:bg-ring group-focus-visible:bg-ring"
        handleThumbStyle={{ width: 3, height: 32, borderRadius: 3 }}>
        <ResizablePanel visible={leftOn()} size={solo() ? undefined : left()} minSize={solo() ? 0 : 218}
          maxSize={solo() ? undefined : 400} onResize={(e) => { if (!solo()) left.set(e.size); }}>
          <If when={leftOn()}>
            <SourceNavigator docs={displayDocs()} byTitle={byTitle()} sort={() => byTitle.set(!byTitle())}
              scope={scope()} archive={archived()} chosen={chosen()} query={filter()}
              current={mode() === "阅读" ? note()?.id : undefined} setQuery={(q) => filter.set(q)}
              setChosen={(ids) => chosen.set(ids)} open={entry} add={createSource} write={writeHere}
              toggleArchive={toggleArchive} hide={() => showL.set(false)} />
          </If>
        </ResizablePanel>
        <ResizablePanel visible={paired() && !guideSolo() && (activeGuide() ? paperGuide() : !narrow())}
          size={paperGuide() ? undefined : paperWidth()} minSize={paperGuide() ? 390 : Math.max(320,splitWidth() * 0.4)}
          maxSize={paperGuide() ? undefined : Math.max(320,Math.min(splitWidth()-360,splitWidth()*0.85))}
          onResize={({size}) => {
            if (paperGuide() || !paired() || narrow()) return;
            ratio.set(Math.max(0.4,Math.min(0.85,size / splitWidth())));
            rememberReader(180);
          }}>
          <If when={paired() && !guideSolo() && (activeGuide() ? paperGuide() : !narrow())}>
            <View style={ui.pane}>
              <View style={ui.panelHeader}>
                <Icon name="book-open" color={tokens.mistBlueText} size={21} />
                <Text style={{ ...title(), flex: 1 }}>{pinned()?.title}</Text>
                <PdfZoomControls />
                <If when={!reviewingReader()}>
                  <Button icon="x" label="结束分屏" action={unpin} />
                </If>
              </View>
              <View style={{ flex: 1, paddingHorizontal: 9, paddingBottom: 6, gap: 4 }}>
                <Paper view={pdfDisplay}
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
                <View style={{ ...rail, flexWrap: "wrap", paddingTop: 4 }}>
                  <Tool icon="chevron-left" name="上一页" disabled={!page()?.index} onPress={() => navigate(-1)} />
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
                    <Text style={{ ...small(), fontWeight: 600, ...tabularNums }}>
                      {(page()?.index ?? 0) + 1 + " / " + page()?.pages}
                    </Text>
                  </View>
                  <Tool icon="chevron-right" name="下一页" disabled={(page()?.index ?? 0)+1 >= (page()?.pages ?? 1)} onPress={() => navigate(1)} />
                  <PdfMode view={pdfDisplay} compact={paperWidth() < 530} />
                  <Text style={{ ...small(), flex: 1, numberOfLines: 1 }}>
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
                        boxShadow: tokens.raised,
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
          </If>
        </ResizablePanel>
        <ResizablePanel visible={practicing() || (!solo() && !paperGuide())}
          minSize={width() < 730 ? 0 : paired() ? 360 : activeGuide() ? 390 : 410}>
          <If when={practicing()}>
            <View style={{ ...ui.pane, flex: 1, minWidth: 0 }}>
              <View style={{ ...ui.panelHeader, borderBottomWidth: 1, borderColor: tokens.borderSubtle }}>
                <Icon
                  name={quiz()?.exercise.kind === "flashcard" ? "layers" : "list-checks"}
                  color={tokens.mistBlueText}
                  size={22}
                />
                <Text style={title()}>{quiz()?.exercise.kind === "flashcard" ? "学习卡片" : "练习测试"}</Text>
                <View style={{ flex: 1 }} />
                <Button icon="x" label="退出练习" action={finishPractice} />
              </View>
              <Scroll style={{ flex: 1 }}>
                <View style={{ width: "100%", maxWidth: 810, alignSelf: "center", paddingHorizontal: width() < 700 ? 18 : 40, paddingVertical: 32, gap: 20 }}>
                  <Text style={{ color: tokens.mistBlueText, fontSize: 17, fontWeight: 600 }}>{current()?.topic}</Text>
                  <ReadingText text={quiz()?.prompt ?? ""} face={{ fontSize: width() < 700 ? 20 : 23,
                    lineHeight: width() < 700 ? 31 : 36, fontWeight: 650 }} />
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
                                      borderColor: tokens.hairline,
                                      borderRadius: 12,
                                      backgroundColor: tokens.paperSubtle,
                                      padding: 16,
                                    }}
                                    focusStyle={toolFocus()} accessibilityLabel="填写答案" value={reply()}
                                    onChange={(e) => reply.set(e.value)}
                                    placeholder="填写答案"
                                  />
                                }
                              >
                                <ChoiceList quiz={quiz()!} picks={checks()} disabled={busy()}
                                  setPicks={(next) => checks.set(next)} />
                              </If>
                              <Text style={{ ...title(), fontSize: 16 }}>演算草稿</Text>
                              <Input
                                multiline
                                focusStyle={toolFocus()} accessibilityLabel="演算草稿" value={scratch()}
                                onChange={(e) => scratch.set(e.value)}
                                placeholder="写下解题思路，仅本题可见，不参与评分"
                                style={{
                                  height: 144,
                                  fontSize: 16,
                                  lineHeight: 26,
                                  padding: 16,
                                  borderRadius: 12,
                                  borderWidth: 1,
                                  borderColor: tokens.borderSubtle,
                                }}
                              />
                              <SubmitAnswer
                                disabled={busy() || (quiz()?.exercise.kind === "multiple" && !checks().length)}
                                submit={() =>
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
                            <Text style={title()}>{quiz()?.back}</Text>
                            <Button primary icon="check" label="记住了" action={() => submit(true)} />
                            <Button icon="rotate-ccw" label="还需复习" action={() => submit(false)} />
                          </If>
                        </If>
                      </View>
                    }
                  >
                    <If when={quiz()?.exercise.kind !== "flashcard"}>
                      <Text style={title()}>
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
                        borderColor: result()?.correct ? tokens.mistBlueBorder : token("danger-border"),
                        backgroundColor: result()?.correct ? tokens.mistBlueSoft : tokens.blushSoft,
                      }}
                    >
                      <Text
                        style={{
                          ...title(),
                          color: result()?.correct ? tokens.mistBlueText : tokens.blushText,
                        }}
                      >
                        {result()?.correct ? "回答正确" : "加入复习"}
                      </Text>
                      <If when={!result()?.correct && !!referenceAnswer(quiz()!,result()!)}>
                        <Text style={ui.section}>{"参考答案  " + referenceAnswer(quiz()!,result()!)}</Text>
                      </If>
                      <If when={!!result()?.explanation_edited}><Text style={ui.caption}>解析已手动修订</Text></If>
                      <ReadingText text={result()?.explanation ?? ""} />
                    </View>
                    <If when={!!scratch().trim()}>
                      <Text style={small()}>演算草稿</Text>
                      <Text style={{ fontSize: 16, lineHeight: 26, color: tokens.ink }}>{scratch()}</Text>
                    </If>
                    <Button icon="rotate-ccw" label="再练一次" action={() => start(current()!)} />
                    <Button primary icon="check" label="完成" action={finishPractice} />
                  </If>
                </View>
              </Scroll>
            </View>
          </If>
          <If when={!solo() && !practicing() && !paperGuide()}>
            <View style={{ ...ui.pane, flex: 1, minWidth: 0 }}>
              <View style={{ ...ui.panelHeader, paddingHorizontal: width() < 530 ? 10 : 15, gap: width() < 530 ? 3 : 8 }}>
                <If when={mode() === "阅读" && !!note() && !reviewingReader()} else={
                  <Icon name={showHome() ? "library" : mode() === "工作空间设置" ? "settings" : "message-square"}
                    color={tokens.mistBlueText} size={19} />
                }>
                  <FileBadge doc={note()!} small />
                </If>
                <If when={documentHeading()} else={
                  <Text role="header" style={{ ...title(), flex: 1, numberOfLines: 1 }}>
                    {reviewingReader() ? "审阅稿" : paired() ? "笔记" : paneTitle()}
                  </Text>
                }>
                  <Text role="header" tooltip={hint(note()?.title ?? "")}
                    style={{ ...title(), flex: 1, numberOfLines: 1, fontSize: 16 }}>{note()?.title}</Text>
                  <If when={headerActions()}><ReadingActions /></If>
                </If>
                <If when={mode() === "阅读" && !paired() && !activeGuide() && !reviewingReader() && !historyOpen() && width() >= 760}>
                  <Tool name={focusedReading() ? "退出专注阅读" : "专注阅读"} icon="maximize-2"
                    label={focusedReading() && readerSpan() > 820 ? "退出专注" : undefined}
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
                  <If when={!paired() && !activeGuide()}>
                    <Button icon="layers" label={width() < 470 ? undefined : citationLabel()}
                      accessibleLabel={citationLabel()} action={showLinks} />
                  </If>
                  <If when={paired() && narrow()}>
                    <Button icon="x" label="结束分屏" action={unpin} />
                  </If>
                </If>
                <If when={threads().length > 0 && !mode()}>
                  <Button icon="clock" accessibleLabel="打开对话历史" action={() => form("对话历史")} />
                </If>
                <If when={canReviewResearch() && !reviewingResearch() &&
                  (!mode() || mode() === "对话历史" || !!reviewablePaper())}>
                  <Button icon="file-text" label="审阅稿" action={openResearchReview} />
                </If>
                <If
                  when={!showHome()}
                  else={
                    <Button
                      icon="plus"
                      label="新建对话"
                      action={newConversation}
                    />
                  }
                >
                  <If when={reviewingReader()} else={
                    <Button icon={settingsAgent() ? "chevron-left" : "x"} label={settingsAgent() ? "返回 Agent" : dirty() ? "放弃编辑" : ""} action={closeEditor}
                      accessibleLabel={mode() === "工作空间设置" ? "关闭工作空间设置" : dirty() ? "放弃编辑" : "关闭" + mode()} />
                  }>
                    <Button icon="x" label="返回阅读" action={closeResearchReview} />
                  </If>
                </If>
              </View>
              <If
                when={mode() === "阅读" && !reviewingReader()}
                else={
                  <Scroll ref={mainScroll} style={{ flex: 1 }}>
                    <View style={{ width: "100%", maxWidth: mode() === "工作空间设置" ? 812 : undefined, alignSelf: "center",
                      paddingHorizontal: width() < 510 ? 14 : 22, paddingTop: 14, paddingBottom: 18, gap: 16 }}>
                      <If when={showHome()}>
                        <LibraryHome book={book()} docs={displayDocs()} threads={threads()} activities={activities()}
                          archive={archived()} pending={busy()} open={entry} reopen={openThread}
                          create={createSource} write={writeHere} restore={toggleArchive}
                          launch={() => {
                            if (canSearch()) palette.set("docs");
                            else { showL.set(true); if (narrow()) showR.set(false); }
                          }}
                          history={() => form("对话历史")} />
                      </If>
                      <If when={mode() === "新建笔记" || mode() === "新建笔记本"}>
                        <Input
                          style={{
                            ...field(),
                            flex: undefined,
                            height: 50,
                            backgroundColor: tokens.paperSubtle,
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
                        <Text style={title()}>选择一份资料开始阅读</Text>
                        <Text style={small()}>伴读只使用当前部分或你划选的文字。</Text>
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
                              action={() => openThread(d())}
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
                        <Text style={small()}>
                          恢复将创建独立的笔记副本。其他窗口正在编辑的草稿也可能出现在这里。
                        </Text>
                        <If when={!recovery().length}>
                          <Text style={title()}>没有待恢复的草稿</Text>
                        </If>
                        <Each of={recovery()} key={(r) => r.slot}>
                          {(r) => (
                            <View style={{ gap: 8 }}>
                              <Text style={title()}>{r().title}</Text>
                              <Text style={small()}>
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
                            <Text style={{ ...title(), fontSize: 20 }}>为本次研读选择模型</Text>
                            <Text style={{ ...small(), lineHeight: 20 }}>
                              {settingsAgent()?.clips.length + " 段选文和问题已保留。保存配置后点「返回 Agent」，核对内容再发送。"}
                            </Text>
                          </View>
                        }>
                          <View style={{ gap: 15, padding: 15, borderRadius: 12, borderWidth: 1, borderColor: tokens.hairline }}>
                            <AppearanceSettings preference={appearance} />
                            <If when={!!config().session}>
                              <View style={{ gap: 8, paddingTop: 12, borderTopWidth: 1, borderColor: tokens.divider }}>
                                <Text role="header" style={ui.section}>{"本机窗口 · " + readerWindow()}</Text>
                                <Text style={ui.caption}>每个窗口名独立记住上次阅读的位置和标签。新窗口默认使用 main。</Text>
                                <View style={{ ...rail, flexWrap: "wrap", gap: 7 }}>
                                  <Input style={{ ...field(), height: 36, minWidth: 116, paddingHorizontal: 10, borderRadius: ui.radius,
                                      borderWidth: 1, borderColor: tokens.hairline, backgroundColor: tokens.paperSubtle }}
                                    focusStyle={toolFocus()} value={windowInput()} onChange={(e) => windowInput.set(e.value)}
                                    placeholder="窗口名，如 study" onSubmit={() => change(undefined, windowInput())} />
                                  <Tool icon="arrow-up-right" kind="subtle" label="切换窗口布局"
                                    onPress={() => change(undefined, windowInput())} />
                                  <If when={readerWindow() !== "main"}>
                                    <Tool icon="panel-left" label="返回主窗口布局" onPress={() => change(undefined, "main")} />
                                  </If>
                                </View>
                              </View>
                            </If>
                            <View style={{ ...rail, flexWrap: "wrap", gap: 8, paddingTop: 11, borderTopWidth: 1, borderColor: tokens.divider }}>
                              <Tool icon="clock" kind="quiet" label="查看未保存草稿" onPress={listRecovery} />
                              <Tool icon="circle-check" kind="quiet" label="检查数据库完整性" onPress={checkDatabase} />
                            </View>
                            <If when={!!checking()}><Text style={ui.caption}>{checking()}</Text></If>
                          </View>
                        </If>
                        <If
                          when={!!config().ai_config}
                          else={
                            <>
                              <Text style={title()}>{config().model || "模型未配置"}</Text>
                              <Text style={field()}>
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
                                <Text style={{ fontSize: 15, fontWeight: 650, color: tokens.ink }}>模型与 API 配置</Text>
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
                                        : tokens.divider,
                                }}
                              >
                                <Text
                                  style={{
                                    fontSize: 11,
                                    fontWeight: 600,
                                    color:
                                      aiKeySource() === "credential"
                                        ? tokens.mistBlueText
                                        : aiKeySource() === "env"
                                          ? tokens.lavenderText
                                          : tokens.secondary,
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
                              <Text style={{ ...small(), fontWeight: 600 }}>供应商</Text>
                              <Scroll horizontal style={{ height: 40, flexShrink: 0 }}>
                                <Modes options={Object.values(providers)} active={providers[aiProvider()]} onChange={chooseProvider}
                                  disabled={!aiLoaded() || aiSaving()} />
                              </Scroll>
                            </View>

                            <View style={{ gap: 5 }}>
                              <Text style={{ ...small(), fontWeight: 600 }}>模型名称</Text>
                              <Input
                                testID="ai-model-input"
                                style={{
                                  height: 38,
                                  fontSize: 13.5,
                                  color: tokens.ink,
                                  backgroundColor: tokens.paper,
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
                                    : aiProvider() === "sensenova" ? "填写 Token Plan 可用的模型 ID"
                                    : aiProvider() === "gemini" ? "填写 Google AI Studio 中可用的模型 ID"
                                      : "例如：gpt-4o-mini / qwen2.5:14b"
                                }
                              />
                            </View>

                            <If when={aiProvider() === "gemini" || aiProvider() === "sensenova"} else={
                              <View style={{ gap: 5 }}>
                                <Text style={{ ...small(), fontWeight: 600 }}>自定义接口地址（Base URL，可选）</Text>
                                <Input
                                  testID="ai-baseurl-input"
                                  style={{
                                    height: 38,
                                    fontSize: 13.5,
                                    color: tokens.ink,
                                    backgroundColor: tokens.paper,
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
                                <Text style={{ ...small(), fontWeight: 600 }}>{aiProvider()==="sensenova" ? "SenseNova · 中国区 Token Plan" : "Google Gemini · 官方兼容接口"}</Text>
                                <Text style={{ ...small(), lineHeight: 19 }}>{aiProvider()==="sensenova" ? "https://token.sensenova.cn/v1/chat/completions" : "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions"}</Text>
                                <Text style={{ ...small(), lineHeight: 19 }}>{aiProvider()==="sensenova" ? "填写此套餐的独立密钥。可按控制台权限更改模型，保存后预览任务。" : "使用独立的 Gemini API Key。保存后可在阅读器里预览任务。"}</Text>
                              </View>
                            </If>

                            <View style={{ gap: 5 }}>
                              <Text style={{ ...small(), fontWeight: 600 }}>API Key</Text>
                              <Input
                                testID="ai-key-input"
                                masked
                                style={{
                                  height: 38,
                                  fontSize: 13.5,
                                  color: tokens.ink,
                                  backgroundColor: tokens.paper,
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
                                    : tokens.mistBlueText,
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
                              companionWidth.set(undefined);
                              left.set(248);
                              right.set(328);
                              showL.set(true);
                              showR.set(true);
                              mode.set("");
                            }}
                          />
                        </If>
                      </If>
                      <If when={centerChat()}>
                        <Transcript />
                      </If>
                    </View>
                  </Scroll>
                }
              >
                <View style={{ flex: 1, paddingHorizontal: paired() || width() < 560 ? 12 : 20, paddingTop: documentHeading() ? 8 : 14, paddingBottom: 6, gap: documentHeading() ? 6 : 9 }}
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
                            style={{ ...chip, width: 32, paddingHorizontal: 0 }} hoverStyle={{ backgroundColor: tokens.mistBlueSoft }}>
                            <Text style={{ color: tokens.secondary, fontSize: 16 }}>{dir() < 0 ? "←" : "→"}</Text>
                          </View>
                        )}
                      </Each>
                    </View>
                  </If>
                  <If when={!documentHeading()} else={<If when={!headerActions()}><ReadingActions /></If>}>
                    <View style={{ ...row, flexDirection: stackReadingActions() ? "column" : "row",
                      alignItems: stackReadingActions() ? "stretch" : "center", gap: 7 }}>
                      <Text role="header" testID="reader-title" tooltip={hint(note()?.title ?? "")}
                        style={{ ...title(), flex: stackReadingActions() ? undefined : 1, minWidth: 100, numberOfLines: 2,
                          fontSize: headingSize(), lineHeight: headingSize() + 8 }}>
                        {note()?.title}
                      </Text>
                      <ReadingActions />
                    </View>
                  </If>
                  <Each of={researchSourceNotes()} key={(d) => d.id}>
                    {(d) => <ResearchSources note={d()} canOpen={leave} isCurrent={researchSourceIsCurrent} />}
                  </Each>
                  <If when={conflict()}>
                    <Text style={{ color: tokens.dangerText }}>原文已在其他位置更改。已保留你的编辑，可另存副本。</Text>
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
                                      style={{ ...field(), lineHeight: 27, fontSize: 16 }}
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
                                          backgroundColor: section().focus ? tokens.creamSoft : tokens.paper,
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
                          <Paper view={pdfDisplay}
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
                          <View style={{ ...rail, flexWrap: "wrap", justifyContent: "center" }}>
                            <Tool icon="chevron-left" label="上一页" disabled={!page()?.index} onPress={() => navigate(-1)} />
                            <Text style={small()}>{(page()?.index ?? 0) + 1 + " / " + page()?.pages}</Text>
                            <Tool icon="chevron-right" label="下一页" disabled={(page()?.index ?? 0)+1 >= (page()?.pages ?? 1)} onPress={() => navigate(1)} />
                            <PdfMode view={pdfDisplay} compact={readerSpan() < 460} />
                            <Button primary icon="pencil-line" label="引用" action={showLinks} />
                          </View>
                        </If>
                        <View style={{ ...rail, flexWrap: "wrap" }}>
                          <Text style={{ ...small(), flex: 1, numberOfLines: 1 }}>
                            {(note()?.kind === "file" && formatOf(note()) ? formatOf(note())![1] + "   /   " : "") + "版本 " + note()?.rev}
                          </Text>
                          <If when={scope() === note()?.book && !activeGuide()}>
                            <If when={books().length > 1}>
                              <Tool icon="folder-open" label={readerSpan() > 480 ? "移动" : undefined} name="移动" onPress={() => form("移动到")} />
                            </If>
                            <Button
                              icon="archive"
                              label={readerSpan() > 480 ? "归档" : undefined} accessibleLabel="归档当前资料"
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
              <If when={canCompose() && !sideChat() && (!mode() || conversationMode())}>
                <Composer />
              </If>
            </View>
          </If>
        </ResizablePanel>
        <ResizablePanel visible={activeGuide()} size={guideSolo() ? undefined : guideWidth()}
          minSize={guideSolo() ? 0 : 360} maxSize={guideSolo() ? undefined : width()-402}
          onResize={({size}) => { if (!guideSolo()) companionWidth.set(Math.round(size)); }}>
          <If when={!!writing()}>
            <View style={ui.pane}>
              <ReadingNotes seed={writing()!} notes={docs()} busy={busy()} task={safe} refresh={refresh}
                close={() => writing.set(undefined)} open={openWrittenNote} />
            </View>
          </If>
          <Each of={agent() ? [agent()!] : []} key={(a) => a.key}>
            {(a) => (
              <View style={{ ...ui.pane, display: writing() || guidePaused() ? "none" : "flex",
                minWidth: 0 }}>
                <ReaderAgent seed={a()} docs={displayDocs()} model={config().model} close={closeGuide} refresh={refresh}
                  visible={!writing() && !guidePaused() && !palette() && !visualLab.expanded()}
                  returnToReader={guideSolo() && !paired() ? () => guidePaused.set(true) : undefined}
                  returnToNote={a().origin && (guideSolo() || a().doc.id !== a().origin!.note.id) ? returnToStudyNote : undefined}
                  detachNote={() => detachStudyNote(a().key)}
                  configure={config().ai_config ? configureModel : undefined} offline={() => beginGuide()}
                  capture={() => captureSource(a().doc)} publish={canReviewResearch()} onOpen={openAgentNote}
                  onLocate={locateAgentSource} write={writeFromAgent} drafts={drafts()} savePack={writePack} />
              </View>
            )}
          </Each>
          <Each of={guide() ? [guide()!] : []} key={(g) => g.key}>
            {(g) => (
              <View style={{
                ...ui.pane, display: writing() || guidePaused() ? "none" : "flex", minWidth: 0,
              }}>
                <GuidePanel seed={g()} model={config().model} busy={busy()} drafts={drafts()} task={safe}
                  refresh={refresh} close={closeGuide} onSource={locateGuide} write={writeFromGuide} />
              </View>
            )}
          </Each>
        </ResizablePanel>
        <ResizablePanel visible={rightOn()} size={solo() ? undefined : right()} minSize={solo() ? 0 : 278}
          maxSize={solo() ? undefined : 540} onResize={(e) => { if (!solo()) right.set(e.size); }}>
          <If when={rightOn()}>
            <View style={{ ...ui.sidebar, backgroundColor: tokens.inspector }}>
              <View style={ui.panelHeader}>
                <If
                  when={!practicing() && !studio()}
                  else={
                    <>
                      <Text style={{ ...title(), flex: 1 }}>
                        {practicing() ? "学习活动" : studio() || "Studio"}
                      </Text>
                      <Button
                        icon={studio() ? "x" : "panel-right"} accessibleLabel={studio() ? "返回 Studio" : "收起活动列表"}
                        action={() =>
                          practicing() ? hideActivities.set(true) : studio() ? studio.set("") : showR.set(false)
                        }
                      />
                    </>
                  }
                >
                  <StudioTabs current={rightTab()} set={(value) => rightTab.set(value)} pending={pendingActivities()} />
                  <Tool icon="panel-right" name="收起右栏" onPress={() => showR.set(false)} />
                </If>
              </View>
              <If when={sideChat() && (!!turns().length || !!preview() || !!pendingQuestion())}>
                <View style={{ ...rail, paddingHorizontal: 14, paddingTop: 6 }}>
                  <Text style={{ ...ui.section, flex: 1, numberOfLines: 1 }}>
                    {turns()[0]?.question || preview()?.question || pendingQuestion()}
                  </Text>
                  <If when={threads().length > 0}>
                    <Tool icon="clock" name="查看对话历史" onPress={() => form("对话历史")} />
                  </If>
                  <Tool icon="square-pen" name="开始新对话" disabled={busy()} onPress={newConversation} />
                </View>
              </If>
              <Scroll ref={sideScroll} style={{ flex: 1 }} testID="inspector-scroll">
                <View style={{ paddingHorizontal: 14, paddingTop: 12, gap: 9, paddingBottom: 14 }}>
                  <If when={studio() === "文档引用" && mode() === "阅读"}>
                    <If when={singlePage()}>
                      <Text style={small()}>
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
                          <Text style={{ fontSize: 14, lineHeight: 22, color: tokens.ink }}>{excerpt()}</Text>
                          <Button icon="sparkles" label="问 AI" action={askFromSelection} />
                        </View>
                      </If>
                      <If when={range().length > 0}>
                        <Text style={title()}>引用到笔记</Text>
                        <If when={!docs().some((d) => d.kind === "note" && d.book === note()?.book)}>
                          <Text style={small()}>请进入对应笔记本并创建笔记。</Text>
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
                      <Text style={title()}>并排写作</Text>
                      <Each
                        of={docs().filter((d) => d.kind === "note" && d.book === note()?.book)}
                        key={(d) => d.id}
                      >
                        {(d) => <Button icon="columns-2" label={d().title} action={() => pair(d())} />}
                      </Each>
                    </If>
                    <Text style={title()}>{singlePage() ? "引用此文的笔记" : "原文定位"}</Text>
                    <If when={note()?.kind === "note" && dirty()}>
                      <Text style={small()}>保存笔记后更新引用。</Text>
                    </If>
                    <If when={note()?.kind === "note" && !dirty()}>
                      <NoteSources index={noteLinks} docs={docs()} open={(request) => followLink("#gewu-reading-" + request)} />
                    </If>
                    <If when={!links().length && !dirty() && noteLinks.status() === "ready" && !noteLinks.rows().length}>
                      <Text style={small()}>暂无引用</Text>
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
                            backgroundColor: tokens.glassStrong,
                            borderWidth: 1,
                            borderColor: tokens.mistBlueBorder,
                          }}
                          hoverStyle={{ backgroundColor: tokens.paper }}
                        >
                          <View style={citePillStyle()}>
                            <Icon name="corner-up-left" size={12} color={tokens.mistBlueText} />
                            <Text style={{ fontSize: 11.5, fontWeight: 600, color: tokens.mistBlueText, ...tabularNums }}>
                              {(singlePage() ? c().noteTitle : c().sourceTitle) +
                                " · 第 " +
                                (c().page + 1) +
                                " 页"}
                            </Text>
                          </View>
                          <Text style={{ fontSize: 13.5, color: tokens.ink, lineHeight: 20 }}>
                            {c().active ? c().quote : "来源已失效"}
                          </Text>
                        </View>
                      )}
                    </Each>
                  </If>
                  <If when={studio() === "待审核练习"}>
                    <Each of={drafts()} key={(d) => d.draft}>
                      {(d) => <DraftReview draft={d()} busy={busy()} review={(yes, text) => review(d(), yes, text)} />}
                    </Each>
                  </If>
                  <If when={practicing()}>{activityList(activities)}</If>
                  <If when={sideChat()}>
                    <Transcript side />
                  </If>
                  <If when={archived() && !studio() && rightTab() === "chat"}>
                    <Text style={ui.caption}>恢复资料后即可继续对话。</Text>
                  </If>
                  <If when={!practicing() && !studio() && rightTab() === "studio"}>
                    <View style={{ ...row, paddingVertical: 2 }}>
                      <Text role="header" style={{ ...ui.section, flex: 1 }}>交互式学习 Studio</Text>
                    </View>
                    <If when={!!scope() && !archived() && (studioFilter()==="all" || studioFilter()==="visual")}>
                      <StudyShelf items={packs()} count={selected().length} busy={busy()} available={!!docs().length}
                        all={studioFilter()==="visual"} open={openThread} start={() => beginAgent(true,false,true)} upload={createSource}/>
                    </If>
                    <If when={studioFilter() !== "visual"}>
                      <View style={{ gap: 7 }}>
                        {[0, 2, 4].map((n) => (
                          <View style={row}>
                            {[n, n + 1].map((i) => (
                              <StudioTool index={i} name={tools[i]} icon={glyphs[i]} action={() => tool(i)} />
                            ))}
                          </View>
                        ))}
                      </View>
                    </If>
                    <If when={drafts().length > 0}>
                      <Button
                        icon="list-checks"
                        label={"待审核练习 · " + drafts().length}
                        action={() => studio.set("待审核练习")}
                      />
                    </If>
                    <If when={cloud() && !archived() && selected().some((d) => d.kind === "note")}>
                      <View style={{ gap: 4 }}>
                        <Tool kind="subtle" icon="sparkles" label="基于首篇已选笔记出题" onPress={practice} />
                        <Text style={{ ...ui.caption, numberOfLines: 1, textAlign: "center" }}>
                          {"出题来源 · " + selected().find((d) => d.kind === "note")?.title}
                        </Text>
                      </View>
                    </If>
                    <View style={{ ...row, marginTop: 8, borderTopWidth: 1, borderColor: tokens.hairline, paddingTop: 14 }}>
                      <Text role="header" style={{ ...ui.section, flex: 1 }}>{studioFilter() === "visual" ? "内置图解示例" : "学习活动"}</Text>
                      <Text style={{ ...ui.caption, ...tabularNums }}>
                        {(studioFilter() === "visual" ? defaultVisualExperiments.length : studioFilteredActivities().length) + " 项"}
                      </Text>
                    </View>
                    <ToggleGroup accessibilityLabel="筛选学习活动" style={{ ...rail, flexWrap: "wrap", gap: 1 }}>
                      {([["all","全部"],["visual","交互图解"],["flashcard","卡片"],["choice","选项"],["input","输入"]] as const).map(([id,label]) => (
                        <Toggle pressed={studioFilter() === id} onChange={() => studioFilter.set(id)}
                          style={{ paddingHorizontal: 6, paddingVertical: 6, borderRadius: 6, minHeight: 30, justifyContent: "center" }}
                          pressedStyle={{ backgroundColor: tokens.selected }} focusVisibleStyle={toolFocus()}
                          activeStyle={{ opacity: 0.7 }} hoverStyle={{ backgroundColor: tokens.hover }}>
                          <Text style={{ fontSize: 12.5, fontWeight: studioFilter()===id ? 650 : 500,
                            color: studioFilter() === id ? tokens.selectionText : tokens.secondary }}>{label}</Text>
                        </Toggle>
                      ))}
                    </ToggleGroup>
                    <If when={studioFilter() === "visual"}>
                      <Text style={ui.caption}>以下示例用于体验交互，不会读取你的资料。生成的学习包保存在上方。</Text>
                      <StudioVisualLab lab={visualLab}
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
                          borderColor: token("danger-border"),
                          borderRadius: 12,
                          padding: 11,
                        }}
                      >
                        <Text style={title()}>{"核对资料 · " + needsMaterial().length + " 题"}</Text>
                        <Text style={small()}>成绩已同步。请先核对来源，必要时从可信备份合入题目和原作答。</Text>
                        <Button icon="rotate-ccw" label="重新核对" action={() => checkHandoff()} />
                      </View>
                    </If>
                    <If when={!!shownHandoff()?.after}>
                      <Button icon="chevron-down" label="更多同步错题" action={() => checkHandoff(true)} />
                    </If>
                  </If>
                  <If when={studio() !== "学习计划" && tools.slice(0, 4).includes(studio())}>{activityList(filtered)}</If>
                  <If when={studio() === "制作卡片"}>
                    <Text style={small()}>
                      {"来源  ·  " + (selected().find((d) => d.kind === "note")?.title || "请先选择笔记")}
                    </Text>
                    <Input
                      style={{
                        height: 54,
                        backgroundColor: tokens.glassStrong,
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
                        backgroundColor: tokens.glassStrong,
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
              <If when={sideChat() && canCompose()}>
                <Composer side />
              </If>
              <If when={!studio() && (practicing() || rightTab() === "studio")}>
                <View style={{ paddingHorizontal: 18, paddingVertical: 13, gap: 8, borderTopWidth: 1, borderColor: tokens.hairline }}>
                  <View style={rail}>
                    <Text style={{ ...ui.text, flex: 1, fontWeight: 600 }}>{scope() ? "学习进度" : "全局进度"}</Text>
                    <Text style={{ ...ui.caption, fontWeight: 650, color: tokens.mistBlueText, ...tabularNums }}>
                      {doneActivities() + " / " + activities().length}
                    </Text>
                  </View>
                  <Meter label={scope() ? "本笔记本进度" : "全局练习进度"} value={completionPct()} />
                  <Text style={{ ...ui.caption, ...tabularNums }}>
                    {"累计练习 " + progress().attempts + " 次" + (progress().possible ?
                      "    ·    得分 " + progress().earned + " / " + progress().possible : "")}
                  </Text>
                </View>
              </If>
            </View>
          </If>
        </ResizablePanel>
      </ResizablePanelGroup>
      <VisualDialog lab={visualLab} height={height()} />
    </View>
  );
}

mount(App);
