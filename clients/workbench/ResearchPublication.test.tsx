import { expect, open, test } from "nsh/test";
import { endpoint, type ReadingLayout } from "./sdk";

const book = { id: "a", book: "a", title: "数学", kind: "book", rev: 1 };
const markdown = "# 审阅结论\n![不可加载](https://media.invalid/test.png)";
const savedNote = { id: "result", book: "a", rev: 1, title: "研究笔记", kind: "note",
  content: { kind: "note", text: "本次审阅独有内容" } };
const sameName = { ...savedNote, id: "older", content: { kind: "note", text: "旧同名笔记" } };
const file = { id: "paper", book: book.id, title: "参考原文.pdf", kind: "file", rev: 4 };
type Head = "ready" | "edited" | "moved" | "missing" | "restarted" | "wrongReceipt" | "duringLinks" | "opening";
async function launch(native: boolean, stale: boolean, paged = false, head: Head = "ready", pdf = false) {
  const calls: Record<string, unknown>[] = [];
  const gets: string[] = [], pages: unknown[] = [], layouts: { layout: ReadingLayout }[] = [];
  let next = 0, confirmed = false, generation = 0, revised = false;
  const app = await open("./App.tsx", {
    width: 1280, height: 900, clock: {},
    storage: { "gewu.workspace-mode": "research" },
    network: {
      ["POST " + endpoint + "status"]: { body: {
        session: "ui", demo: false, model: null, research_publication: native,
      }},
      ["POST " + endpoint + "changes"]: { open: true },
      ["POST " + endpoint + "layout"]: ({ body }) => {
        const data = JSON.parse(body!);
        if (data.op === "save") layouts.push(data);
        return { body: { book: data.book ?? null,
          generation: data.op === "save" ? ++generation : generation, layout: data.layout ?? null } };
      },
      ["POST " + endpoint + "checkpoint"]: { body: [] },
      ["POST " + endpoint + "snapshot"]: ({ body }) => ({ body: {
        cursor: "0", books: [book], items: JSON.parse(body!).book ?
          [...(pdf ? [file] : []), sameName, ...(confirmed ? [savedNote] : [])] : null,
        drafts: [], plan: [], progress: { attempts: 0, earned: 0, possible: 0 },
      }}),
      ["POST " + endpoint + "query"]: ({ body }) => {
        const q = JSON.parse(body!);
        if (q.op === "links") {
          if (q.id === savedNote.id && head === "duringLinks") {
            revised = true;
            return { body: [], delay: 800 };
          }
          return { body: [] };
        }
        if (q.op !== "get") return { status: 409 };
        gets.push(q.id);
        if (q.id === sameName.id) return { body: sameName };
        if (q.id === file.id) return { body: { ...file, content: { kind: "file" } } };
        if (head === "missing") return { status: 409 };
        if (head === "restarted") return { status: 412 };
        if (head === "moved") return { body: { ...savedNote, book: "other" } };
        return { body: head === "edited" || revised ? {
          ...savedNote, rev: 2, content: { kind: "note", text: "并行编辑内容" },
        } : savedNote, ...(head === "opening" ? { delay: 800 } : {}) };
      },
      ["POST " + endpoint + "page"]: ({ body }) => {
        const data = JSON.parse(body!);
        pages.push(data);
        return { body: { index: data.index, pages: 3, width: 612, height: 1584,
          x: 0, y: 0, rotation: 0, words: [], src: "", token: "paper-" + data.index } };
      },
      ["POST " + endpoint + "research-publication"]: ({ body }) => {
        const req = JSON.parse(body!);
        calls.push(req);
        if (req.op === "list") {
          return paged && !req.after
            ? { body: { items: [], next: { book: "a", created: 123, chat: "cursor" } } }
            : { body: { items: [{ chat: "reviewed", prompt: "比较资料" }], next: null } };
        }
        if (req.op === "preview") return { body: {
          token: "token" + ++next, note: { id: "result", title: "研究笔记", markdown,
            sources: [{ id: "doc", rev: 7, part: 0, title: "资料", text: "原始证据" }],
          },
        }};
        if (req.op === "confirm") {
          if (stale) return { status: 409 };
          confirmed = true;
          return { body: { id: head === "wrongReceipt" ? "older" : "result", book: "a", rev: 1 } };
        }
        if (req.op === "discard") return { body: { discarded: true } };
        return { status: 400 };
      },
    },
  });
  await app.waitFor("数学");
  await app.press("数学");
  return { app, calls, gets, layouts, pages };
}

test("native review previews plain Markdown and sources; saving needs a second click", async () => {
  const { app, calls } = await launch(true, false);
  await app.press("审阅稿");
  await app.waitFor("预览 · 比较资料");
  await app.press("预览 · 比较资料");
  await app.waitFor("确认保存");
  expect(app.texts()).toContain(markdown);
  expect(app.texts()).toContain("资料  ·  v7  ·  片段 0");
  expect(app.texts()).toContain("原始证据");
  expect(calls.map((item) => item.op)).toEqual(["list", "preview"]);
  await app.press("取消预览");
  await app.waitFor("预览 · 比较资料");
  await app.press("预览 · 比较资料");
  await app.waitFor("确认保存");
  await app.press("确认保存");
  await app.waitFor("已保存到当前笔记本");
  expect(calls).toEqual([
    { op: "list", book: "a" },
    { op: "preview", book: "a", chat: "reviewed", title: "研究笔记" },
    { op: "discard", token: "token1" },
    { op: "preview", book: "a", chat: "reviewed", title: "研究笔记" },
    { op: "confirm", token: "token2", approve: true },
  ]);
});

test("failed confirmation gives no success and does not reuse the consumed token", async () => {
  const { app, calls } = await launch(true, true);
  await app.press("审阅稿");
  await app.waitFor("预览 · 比较资料");
  await app.press("预览 · 比较资料");
  await app.waitFor("确认保存");
  await app.press("确认保存");
  await app.waitFor("未能确认保存。请先检查笔记本，再重新预览。");
  expect(app.texts().includes("确认保存")).toBe(false);
  expect(calls.filter((item) => item.op === "confirm").length).toBe(1);
});

test("the Web host capability does not show the review publication control", async () => {
  const { app, calls } = await launch(false, false);
  await app.waitFor("新建对话");
  expect(app.texts().includes("审阅稿")).toBe(false);
  expect(calls.length).toBe(0);
});

test("an empty intermediate review page can reach older drafts", async () => {
  const { app, calls } = await launch(true, false, true);
  await app.press("审阅稿");
  await app.waitFor("本页暂无可保存审阅稿");
  await app.press("更多审阅稿");
  await app.waitFor("预览 · 比较资料");
  expect(calls).toEqual([
    { op: "list", book: "a" },
    { op: "list", book: "a", after: { book: "a", created: 123, chat: "cursor" } },
  ]);
  expect(app.texts().includes("更多审阅稿")).toBe(false);
  await app.press("回到第一页");
  await app.waitFor("本页暂无可保存审阅稿");
});

async function saveReview(app: Awaited<ReturnType<typeof launch>>["app"]) {
  await app.press("审阅稿");
  await app.waitFor("预览 · 比较资料");
  await app.press("预览 · 比较资料");
  await app.waitFor("确认保存");
  await app.press("确认保存");
}

test("save does not navigate; explicit open uses the exact receipt despite duplicate titles", async () => {
  const { app, calls, gets, layouts } = await launch(true, false);
  await saveReview(app);
  await app.waitFor("打开已保存笔记");
  expect(gets).toEqual([]);
  expect(layouts).toEqual([]);
  await app.press("打开已保存笔记");
  await app.waitFor("本次审阅独有内容");
  expect(gets).toEqual(["result"]);
  expect(calls.filter((r) => r.op === "confirm").length).toBe(1);
  expect(app.texts().includes("旧同名笔记")).toBe(false);
});

for (const [head, message] of [
  ["edited", "已保存笔记已更新、移动或归档，请从资料列表打开当前版本。"],
  ["moved", "已保存笔记已更新、移动或归档，请从资料列表打开当前版本。"],
  ["missing", "未能打开已保存笔记，请检查它是否仍在当前笔记本。"],
  ["restarted", "服务已重启，请先保留编辑内容，再重新打开工作台"],
] as const) {
  test("opening a saved receipt handles " + head + " without republishing", async () => {
    const { app, calls, gets, layouts } = await launch(true, false, false, head);
    await saveReview(app);
    await app.waitFor("打开已保存笔记");
    await app.press("打开已保存笔记");
    await app.waitFor("Error: " + message);
    expect(gets).toEqual(["result"]);
    expect(layouts).toEqual([]);
    expect(calls.filter((r) => r.op === "confirm").length).toBe(1);
    expect(app.texts().includes("打开已保存笔记")).toBe(true);
  });
}

test("an inconsistent receipt offers no open action", async () => {
  const { app, calls, gets } = await launch(true, false, false, "wrongReceipt");
  await saveReview(app);
  await app.waitFor("未能确认保存。请先检查笔记本，再重新预览。");
  expect(app.texts().includes("打开已保存笔记")).toBe(false);
  expect(calls.filter((r) => r.op === "confirm").length).toBe(1);
  expect(gets).toEqual([]);
});

test("the review shortcut cannot replace an existing dirty editor", async () => {
  const { app, calls, gets } = await launch(true, false);
  await app.waitFor("研究笔记");
  await app.press("研究笔记");
  await app.waitFor("旧同名笔记");
  await app.type("id:note-editor", "未保存的原稿");
  expect(app.value("id:note-editor")).toBe("旧同名笔记未保存的原稿");
  expect(app.texts().includes("审阅稿")).toBe(false);
  expect(app.texts().includes("打开已保存笔记")).toBe(false);
  expect(calls).toEqual([]);
  expect(gets).toEqual(["older"]);
});

test("open a receipt from ordinary PDF navigation without resetting page, zoom or scroll", async () => {
  const { app, calls, gets, layouts, pages } = await launch(true, false, false, "ready", true);
  await app.waitFor("参考原文.pdf");
  await app.press("参考原文.pdf");
  await app.waitFor("1 / 3");
  await app.press("下一页");
  await app.waitFor("2 / 3");
  await app.press("label:缩小 PDF");
  await app.press("label:放大 PDF");
  await app.waitFor("适宽 100%");
  await app.clock!.runFor(300);
  // Record a real wheel scroll through the Workbench rather than preloading a
  // paired UI flag or inventing the saved reading position.
  await app.scroll("id:pdf-scroll", 120);
  await app.clock!.runFor(300);
  const initial = layouts.at(-1)!.layout.pdf!;
  const navCount = layouts.length;
  expect(initial.page).toBe(1);
  expect(initial.zoom_percent).toBe(100);
  expect(initial.scroll_position!.y_ppm).toBeGreaterThan(0);
  await app.press("审阅稿");
  await app.waitFor("预览 · 比较资料");
  await app.press("预览 · 比较资料");
  await app.waitFor("确认保存");
  await app.press("返回阅读");
  await app.waitFor("2 / 3");
  expect(app.texts()).toContain("适宽 100%");
  expect(calls.map((r) => r.op)).toEqual(["list", "preview", "discard"]);
  expect(layouts).toHaveLength(navCount);
  await app.clock!.runFor(300);
  await app.scroll("id:pdf-scroll", 55);
  await app.clock!.runFor(300);
  const resumed = layouts.at(-1)!.layout.pdf!;
  const expectedY = initial.scroll_position!.y_ppm + 55e6 / app.layout("id:pdf-page")!.height;
  expect(Math.abs(resumed.scroll_position!.y_ppm - expectedY)).toBeLessThan(2500);
  await app.press("label:放大 PDF");
  await app.waitFor("适宽 125%");
  const beforeConfirm = layouts.length;
  await saveReview(app);
  await app.waitFor("打开已保存笔记");
  expect(gets).toEqual([file.id]);
  expect(layouts).toHaveLength(beforeConfirm);
  await app.press("打开已保存笔记");
  await app.waitFor("结束分屏");
  expect(app.value("id:note-editor")).toBe(savedNote.content.text);
  expect(app.texts()).toContain("适宽 125%");
  expect(app.texts()).toContain("2 / 3");
  expect(layouts.at(-1)!.layout.pdf).toEqual({ ...resumed, zoom_percent: 125 });
  expect(pages).toEqual([{ id: file.id, index: 0 }, { id: file.id, index: 1 }]);
  expect(calls.filter((r) => r.op === "confirm")).toHaveLength(1);
});

test("the paired reader can review without closing the PDF but not past a dirty note or IME", async () => {
  const { app, calls } = await launch(true, false, false, "ready", true);
  await app.waitFor("参考原文.pdf");
  await app.press("参考原文.pdf");
  await app.waitFor("并排写作");
  await app.press("研究笔记");
  await app.waitFor("结束分屏");
  await app.compose("id:note-editor", "wei");
  await app.press("审阅稿");
  await app.waitFor("请先确认正在输入的文字");
  expect(calls).toEqual([]);
  await app.compose("id:note-editor", "");
  await app.press("审阅稿");
  await app.waitFor("预览 · 比较资料");
  expect(app.count("id:pdf-page")).toBe(1);
  await app.press("返回阅读");
  await app.waitFor("结束分屏");
  await app.type("id:note-editor", "我的本地草稿");
  await app.press("审阅稿");
  await app.waitFor("请先保存或放弃编辑");
  expect(app.value("id:note-editor")).toBe("旧同名笔记我的本地草稿");
  expect(calls.map((r) => r.op)).toEqual(["list"]);
});

test("Web has no new review entry after opening a PDF", async () => {
  const { app, calls } = await launch(false, false, false, "ready", true);
  await app.waitFor("参考原文.pdf");
  await app.press("参考原文.pdf");
  await app.waitFor("1 / 3");
  expect(app.texts().includes("审阅稿")).toBe(false);
  expect(calls).toEqual([]);
});

test("a reviewed receipt becomes stale while other note metadata is loading", async () => {
  const { app, calls, gets, layouts } = await launch(true, false, false, "duringLinks");
  await saveReview(app);
  await app.waitFor("打开已保存笔记");
  await app.press("打开已保存笔记");
  await app.press("id:library-home");
  await app.waitFor("操作中，请稍候");
  await app.clock!.runFor(1000);
  await app.waitFor("Error: 已保存笔记已更新、移动或归档，请从资料列表打开当前版本。");
  expect(gets).toEqual([savedNote.id]);
  expect(layouts).toEqual([]);
  expect(app.count("id:note-editor")).toBe(0);
  expect(calls.filter((r) => r.op === "confirm")).toHaveLength(1);
});

test("opening a receipt and browsing other review drafts cannot take focus concurrently", async () => {
  const { app, calls, gets } = await launch(true, false, false, "opening");
  await saveReview(app);
  await app.waitFor("打开已保存笔记");
  await app.press("打开已保存笔记");
  expect(app.enabled("打开已保存笔记")).toBe(false);
  expect(app.enabled("查看其他审阅稿")).toBe(false);
  expect(calls.map((r) => r.op)).toEqual(["list", "preview", "confirm"]);
  await app.clock!.runFor(1000);
  await app.waitFor("本次审阅独有内容");
  expect(gets).toEqual([savedNote.id]);
});
