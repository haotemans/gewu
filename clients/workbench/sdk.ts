import type { OfficeView, OfficeTab } from "./office";
export type Doc = { study_pack?: boolean; id: string; book: string; rev: number; title: string; kind: string };
export type RecordDoc = Doc & {
  archived?: boolean;
  reading_guide?: boolean;
  content: { kind: string; text: string; prompt: string; response: string };
};
export type NoteVersion = { rev: number; created: number | null };
export type Activity = {
  id: string;
  topic: string;
  kind: string;
  step: string;
  book: string;
  streak: number;
  attempts: number;
};
export type LearningGoal = { book: string; goal: string | null; revision: string | null };
export type CoursePlanVersion = { revision: string; goal: string | null; reason: "set" | "clear" | "restore" | "adjustment" };
export type CoursePlanHistory = { book: string; items: CoursePlanVersion[]; before: number | null };
export type LearningNext = { topic: string; activity: string; reason: string };
export type LearningPath = {
  book: string; goal: string; ready: boolean; next: LearningNext | null;
  steps: { topic: string; blocked_by: string[]; reason: string; attempts: number }[];
};
export type LearningAdjustmentPreview = LearningGoal & {
  status: "available" | "already_applied" | "unavailable";
  adjustment: {
    digest: string;
    change: { before: LearningNext; after: LearningNext; reason: "repair_before_diagnose" };
  } | null;
};
export type Progress = { attempts: number; earned: number; possible: number };
export type ReviewContinuation = {
  book: string;
  after: string | null;
  items: { question: string; failed_tips: number; step: string }[];
};
export type OutboundPreview = {
  request: string;
  provider: string;
  model: string;
  endpoint: string;
  expires: number;
  payload: {
    instruction: string;
    note?: string;
    topic?: string;
    progress?: { attempts: number; earned: number; streak: number; due: number; book: string } | null;
    evidence?: {
      turns: { user: string; assistant: string }[];
      sources: { title: string; text: string; rev: number; part: number }[];
      memory: { name: string; body: string }[];
      truncated: boolean;
    };
  };
};
export type Config = {
  model: string | null; model_in_menu?: boolean; demo: boolean; session: string;
  research_publication?: boolean; learning_adjustment?: boolean; ai_config?: boolean;
};
export type Provider = "openai" | "claude" | "gemini" | "grok" | "deepseek" | "qwen" | "kimi" | "glm" | "sensenova" | "images";
export type Protocol = "chat" | "responses" | "anthropic" | "gemini" | "images";
export type ModelSelection = { provider: Provider; protocol?: Protocol; model: string; base_url?: string };
export type ModelProfile = ModelSelection & { catalog?: ModelCatalog; checked_models?: string[] };
export type ModelChoices = Pick<AiConfig, "provider" | "model" | "profiles">;
type ModelDraft = ModelSelection & { base_url: string; api_key?: string };
type ModelProbeFailure = { error: string };
type ModelTest = { ok: true; elapsed_ms: number } | ModelProbeFailure;
export type ModelCatalog = { models: string[]; truncated: boolean; catalog_id?: string };
export type DiagramReview = { request: string; endpoint: string; request_bytes: number;
  payload: { model: string; prompt: string; n: number; size: string } };
export type AiConfig = {
  provider: Provider;
  protocol?: Protocol;
  profiles?: ModelProfile[];
  model: string;
  base_url: string;
  endpoint: string;
  has_key: boolean;
  key_source: "credential" | "env" | "none";
};
export type ReviewedChat = { chat: string; prompt: string };
export type ResearchCursor = { book: string; created: number; chat: string };
export type ReviewedChatPage = { items: ReviewedChat[]; next: ResearchCursor | null };
export type ResearchPreview = {
  token: string;
  note: {
    id: string; title: string; markdown: string;
    sources: { id: string; rev: number; part: number; title: string; text: string }[];
  };
};
export type ResearchReceipt = { id: string; book: string; rev: number };
export type ResearchSourcePin = { id: string; rev: number };
export type PublishedResearchSources = {
  published: boolean;
  pins?: ResearchSourcePin[];
  sources: { title: string; text: string; rev: number; part: number; truncated: boolean }[] | null;
};
export const researchPublication = {
  list: (book: string, after?: ResearchCursor) =>
    post<ReviewedChatPage>("research-publication", { op: "list", book, after }),
  preview: (book: string, chat: string, title: string) =>
    post<ResearchPreview>("research-publication", { op: "preview", book, chat, title }),
  confirm: (token: string) => post<ResearchReceipt>("research-publication", { op: "confirm", token, approve: true }),
  discard: (token: string) => post("research-publication", { op: "discard", token }),
  sources: (book: string, note: string, rev: number, reveal: boolean) =>
    post<PublishedResearchSources>("research-publication", { op: "sources", book, note, rev, reveal }),
};
export type Recovery = {
  slot: string;
  generation: number;
  doc: string;
  rev: number;
  book: string;
  title: string;
  updated: number;
};
export type Snapshot = {
  autosaveMs: number;
  links?: Citation[] | null;
  cursor: string;
  books: Doc[];
  items: Doc[] | null;
  drafts: Draft[];
  plan: Activity[];
  progress: Progress;
  document: (RecordDoc & { archived: boolean }) | null;
};
export type PdfScrollPosition = { x_ppm: number; y_ppm: number };
export type ReadingLayout = {
  note: string | null;
  tabs?: string[];
  pdf: {
    id: string; rev: number; page: number; whole_page: boolean; zoom_percent?: number;
    scroll_position?: PdfScrollPosition;
  } | null;
  split: number;
};
export type ReadingLayoutState = {
  book: string | null;
  generation: number;
  layout: ReadingLayout | null;
};
export class SessionChanged extends Error {}
export class ReadingLayoutConflict extends Error {}
export class DraftPublishRejected extends Error {}
export class LearningAdjustmentRejected extends Error {}
export class PdfToolsUnavailable extends Error {}
let session = "";
export type Source = { id: string; rev: number; part: number };
export type Exercise = { prompt: string; single_choice?: boolean; exercise: { kind: string; choices?: string[] }; back?: string };
export type Part = {
  part: number; label: string; text: string;
  metadata?: {
    layout?: string; align?: "left" | "center" | "right" | "justify"; hidden?: boolean;
    flat_math?: boolean; runs?: { start: number; end: number; bold: boolean; italic: boolean; math?: boolean }[];
    cell?: { table: number; row: number; column: number; span: number } | null;
  } | null;
};
export type ReadingSource = Source & { quote: string };
export type ReadingLink = Source & { request: string; pack?: string };
export type StudyCoverage = { id: string; parts: number; included: number; chars: number; used: number };
export type StudySelection = { sources: ReadingSource[]; coverage: StudyCoverage[]; budget: number };
export type StudyItem = { source: number; label: string; quote: string };
export type StudyChart = {
  title: string; unit: string; items: (StudyItem & { number: string })[];
  bounds?: { minimum: number[]; maximum: number[] };
};
export type StudyMetric = { column: string; primary: boolean; chart: StudyChart };
export type StudyQuestion = {
  id: string; point: number; prompt: string; choices: string[];
  state: "pending" | "ready" | "rejected"; last?: Answer & { picked: number[] };
};
export type StudyPack = {
  id: string; book: string; title: string; local: boolean; summary: string; revision: number;
  prompt?: string; model?: string; elapsed_seconds?: number; structured?: boolean;
  /** Returned only when the model ignored an explicit task count. */
  requested_tasks?: number;
  sources: (ReadingSource & { title: string })[];
  layout: "map" | "steps"; points: (StudyItem & { detail: string; parent: number })[];
  chart?: StudyChart | null; chart_omitted: boolean; metrics?: StudyMetric[];
  checklist: { task: string; point: number }[]; checked: number[]; questions: StudyQuestion[];
};
export type GuidePoint = { label: string; detail: string; quote: string };
export type ReadingGuide = {
  id: string;
  book: string;
  local: boolean;
  layout?: "map" | "steps" | "checklist";
  initial_checks?: number[];
  prompt: string;
  title: string;
  summary: string;
  source: ReadingSource & { title: string };
  points: GuidePoint[];
  state: "pending" | "ready" | "rejected";
  quiz?: Exercise;
};
export type AgentPreview = Omit<OutboundPreview, "payload"> & {
  ready?: boolean;
  study_roles?: string[];
  requested_choices?: number;
  requested_tasks?: number;
  response_format?: { type: "json_schema"; json_schema: { name: string; strict: true; schema: unknown } };
  local_study_minutes?: 5 | 15;
  max_calls: number; max_tools: number; request_bytes: number;
  payload: { instruction: string; evidence: {
    sources: ((Source | { n: number }) & { title: string; text: string })[];
    columns?: { source: number; column: string; title: string; count: number; comparison?: string }[];
  } };
};
export type AgentStep = { step: "planner" | "researcher" | "tutor" | "reviewer";
  state: "running" | "done" | "interrupted" | "uncertain"; started: number; ended?: number };
export type AgentSummary = { study_pack?: boolean; id: string; prompt: string; created: number;
  state: "queued" | "running" | "done" | "cancelled" | "failed" };
export type AgentStatus = AgentSummary & { structured?: boolean; steps: AgentStep[]; expires?: number | null };
export type GuidePreview = Omit<OutboundPreview, "payload"> & {
  payload: { instruction: string; source: Source & { title: string; text: string } };
};
export type PointRevision =
  | { kind: "personal"; point: number; label: string; detail: string; source?: number }
  | { kind: "metric"; point: number; column: string };
export type TaskRevision = { item: number; task: string; points: number[] };
export type ReadingNotePlan = {
  pack?: { id: string; revision: number; answers: boolean; metric?: string; supplement?: number[];
    revisions?: PointRevision[]; task_revisions?: TaskRevision[] };
  book: string; title: string; memo: string; include_quote: boolean; points: number[]; tasks: boolean;
  target?: { id: string; rev: number }; source?: ReadingSource; guide?: string; checked?: number[];
};
export type ReadingNotePreview = { title: string; markdown: string; approval_digest: string };
export type Answer = { correct: boolean; answer: unknown; explanation: string; explanation_edited?: boolean };
export const endpoint = "http://127.0.0.1:8792/ui/";
async function post<T>(op: string, body: unknown, file?: File, signal?: AbortSignal): Promise<T> {
  const res = await fetch(endpoint + op, {
    method: "POST",
    signal,
    headers: {
      ...(session ? { "x-gewu-session": session } : {}),
      "x-gewu-client": "workbench",
      "content-type": file ? "application/octet-stream" : "application/json",
    },
    body: file ? await file.arrayBuffer() : JSON.stringify(body),
  });
  if (res.status === 412) throw new SessionChanged("服务已重启，请先保留编辑内容，再重新打开工作台");
  if (op === "ai-config" && res.status === 429) throw new Error("正在检查其他模型，请稍后重试。");
  if (op === "ai-config" && res.status === 413) throw new Error("配置内容过长，请核对接口地址和 API Key。");
  if (res.status === 429)
    throw Error(op === "illustration" ? "已有讲解图正在生成，请稍后重试。" : op === "agent-start" ? "已有两个 Agent 任务正在运行。请稍后重新预览，或从任务记录停止其中一个。" :
      "正在载入其他页面，请稍后重试。");
  if (op === "office-print" && res.status === 424)
    throw new Error("打印预览需要本机的 LibreOffice 和 Poppler。可返回内置阅读器继续阅读。");
  if (op === "office-print" && res.status === 409)
    throw new Error("未生成预览。请核对原件版本、文件内容或转换工具。仍可返回内置阅读。");
  if ((op === "page" || op === "cite") && res.status === 424)
    throw new PdfToolsUnavailable("PDF 组件不可用。请安装可运行的 Poppler 命令工具，再重启格物。");
  if (op === "layout" && res.status === 409)
    throw new ReadingLayoutConflict("阅读位置已在另一窗口改变。重新打开笔记本后可继续记录。");
  if (op === "checkpoint" && res.status === 409 && (body as { op?: string }).op === "publish")
    throw new DraftPublishRejected("草稿未发布，请检查版本或重试。");
  if (op === "run" && res.status === 409 &&
      (body as { command?: { op?: string } }).command?.op === "apply_learning_adjustment")
    throw new LearningAdjustmentRejected("调整未保存，请重新查看建议。");
  if (res.status === 409) {
    const input = body as { op?: string; guide?: boolean; command?: { op?: string } };
    const action = op === "run" ? input.command?.op : op === "query" ? input.op : undefined;
    if (op === "agent-preview")
      throw new Error("无法预览任务。请核对资料版本，缩短选文或检查模型与上下文限制。");
    if (op === "agent-start")
      throw new Error("确认已过期或资料已更新，请重新预览。也可在任务记录中核对是否已启动。");
    if (op.startsWith("agent-"))
      throw new Error("无法更新任务，请刷新记录。已完成的回答保存在对话历史中。");
    if (op === "office")
      throw new Error("此版式暂无法解析，已保留原文阅读。");
    if (op === "preview" && input.guide)
      throw new Error("无法预览伴读请求，请核对资料版本、选文长度和模型设置。");
    if (action === "study_sources")
      throw new Error("无法读取所选资料，请核对资料版本和笔记本。");
    if (action === "study_pack" || action === "reading_note_pack")
      throw new Error("学习包或引用的资料已变化，请核对原文后重新生成。已存的笔记仍可阅读。");
    if (action === "create_study_pack")
      throw new Error("无法生成摘录，请检查资料版本，保留可读的连续原文并缩短选段。");
    if (action === "set_study_checks")
      throw new Error("清单未保存。请刷新学习包，核对其他窗口的修改。");
    if (action === "reading_note_source")
      throw new Error("无法核对笔记来源。请检查原文版本、索引和笔记本位置。");
    if (action === "reading_note_preview" || action === "save_reading_note")
      throw new Error("笔记未写入，请核对标题、来源和保存位置后重新预览。输入仍在当前窗口。");
    if (action === "reading_guide" || action === "create_guide")
      throw new Error("无法核对伴读来源，请重新打开本册资料并选择原文。");
  }
  if (op === "illustration") {
    if (res.status === 409) throw new Error("请检查图片模型配置，重新预览后再确认。");
    if (res.status === 502) throw new Error("未收到有效的 PNG 图片，请核对模型、密钥和接口权限。");
  }
  if (op === "ai-config" && res.status === 409 && (body as { op?: string }).op === "switch")
    throw new Error("切换失败，请重新打开列表，或在模型设置中检查密钥和模型。");
  if (op === "ai-config" && res.status === 409 && (body as { catalog_id?: string }).catalog_id)
    throw new Error("保存失败，请核对地址、模型和密钥，再重新获取模型。");
  if (op === "ai-config" && res.status === 409)
    throw new Error("保存失败。请检查模型 ID、接口类型和 HTTPS 地址。本机可用 HTTP，切换地址需重新填写或清除密钥。");
  if (!res.ok)
    throw new Error(
      res.status === 409 ? "操作未完成，请检查资料版本和输入内容" : "本地服务拒绝访问 " + res.status,
    );
  return (await res.json()) as T;
}
export function query<T>(op: string, args: object = {}): Promise<T> {
  return post<T>("query", { op, ...args });
}
export function run<T>(command: object, request: string = crypto.randomUUID()): Promise<T> {
  return post<T>("run", { request, command });
}
// Book omission asks for the most recently saved reader, not the last UI route.
async function layoutRequest(window: string, body: object): Promise<ReadingLayoutState> {
  const cancel = new AbortController();
  const timeout = setTimeout(() => cancel.abort(), 2500);
  try {
    return await post<ReadingLayoutState>("layout", { window, ...body }, undefined, cancel.signal);
  } finally {
    clearTimeout(timeout);
  }
}
export const api = {
  reviewActivity: (draft: string, approve: boolean, explanation?: string) => run(
    approve && explanation !== undefined ? { op: "approve_revised_activity", draft, explanation } : { op: "review_activity", draft, approve },
  ),
  reviewContinuation: (book: string, after?: string) =>
    query<ReviewContinuation>("review_continuation", { book, after }),
  learningGoal: (book: string) => query<LearningGoal>("learning_goal", { book }),
  changeGoal: ({ book, revision: expected }: LearningGoal, goal: string | null) =>
    run<{ book: string; revision: string }>(goal === null
      ? { op: "clear_learning_goal", book, expected }
      : { op: "set_learning_goal", book, goal, expected }),
  courseHistory: (book: string, before?: number) =>
    query<CoursePlanHistory>("learning_plan_history", { book, before }),
  restoreCourse: (book: string, expected: string, revision: string) =>
    run<{ book: string; revision: string }>({ op: "restore_learning_plan", book, expected, revision }),
  learningPath: (book: string, goal: string) => query<LearningPath>("learning_path", { book, goal }),
  learningAdjustment: (book: string) => query<LearningAdjustmentPreview>("learning_adjustment_preview", { book }),
  applyLearningAdjustment: (book: string, expected: string, digest: string) =>
    run<{ book: string; revision: string }>({ op: "apply_learning_adjustment", book, expected, digest }),
  readingLayout: (book?: string, window = "main") => layoutRequest(window, { op: "get", book }),
  saveReadingLayout: (book: string, expected: number, layout: ReadingLayout | null, window = "main") =>
    layoutRequest(window, { op: "save", book, expected, layout }),
  async status() {
    const status = await post<Config>("status", {});
    session = status.session;
    return status;
  },
  checkpoints: () => post<Recovery[]>("checkpoint", { op: "list" }),
  put: (slot: string, d: Doc, generation: number, text: string) =>
    post<{ generation: number }>("checkpoint", { op: "put", slot, doc: d.id, rev: d.rev, generation, text }),
  discard: (slot: string, generation: number) => post("checkpoint", { op: "discard", slot, generation }),
  publish: (slot: string, generation: number, copy: boolean, book?: string) =>
    post<{ id: string; rev: number; book: string }>("checkpoint", {
      op: "publish",
      slot,
      generation,
      copy,
      book,
    }),
  check: () => post<{ ok: boolean }>("check", {}),
  snapshot: (book?: string, archived = false, opened?: string) =>
    post<Snapshot>("snapshot", { book, archived, opened }),
  changes: (after: string, signal: AbortSignal) =>
    post<{ cursor: string }>("changes", { after }, undefined, signal),
  list: (book?: string, text = "", archived = false) => post<Doc[]>("list", { book, text, archived }),
  get: (id: string, version?: number) => query<RecordDoc>("get", { id, version }),
  history: (id: string, before?: number) => query<NoteVersion[]>("history", { id, before }),
  restoreNote: (id: string, rev: number, version: number) =>
    run<{ id: string; rev: number }>({ op: "apply", change: { op: "restore_note", id, rev, version } }),
  apply: (change: object) => run<{ id: string; rev: number }>({ op: "apply", change }),
  async create(title: string, book?: string, text = "") {
    const id = crypto.randomUUID();
    return api.apply({
      op: "create",
      id,
      title,
      book: book || id,
      content: book ? { kind: "note", text } : { kind: "book" },
    });
  },
  import: (book: string, file: File) =>
    post<{ indexed: boolean }>("import/" + book + "/" + encodeURIComponent(file.name), {}, file),
  print: (doc: Doc, index: number) =>
    post<Omit<Page, "token">>("office-print", { book: doc.book, id: doc.id, rev: doc.rev, index, local_print: true }),
  officeOrder: (doc: Doc) =>
    post<OfficeTab[]>("office-order", { book: doc.book, id: doc.id, rev: doc.rev }),
  office: (doc: Doc, part: number, count: number) =>
    post<OfficeView>("office", { book: doc.book, id: doc.id, rev: doc.rev, part, count }),
  preview: (book: string, context: object, prompt: string, topic?: string) =>
    post<OutboundPreview>("preview", { book, context, prompt, topic }),
  previewReadingNote: (request: string, plan: ReadingNotePlan) =>
    query<ReadingNotePreview>("reading_note_preview", { request, plan }),
  saveReadingNote: (request: string, plan: ReadingNotePlan, approval_digest: string) =>
    run<{ id: string; book: string; rev: number }>({ op: "save_reading_note", plan, approval_digest }, request),
  readingNoteSource: (book: string, note: string, token: string) => {
    const ref = /^([a-f0-9-]{36})-([1-9][0-9]?)$/i.exec(token);
    return query<ReadingSource>("reading_note_source", { book, note, request: ref?.[1] ?? token, index: ref ? Number(ref[2]) : undefined });
  },
  readingNotePack: (book: string, note: string, request: string) =>
    query<{ id: string }>("reading_note_pack", { book, note, request }),
  readingNoteLinks: ({ book, id, rev }: Doc) =>
    query<ReadingLink[]>("reading_note_links", { book, note: id, rev }),
  readingGuide: (book: string, id: string) => query<ReadingGuide>("reading_guide", { book, id }),
  study: {
    select: (book: string, docs: Doc[], focus: string, limit = 64) =>
      query<StudySelection>("study_sources", { book, documents: docs.map(({id, rev}) => ({id, rev})), focus, limit }),
    get: (book: string, id: string) => query<StudyPack>("study_pack", { book, id }),
    local: (book: string, sources: ReadingSource[]) =>
      run<{ id: string }>({ op: "create_study_pack", book, sources }),
    check: (pack: StudyPack, checked: number[]) =>
      run<{ revision: number; checked: number[] }>({
        op: "set_study_checks", id: pack.id, book: pack.book, revision: pack.revision, checked,
      }),
  },
  agent: {
    preview: (book: string, sources: ReadingSource[], prompt: string, study = false, slowLocal = false, structured = false) =>
      post<AgentPreview>("agent-preview", {
        book, prompt, context: { sources, global: false },
        study_pack: study || undefined, slow_local: slowLocal || undefined, structured: structured || undefined,
      }),
    start: (request: string) => post<{ id: string; state: "queued" }>("agent-start", { request, allow_cloud: true }),
    status: (book: string, request: string) => post<AgentStatus>("agent-status", { book, request }),
    list: (book: string) => post<AgentSummary[]>("agent-list", { book }),
    cancel: (book: string, request: string) => post<AgentStatus>("agent-cancel", { book, request }),
  },
  previewGuide: (book: string, source: ReadingSource, prompt: string) =>
    post<GuidePreview>("preview", { book, guide: true, context: { sources: [source], global: false }, prompt }),
  ask: (request: string) =>
    post<{ id: string; draft?: string }>("ask", { allow_cloud: true, request }),
  illustration: {
    preview: (prompt: string) => post<DiagramReview>("illustration", { op: "preview", prompt }),
    generate: (request: string) => post<{ image: string }>("illustration", { op: "generate", request, allow_cloud: true }),
  },
  aiConfig: {
    get: () => post<AiConfig>("ai-config", { op: "get" }),
    choices: () => post<ModelChoices>("ai-config", { op: "choices" }),
    image: () => post<AiConfig>("ai-config", { op: "image-get" }),
    models: (draft: ModelDraft, signal: AbortSignal) =>
      post<ModelCatalog | ModelProbeFailure>("ai-config", { op: "models", ...draft }, undefined, signal),
    test: (draft: ModelDraft, signal: AbortSignal) =>
      post<ModelTest>("ai-config", { op: "test", ...draft }, undefined, signal),
    testImage: (draft: ModelDraft, signal: AbortSignal) =>
      post<ModelTest>("ai-config", { op: "test-image", ...draft, allow_cloud: true }, undefined, signal),
    save: (update: ModelDraft & { clear_key?: boolean; catalog_id?: string; checked_models?: string[] }) =>
      post<AiConfig>("ai-config", { op: "save", ...update }),
    switchModel: ({ provider, model, protocol, base_url }: ModelSelection) =>
      post<AiConfig>("ai-config", { op: "switch", provider, model, protocol, base_url }),
  },
};

export type Draft = {
  draft: string;
  unlisted_choices?: string[];
  requested_choices?: number;
  activity: { topic: string; prompt: string; exercise: unknown; explanation: string };
};

export type Box = { left: number; right: number; top: number; bottom: number };
export type Word = Box & { line: number; text: string };
export type Page = {
  src: string;
  font_warning?: boolean;
  index: number;
  pages: number;
  width: number;
  height: number;
  x: number;
  y: number;
  rotation: number;
  words: Word[];
  token: string;
};
export type Citation = {
  link: string;
  note: string;
  source: string;
  noteTitle: string;
  sourceTitle: string;
  active: boolean;
  page: number;
  quote: string;
};
export type Location = { page_index: number; quote: string; rects: Box[] };
export const reader = {
  page: (id: string, index: number) => post<Page>("page", { id, index }),
  resumePage: ({ id, book, rev }: Doc, index: number) =>
    post<Page>("page", { id, index, restore: { book, rev } }),
  links: (id: string) => query<Citation[]>("links", { id }),
  resolve: (link: string) => query<Location>("resolve", { link }),
  cite: (source: string, page: Page, first: number, last: number, note: Doc, request: string) =>
    post<{ rev: number }>("cite", {
      source,
      index: page.index,
      token: page.token,
      first,
      last,
      note: note.id,
      rev: note.rev,
      request,
    }),
};
