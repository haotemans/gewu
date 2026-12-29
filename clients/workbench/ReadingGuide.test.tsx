import { expect, open, test } from "nsh/test";
import { endpoint, type Doc, type Part, type ReadingGuide, type ReadingSource } from "./sdk";

const book = { id: "b", book: "b", title: "学习资料", kind: "book", rev: 1 };
const note = { id: "n", book: "b", title: "位变量", kind: "note", rev: 1 };
const file = (ext: string) => ({ id: ext, book: "b", title: "参考." + ext, kind: "file", rev: 3 });
const excerpt = "bit 保存状态。sbit 绑定位地址。";
const goal = "比较相同点和不同点。";
const scores = ["一模：68分", "二模：72分", "三模：81分"];
const answer = { prompt: "如何声明普通的 flag？", exercise: { kind: "multiple", choices: ["bit", "sbit", "void"] } };
const draft = { draft: "output", activity: { ...answer,
  exercise: { ...answer.exercise, answers: [0] }, explanation: "这是普通状态。", topic: "变量选择" } };
const longPdfText = "这是第二页的重点".repeat(25);

const receipt = "12345678-1234-1234-1234-123456789abc";
const sourceLink = "[返回原文](#gewu-reading-" + receipt + ")";

async function launch(options: { model?: boolean; docs?: Doc[]; text?: string; missingPage?: boolean;
  layout?: ReadingGuide["layout"]; link?: ReadingSource; unavailable?: boolean; pdfCitation?: boolean; windows?: boolean } = {}) {
  const docs = options.docs ?? [note];
  const parts: Record<string, Part[]> = {
    pptx: [{ part: 0, label: "Slide 1", text: "第一页引言" }, { part: 1, label: "Slide 3", text: "第二部分" }],
    docx: [{ part: 0, label: "Paragraph 1", text: "标题" }, { part: 1, label: "Paragraph 2", text: excerpt }],
    xlsx: [{ part: 0, label: "Sheet 3", text: "A1=季度\tB1=次数\t\nA2=春季\tB2=9\t\nA3=秋季\tB3=18\t\n" }],
    pdf: [{ part: 0, label: "Page 1", text: "第一页不会发送" },
      { part: 1, label: "Page 2", text: "前文 " + longPdfText + "\n    小结 后文" }],
  };
  let saved: ReadingGuide | undefined, active: ReadingSource;
  const shown: string[] = [], sent: string[] = [], writes: string[] = [], previews: string[] = [];
  const pages: unknown[] = [], lookups: string[] = [];
  const chat = { id: "output", book: "b", rev: 1, title: "伴读 · 变量选择", kind: "chat" };
  const generate = (source: ReadingSource, local: boolean): ReadingGuide => ({
    book: "b", id: chat.id, title: "变量选择", local, layout: options.layout, prompt: goal, summary: "学习要点",
    initial_checks: local && options.layout === "checklist" ? [0] : undefined,
    source: { ...source, title: docs.find((d) => d.id === source.id)!.title },
    points: (source.quote.includes("一模") ? scores : ["bit 保存状态。", "sbit 绑定位地址。"])
      .map((quote, i) => ({ quote, label: "概念" + (i + 1), detail: "要点解释" + (i + 1) })),
    state: local ? "ready" : "pending", quiz: local ? answer : undefined,
  });
  const app = await open("./App.tsx", {
    width: 1440, height: 960, clock: {}, platform: options.windows ? "windows" : undefined,
    network: {
      ["POST " + endpoint + "status"]: { body: { session: "guide", demo: true, model: options.model ? "fixture" : null } },
      ["POST " + endpoint + "changes"]: { open: true },
      ["POST " + endpoint + "list"]: { body: [book] },
      ["POST " + endpoint + "checkpoint"]: { body: [] },
      ["POST " + endpoint + "layout"]: { body: { book: null, generation: 0, layout: null } },
      ["POST " + endpoint + "snapshot"]: () => ({ body: {
        cursor: "0", books: [book], items: saved ? [...docs, chat] : docs,
        drafts: saved?.state === "pending" ? [draft] : [], plan: [],
        progress: { attempts: 0, earned: 0, possible: 0 },
      } }),
      ["POST " + endpoint + "query"]: ({ body }) => {
        const req = JSON.parse(body!);
        if (req.op === "parts") return { body: options.missingPage ? [] :
          parts[req.id].filter((a) => a.part >= req.offset) };
        if (req.op === "links") return { body: options.pdfCitation && req.id === note.id
          ? [{ note: note.id, source: "pdf", link: "paper", active: true, page: 0, sourceTitle: "参考.pdf", quote: "原页摘录" }] : [] };
        if (req.op === "reading_note_links") {
          if (options.unavailable) return { status: 409 };
          const { id, rev, part } = options.link ?? { id:"pdf", rev:3, part:1 };
          return { body: req.note === note.id && req.book === note.book && req.rev === note.rev ? [
            { request:receipt, id, rev, part },
          ] : [] };
        }
        if (req.op === "reading_note_source") {
          lookups.push(req.request);
          return { body: options.link ?? { id: "pdf", rev: 3, part: 1, quote: longPdfText } };
        }
        if (req.op === "reading_guide") return { body: saved };
        if (req.op === "reading_note_preview") {
          previews.push(body!);
          return { body: { title: "笔记", markdown: "本地保存预览", approval_digest: "approved" } };
        }
        if (req.id === chat.id) return { body: { ...chat, reading_guide: true,
          content: { kind: "chat", prompt: "问答", response: "never render the JSON" } } };
        const d = docs.find((item) => item.id === req.id)!;
        return { body: { ...d, content: { kind: d.kind, text: options.text ?? excerpt } } };
      },
      ["POST " + endpoint + "page"]: ({ body }) => {
        const req = JSON.parse(body!);
        pages.push(req);
        return { body: {
          index: req.index, pages: 2, width: 600, height: 760, x: 0, y: 0, rotation: 0, src: "",
          words: [longPdfText, "小结"].map((text, i) => ({
            text, line: 0, left: 10 + i * 100, top: 20, bottom: 40, right: 90 + i * 100,
          })),
        } };
      },
      ["POST " + endpoint + "preview"]: ({ body }) => {
        shown.push(body!);
        const req = JSON.parse(body!);
        active = req.context.sources[0];
        return { body: { request: "once", model: "fixture", provider: "openai",
          endpoint: "http://127.0.0.1:4321/v1/chat/completions", expires: 1900000000,
          payload: { instruction: req.prompt, source: { ...active, text: active.quote, title: docs[0].title } } } };
      },
      ["POST " + endpoint + "ask"]: ({ body }) => {
        sent.push(body!);
        saved = generate(active, false);
        return { body: { id: chat.id, draft: chat.id } };
      },
      ["POST " + endpoint + "run"]: ({ body }) => {
        const req = JSON.parse(body!).command;
        writes.push(JSON.stringify(req));
        if (req.op === "save_reading_note") return { body: { id: "saved", rev: 2, book: book.id } };
        if (req.op === "create_guide") saved = generate(req.source, true);
        if (req.op === "review_activity") {
          saved!.state = req.approve ? "ready" : "rejected";
          if (req.approve) saved!.quiz = answer;
        }
        if (req.op === "submit") return { body: { correct: req.reply[0] === 0, answer: [0], explanation: "答案解析" } };
        return { body: { id: chat.id } };
      },
    },
  });
  await app.waitFor(docs[0].title);
  return { app, shown, sent, writes, previews, pages, lookups };
}

test("a real selection preview, approval, single-choice grade, retry and checklist use the host flow", async () => {
  const { app, shown, sent, writes } = await launch({ model: true });
  await app.press(note.title);
  await app.press("交互伴读");
  await app.waitFor("预览发送内容");
  await app.clear("id:guide-goal");
  await app.type("id:guide-goal", goal);
  await app.press("预览发送内容");
  await app.waitFor("确认发送至 fixture");
  expect(JSON.parse(shown[0])).toEqual({
    book: book.id, guide: true, context: { sources: [{ id: note.id, rev: 1, part: 0, quote: excerpt }], global: false },
    prompt: goal,
  });
  expect(app.texts()).toContain("http://127.0.0.1:4321/v1/chat/completions");
  expect(sent).toHaveLength(0);
  await app.press("返回修改");
  await app.press("预览发送内容");
  await app.waitFor("确认发送至 fixture");
  await app.press("确认发送至 fixture");
  await app.waitFor("随堂题 · 待审核");
  expect(sent).toEqual([JSON.stringify({ allow_cloud: true, request: "once" })]);
  expect(app.count("提交答案")).toBe(0);
  await app.press("id:guide-node-1");
  expect(app.texts()).toContain("要点解释2");
  await app.press("复习清单");
  await app.press("id:guide-check-1");
  await app.waitFor("已复习 1 / 2");
  expect(app.storage()["gewu.guide.b.output"]).toBe("2");
  await app.press("加入 Studio 并答题");
  await app.waitFor("提交答案");
  expect(app.enabled("label:提交答案")).toBe(false);
  await app.press("id:guide-choice-1");
  await app.press("提交答案");
  await app.waitFor("再想一想，正确答案是 A");
  expect(app.texts()).toContain("答案解析");
  await app.press("再练一次");
  await app.press("id:guide-choice-0");
  await app.press("提交答案");
  await app.waitFor("回答正确");
  expect(writes.map((w) => JSON.parse(w))).toEqual([
    { op: "review_activity", draft: "output", approve: true },
    { op: "submit", activity: "output", reply: [1] }, { op: "submit", activity: "output", reply: [0] },
  ]);
  await app.press("label:关闭伴读");
  await app.press("对话");
  await app.press("历史对话 · 1");
  await app.press("伴读 · 变量选择 · output");
  await app.waitFor("要点图");
  expect(app.texts()).not.toContain("never render the JSON");
  await app.press("复习清单");
  await app.waitFor("已复习 1 / 2");
  expect(sent).toHaveLength(1);
});

test("offline comparison is interactive and an open guide survives a narrow source jump", async () => {
  const { app, shown, sent, writes } = await launch({ text: scores.join("\n") });
  await app.press(note.title);
  await app.press("交互伴读");
  await app.waitFor("本地整理并自测");
  expect(app.count("预览发送内容")).toBe(0);
  await app.press("本地整理并自测");
  await app.waitFor("id:guide-plot");
  await app.press("label:概念3 81分");
  expect(app.texts("id:guide-panel").join("")).toContain(scores[2]);
  await app.setViewport(390, 844);
  await app.press("定位原文");
  await app.waitFor("返回伴读");
  await app.press("返回伴读");
  await app.waitFor("id:guide-plot");
  await app.setViewport(1440, 900);
  await app.press("label:关闭伴读");
  await app.waitFor("选择全部资料");
  expect(writes).toHaveLength(1);
  expect(sent.length + shown.length).toBe(0);
});

test("Windows guide bars align with their labels after resizing and switching views", async () => {
  const { app } = await launch({ windows: true, text: scores.join("\n") });
  await app.press(note.title);
  await app.press("交互伴读");
  await app.waitFor("本地整理并自测");
  await app.press("本地整理并自测");
  await app.waitFor("id:guide-plot-bar-2");
  await app.setViewport(390, 844);
  await app.press("复习清单");
  expect(app.count("id:guide-plot-bar-2")).toBe(0);
  await app.press("数值对比");
  await app.waitFor("id:guide-plot-bar-2");
  const bar = app.layout("id:guide-plot-bar-2")!;
  const label = app.layout("label:概念3 81分")!;
  expect(bar.width).toBeGreaterThan(0);
  expect(Math.abs((bar.x + bar.width / 2) - (label.x + label.width / 2))).toBeLessThan(2);
  await app.hover("id:guide-plot-bar-2");
  await app.waitFor(scores[2]);
});

test("reading different Office files with the same part number never reuses old cells or stale selections", async () => {
  const { app, shown } = await launch({ model: true, docs: [file("xlsx"), file("docx"), file("pptx")] });
  await app.press("参考.xlsx");
  await app.waitFor("id:sheet-grid");
  await app.press("参考.docx");
  await app.waitFor("标题");
  expect(app.count("id:sheet-grid")).toBe(0);
  expect(app.texts()).toContain(excerpt);
  await app.press("label:选择第 2 段");
  await app.press("交互伴读");
  await app.press("预览发送内容");
  await app.waitFor("确认发送至 fixture");
  expect(JSON.parse(shown[0]).context.sources).toEqual([{ id: "docx", rev: 3, part: 1, quote: excerpt }]);
  await app.press("label:关闭伴读");
  await app.press("参考.pptx");
  await app.waitFor("第一页引言");
  await app.press("下一部分");
  await app.waitFor("第二部分");
  await app.press("交互伴读");
  await app.press("预览发送内容");
  await app.waitFor("确认发送至 fixture");
  expect(JSON.parse(shown[1]).context.sources).toEqual([{ id: "pptx", rev: 3, part: 1, quote: "第二部分" }]);
});

test("Windows comparison bars stay proportional and hovering never selects a row for sharing", async () => {
  const { app, shown, sent } = await launch({ windows: true, model: true, docs: [file("xlsx")] });
  await app.press("参考.xlsx");
  await app.waitFor("按列对比");
  await app.press("按列对比");
  await app.waitFor("id:sheet-plot-bar-1");
  const spring = app.layout("id:sheet-plot-bar-0")!;
  const fall = app.layout("id:sheet-plot-bar-1")!;
  expect(spring.height).toBeGreaterThan(0);
  expect(Math.abs(fall.height - 2 * spring.height)).toBeLessThan(2);
  expect(Math.abs(spring.y + spring.height - fall.y - fall.height)).toBeLessThan(2);
  await app.hover("id:sheet-plot-bar-1");
  await app.waitUntil(() => app.texts().some((s) => s.startsWith("B3　18")));
  expect(app.count("已选第 3 行，再点一次取消。")).toBe(0);
  await app.press("label:秋季 18");
  await app.waitFor("已选第 3 行，再点一次取消。");
  await app.hover("id:sheet-plot-bar-0");
  await app.waitUntil(() => app.texts().some((s) => s.startsWith("B2　9")));
  await app.press("交互伴读");
  await app.press("预览发送内容");
  await app.waitFor("确认发送至 fixture");
  expect(JSON.parse(shown[0]).context.sources[0].quote).toBe("A3=秋季\tB3=18");
  expect(sent).toHaveLength(0);
});

test("chart labels select just the matching sheet row for a note and for the model preview", async () => {
  const { app, shown, previews, sent } = await launch({ model: true, docs: [file("xlsx")] });
  await app.press("参考.xlsx");
  await app.waitFor("按列对比");
  await app.press("按列对比");
  await app.waitFor("id:sheet-plot");
  await app.press("label:秋季 18");
  await app.waitFor("已选第 3 行，再点一次取消。");
  await app.press("label:边读边写");
  await app.waitFor("预览笔记");
  await app.press("预览笔记");
  await app.waitFor("确认保存笔记");
  const row = { id: "xlsx", part: 0, rev: 3, quote: "A3=秋季\tB3=18" };
  expect(JSON.parse(previews[0]).plan.source).toEqual(row);
  await app.press("label:关闭随读笔记");
  await app.press("放弃这次笔记");
  await app.press("交互伴读");
  await app.press("预览发送内容");
  await app.waitFor("确认发送至 fixture");
  expect(JSON.parse(shown[0]).context.sources).toEqual([row]);
  expect(sent).toHaveLength(0);
});

test("a long PDF selection uses only the actual page and preserves indexed whitespace", async () => {
  const { app, shown, sent } = await launch({ model: true, docs: [file("pdf")] });
  await app.press("参考.pdf");
  await app.waitFor("id:pdf-page");
  await app.press("下一页");
  await app.waitFor("2 / 2");
  const ratio = app.layout("id:pdf-page")!.width / 600;
  for (const x of [40, 140]) await app.press("id:pdf-page", { position: { x: x * ratio, y: 30 * ratio } });
  await app.press("问 AI");
  await app.waitFor("预览发送内容");
  await app.press("预览发送内容");
  await app.waitFor("确认发送至 fixture");
  expect(JSON.parse(shown[0]).context.sources).toEqual([
    { id: "pdf", rev: 3, part: 1, quote: longPdfText + "\n    小结" },
  ]);
  expect(sent).toHaveLength(0);
});

test("an unindexed PDF page, unsaved note and active IME never start generation", async () => {
  const { app, shown, sent, writes } = await launch({ docs: [file("pdf"), note], missingPage: true });
  await app.press(note.title);
  await app.compose("id:note-editor", "han");
  await app.press("交互伴读");
  await app.waitFor("请先确认正在输入的文字");
  await app.compose("id:note-editor", "");
  await app.type("id:note-editor", "修改");
  await app.press("交互伴读");
  await app.waitFor("请先保存或放弃编辑");
  await app.press("放弃编辑");
  await app.press("参考.pdf");
  await app.waitFor("id:pdf-page");
  await app.press("交互伴读");
  await app.waitFor("Error: 当前 PDF 页没有索引文字，请先提取文本或进行 OCR。");
  expect(app.count("id:guide-panel") + sent.length + shown.length + writes.length).toBe(0);
});

test("a selection in the pinned PDF goes to Agent and Notes without switching to the paired Markdown",async()=>{
  const { app, shown, sent, previews } = await launch({ docs: [note,file("pdf")], text:"笔记正文不应跟随 PDF 选文" });
  await app.press("参考.pdf");
  await app.waitFor("id:pdf-page");
  await app.press("下一页");
  await app.waitFor("并排写作");
  await app.press(note.title);
  await app.waitFor("结束分屏");
  const ratio = app.layout("id:pdf-page")!.width / 600;
  for (const x of [40,140]) await app.press("id:pdf-page",{position:{x:x*ratio,y:30*ratio}});
  await app.press("label:用 PDF 选文启动 Agent");
  await app.waitFor("参考.pdf · 第 2 页");
  await app.press("label:关闭 Agent");
  await app.keyboard.press("alt+n");
  await app.waitFor("id:reading-note-memo");
  await app.press("预览笔记");
  await app.waitFor("确认保存笔记");
  expect(JSON.parse(previews[0]).plan.source).toEqual({id:"pdf",part:1,rev:3,quote:longPdfText+"\n    小结"});
  expect(shown.length+sent.length).toBe(0);
});

test("Word references and PDF citations share the count and a narrow source jump reveals the reading pane", async () => {
  const link = { id: "docx", rev: 3, part: 1, quote: excerpt };
  const { app, shown, sent, writes, lookups } = await launch({
    docs: [note, file("docx"), file("pdf")], text: sourceLink, link, pdfCitation: true,
  });
  await app.press(note.title);
  await app.waitFor("引用 2");
  await app.press("label:专注阅读");
  await app.press("引用 2");
  await app.waitFor("原页摘录");
  await app.waitFor("第 2 段 · 版本 3");
  expect(lookups).toHaveLength(0);
  await app.setViewport(390, 790);
  await app.press("label:引用 2");
  await app.press("label:来源 1 · 参考.docx · 第 2 段 · 版本 3");
  await app.waitFor("label:选择第 2 段");
  expect(lookups).toEqual([receipt]);
  expect([...shown,...sent,...writes]).toHaveLength(0);
});

test("a changed source remains visible, while unavailable receipts never produce a false zero", async () => {
  const link = { id: "docx", rev: 2, part: 1, quote: excerpt };
  const options = { docs: [note, file("docx")], text: sourceLink, link };
  const { app, lookups } = await launch(options);
  await app.press(note.title);
  await app.waitFor("引用 1");
  await app.press("引用 1");
  await app.waitFor("原始版本不可用 · 版本 2");
  expect(lookups).toHaveLength(0);
  const other = await launch({ ...options, unavailable:true });
  await other.app.press(note.title);
  await other.app.press("label:引用");
  await other.app.waitFor("重新核对");
  expect(other.app.count("暂无引用")).toBe(0);
});

test("a reading note opens its exact PDF page once and keeps a matching split note in place", async () => {
  const { app, pages, shown, sent } = await launch({ docs: [note, file("pdf")], text:sourceLink });
  await app.press(note.title);
  await app.press("预览");
  await app.waitFor("返回原文");
  await app.press("返回原文");
  await app.waitFor("2 / 2");
  expect(pages).toEqual([{ id: "pdf", index: 1, restore: { book: "b", rev: 3 } }]);
  await app.press("上一页");
  await app.waitFor("并排写作");
  await app.press(note.title);
  await app.waitFor("结束分屏");
  await app.press("预览");
  await app.press("返回原文");
  await app.waitFor("2 / 2");
  expect(app.count("结束分屏")).toBe(1);
  expect(app.texts()).toContain("返回原文");
  expect(pages).toHaveLength(3);
  await app.press("返回原文");
  expect(pages).toHaveLength(3);
  expect(shown.length + sent.length).toBe(0);
});

test("side-by-side writing previews an exact append, guards unsaved input and skips all model calls", async () => {
  const other = { ...note, title: "周计划", id: "other" };
  const { app, shown, sent, writes, previews } = await launch({ docs: [note, other] });
  await app.press(note.title);
  await app.press("label:边读边写");
  await app.waitFor("id:reading-note-memo");
  await app.type("id:reading-note-memo", "我的理解");
  await app.press("label:关闭随读笔记");
  await app.waitFor("继续写");
  await app.press("继续写");
  expect(app.value("id:reading-note-memo")).toBe("我的理解");
  await app.press("选择保存位置");
  await app.press("周计划");
  await app.press("附上原文摘录");
  await app.press("预览笔记");
  await app.waitFor("本地保存预览");
  expect(writes).toHaveLength(0);
  await app.press("返回编辑");
  expect(app.value("id:reading-note-memo")).toBe("我的理解");
  await app.press("预览笔记");
  await app.waitFor("确认追加");
  await app.press("确认追加");
  await app.waitFor("笔记已保存");
  const plan = JSON.parse(previews[1]).plan;
  expect(plan.memo).toBe("我的理解");
  expect(plan.source).toEqual({ id: "n", rev: 1, part: 0, quote: excerpt });
  expect(plan.target).toEqual({ id: "other", rev: 1 });
  expect(plan.include_quote).toBe(true);
  expect(writes.map((w) => JSON.parse(w))).toEqual([{ op: "save_reading_note", plan, approval_digest: "approved" }]);
  expect(sent.length + shown.length).toBe(0);
  await app.press("继续阅读");
  expect(app.value("id:note-editor")).toBe(excerpt);
});

test("generated action lists let the reader choose points for a new Markdown task list", async () => {
  const { app, writes, previews, sent } = await launch({ model: true, layout: "checklist" });
  await app.press(note.title);
  await app.press("交互伴读");
  await app.waitFor("工作清单");
  await app.press("工作清单");
  expect(app.value("id:guide-goal")?.includes("行动清单")).toBe(true);
  await app.press("预览发送内容");
  await app.waitFor("确认发送至 fixture");
  await app.press("确认发送至 fixture");
  await app.waitFor("已完成 0 / 2");
  await app.press("id:guide-check-1");
  await app.waitFor("已完成 1 / 2");
  await app.press("记到笔记");
  await app.press("label:概念1");
  await app.type("id:reading-note-memo", "我的计划");
  await app.press("预览笔记");
  await app.waitFor("确认保存笔记");
  expect(sent).toHaveLength(1);
  expect(writes).toHaveLength(0);
  const plan = JSON.parse(previews[0]).plan;
  expect(plan.guide).toBe("output");
  expect(plan.points).toEqual([1]);
  expect(plan.tasks).toBe(true);
  expect(plan.checked).toEqual([1]);
  expect(plan.target).toBe(undefined);
  await app.press("确认保存笔记");
  await app.waitFor("笔记已保存");
  await app.press("继续阅读");
  await app.waitFor("已完成 1 / 2");
  expect(sent).toHaveLength(1);
});

test("offline checklist starts from the source once, then keeps an explicit zero and selected completions", async () => {
  const { app, previews, sent, shown } = await launch({ layout: "checklist" });
  await app.press(note.title);
  await app.press("交互伴读");
  await app.press("本地整理并自测");
  await app.waitFor("已完成 1 / 2");
  await app.press("id:guide-check-0");
  await app.waitFor("已完成 0 / 2");
  await app.press("label:关闭伴读");
  await app.press("对话");
  await app.press("历史对话 · 1");
  await app.press("伴读 · 变量选择 · output");
  await app.waitFor("已完成 0 / 2");
  await app.press("id:guide-check-0");
  await app.press("id:guide-check-1");
  await app.press("记到笔记");
  await app.press("label:概念2");
  await app.waitFor("其中 1 项已勾选，保存时会保留完成状态。");
  await app.press("预览笔记");
  await app.waitFor("确认保存笔记");
  expect(JSON.parse(previews[0]).plan.checked).toEqual([0]);
  expect(shown.length + sent.length).toBe(0);
});

test("ordered steps stay selectable and rejecting a question keeps the reading guide", async () => {
  const { app, writes } = await launch({ model: true, layout: "steps" });
  await app.press(note.title);
  await app.press("交互伴读");
  await app.press("步骤拆解");
  await app.press("预览发送内容");
  await app.waitFor("确认发送至 fixture");
  await app.press("确认发送至 fixture");
  await app.waitFor("步骤图");
  await app.press("id:guide-node-1");
  expect(app.texts()).toContain("要点解释2");
  await app.press("驳回这道题");
  await app.waitFor("这道题已驳回，仍可查看要点和原文。");
  expect(app.count("提交答案")).toBe(0);
  expect(writes.map((w) => JSON.parse(w))).toEqual([{ op: "review_activity", draft: "output", approve: false }]);
});

test("filtered and mixed selection preserves hidden sources and empty results can recover", async () => {
  const { app, sent, shown, writes } = await launch({ docs: [note,file("pptx"),file("docx")], model: true });
  const checked = (label: string) => app.accessibility(label)?.checked;
  expect(checked("id:check-visible")).toBe("true");
  await app.type("id:source-filter","Word");
  await app.waitFor("另有 2 项已选");
  await app.press("id:check-visible");
  expect(checked("label:勾选 参考.docx")).toBe("false");
  await app.press("label:显示全部已选范围");
  expect(checked("id:check-visible")).toBe("mixed");
  expect(checked("label:勾选 参考.pptx")).toBe("true");
  await app.press("label:筛选笔记");
  expect(checked("id:check-visible")).toBe("true");
  await app.type("id:source-filter","zzz");
  await app.waitFor("没有匹配项");
  expect(app.enabled("id:check-visible")).toBe(false);
  await app.press("清除筛选");
  await app.press("label:按标题排序");
  expect(checked("label:勾选 位变量")).toBe("true");
  expect(checked("label:勾选 参考.docx")).toBe("false");
  expect([...shown, ...sent, ...writes]).toHaveLength(0);
});

test("live Markdown is local, keeps its source over a resize and stays distinct from a save preview", async () => {
  const { app, shown, previews, writes, sent } = await launch({ model: true });
  await app.press(note.title);
  await app.press("label:边读边写");
  const text = "## 分清用途\n\n- [x] 普通变量\n\n$x^2$";
  await app.type("id:reading-note-memo", text);
  await app.press("label:实时预览正文");
  await app.waitFor("id:note-live-preview");
  await app.waitFor("分清用途");
  await app.setViewport(405,760);
  await app.keyboard.press("mod+k");
  expect(app.count("label:搜索命令或标题")).toBe(0);
  await app.type("id:reading-note-memo", "\n\n## 例题");
  await app.waitFor("例题");
  await app.setViewport(1330,830);
  expect(app.value("id:reading-note-memo")).toBe(text+"\n\n## 例题");
  expect([...shown,...previews,...writes,...sent]).toHaveLength(0);
  await app.press("预览笔记");
  await app.waitFor("确认保存笔记");
  expect(JSON.parse(previews[0]).plan.memo).toBe(text+"\n\n## 例题");
  expect(writes).toHaveLength(0);
});

test("a saved guide opens straight from the chat rail and a Studio draft expands before explicit approval", async () => {
  const { app, sent, writes } = await launch({ model: true });
  await app.press(note.title);
  await app.press("交互伴读");
  await app.press("预览发送内容");
  await app.press("确认发送至 fixture");
  await app.waitFor("随堂题 · 待审核");
  await app.press("label:关闭伴读");
  await app.press("对话");
  await app.press("label:打开伴读 · 变量选择");
  await app.waitFor("要点图");
  expect(app.texts()).not.toContain("never render the JSON");
  await app.press("label:关闭伴读");
  await app.press("Studio");
  await app.press("待审核练习 · 1");
  await app.waitFor("单选题");
  expect(app.texts()).toContain("A. bit");
  expect(app.texts()).not.toContain(draft.activity.explanation);
  await app.press("审核答案与解析");
  await app.waitFor("答案  A");
  expect(app.texts()).toContain(draft.activity.explanation);
  expect(writes).toHaveLength(0);
  await app.press("加入学习活动");
  expect(writes.map((w) => JSON.parse(w))).toEqual([{ op: "review_activity", draft: "output", approve: true }]);
  expect(sent).toHaveLength(1);
});

test("a live checklist click rewrites only the matching draft marker and keeps the change local", async () => {
  const { app, shown, previews, writes, sent } = await launch();
  await app.press(note.title);
  await app.press("label:边读边写");
  await app.type("id:reading-note-memo","- [ ] 核对引用\n- [x] 对照原文");
  await app.press("label:实时预览正文");
  await app.waitFor("id:note-live-preview");
  await app.press("label:核对引用");
  expect(app.value("id:reading-note-memo")).toBe("- [x] 核对引用\n- [x] 对照原文");
  expect([...shown,...previews,...writes,...sent]).toHaveLength(0);
});
