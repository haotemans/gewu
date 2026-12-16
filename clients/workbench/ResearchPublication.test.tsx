import { expect, open, test } from "nsh/test";
import { endpoint } from "./sdk";

const book = { id: "a", book: "a", title: "数学", kind: "book", rev: 1 };
const markdown = "# 审阅结论\n![不可加载](https://media.invalid/test.png)";
async function launch(native: boolean, stale: boolean, paged = false) {
  const calls: Record<string, unknown>[] = [];
  let next = 0;
  const app = await open("./App.tsx", {
    width: 1280, height: 900, clock: {},
    network: {
      ["POST " + endpoint + "status"]: { body: {
        session: "ui", demo: false, model: null, research_publication: native,
      }},
      ["POST " + endpoint + "changes"]: { open: true },
      ["POST " + endpoint + "layout"]: { body: { book: null, generation: 0, layout: null } },
      ["POST " + endpoint + "checkpoint"]: { body: [] },
      ["POST " + endpoint + "snapshot"]: ({ body }) => ({ body: {
        cursor: "0", books: [book], items: JSON.parse(body!).book ? [] : null,
        drafts: [], plan: [], progress: { attempts: 0, earned: 0, possible: 0 },
      }}),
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
        if (req.op === "confirm") return stale ? { status: 409 } : { body: { id: "result" } };
        if (req.op === "discard") return { body: { discarded: true } };
        return { status: 400 };
      },
    },
  });
  await app.waitFor("数学");
  await app.press("数学");
  return { app, calls };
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
