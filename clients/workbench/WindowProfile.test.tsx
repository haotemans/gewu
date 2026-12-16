import { expect, open, test } from "nsh/test";
import { endpoint } from "./sdk";

function windows() {
  const book = { id: "b", book: "b", title: "数学", kind: "book", rev: 1 };
  const main = { ...book, id: "a", kind: "note", title: "甲笔记" };
  const second = { ...main, id: "c", title: "乙笔记" };
  const requests: string[] = [];
  const launch = () => open("./App.tsx", {
    width: 1440, height: 900, clock: {},
    network: {
      ["POST " + endpoint + "status"]: { body: { session: "current", demo: false, model: null } },
      ["POST " + endpoint + "changes"]: { open: true },
      ["POST " + endpoint + "checkpoint"]: { body: [] },
      ["POST " + endpoint + "layout"]: ({ body }) => {
        const r = JSON.parse(body!);
        requests.push([r.op, r.window, r.book, r.expected, r.layout?.note].join(":"));
        if (r.window === "offline") return { status: 503 };
        if (r.op === "save")
          return { body: { book: r.book, generation: r.expected + 1, layout: r.layout } };
        if (r.window === "fresh") return { body: { book: r.book ?? null, generation: 0, layout: null } };
        const primary = r.window === "main";
        return { body: { book: book.id, generation: primary ? 3 : 11, layout: {
          note: primary ? main.id : second.id, tabs: [main.id, second.id], pdf: null, split: 0.7,
        } } };
      },
      ["POST " + endpoint + "snapshot"]: ({ body }) => ({ body: {
        cursor: "0", books: [book], items: JSON.parse(body!).book ? [main, second] : null,
        drafts: [], plan: [], progress: { attempts: 0, earned: 0, possible: 0 },
      } }),
      ["POST " + endpoint + "query"]: ({ body }) => {
        const req = JSON.parse(body!);
        const d = req.id === main.id ? main : second;
        return { body: req.op === "links" ? [] : { ...d, content: { kind: d.kind, text: d.title + "正文" } } };
      },
    },
  });
  return { launch, requests };
}

test("named reading layouts restore and write only their own generation, and block dirty switches", async () => {
  const { launch, requests } = windows();
  const app = await launch();
  await app.waitFor("阅读");
  await app.press("label:工作空间设置");
  await app.waitFor("本机窗口 · main");
  await app.type("窗口名，如 study", "study-A_2");
  await app.press("切换窗口布局");
  await app.waitFor("阅读");
  await app.press("label:切换：甲笔记");
  await app.press("label:工作空间设置");
  await app.waitFor("本机窗口 · study-A_2");
  await app.press("返回主窗口布局");
  await app.waitFor("阅读");
  await app.press("label:切换：乙笔记");
  await app.type("id:note-editor", "本地改动");
  await app.press("label:工作空间设置");
  await app.waitFor("请先保存或放弃编辑");
  expect(requests).toEqual([
    "get:main:::", "get:study-A_2:::", "save:study-A_2:b:11:a", "get:main:::", "save:main:b:3:c",
  ]);
});

test("a new profile starts in the library and never inherits tabs or the previous generation", async () => {
  const { launch, requests } = windows();
  const app = await launch();
  await app.waitFor("阅读");
  await app.press("label:工作空间设置");
  await app.type("窗口名，如 study", "fresh");
  await app.press("切换窗口布局");
  await app.waitFor("全部笔记本");
  await app.press("数学");
  await app.waitFor("甲笔记");
  await app.press("甲笔记");
  await app.waitFor("阅读");
  expect(requests).toEqual(["get:main:::", "get:fresh:::", "get:fresh:b::", "save:fresh:b:0:a"]);
});

test("invalid or unavailable profiles never replace the active scope", async () => {
  for (const id of ["../bad", "a".repeat(65), "offline"]) {
    const { launch, requests } = windows();
    const app = await launch();
    await app.waitFor("阅读");
    await app.press("label:工作空间设置");
    await app.type("窗口名，如 study", id);
    await app.press("切换窗口布局");
    await app.waitFor(id === "offline" ? "Error: 本地服务拒绝访问 503" :
      "窗口名限 1 至 64 个英文字母、数字、短横线或下划线");
    expect(app.texts()).toContain("本机窗口 · main");
    await app.press("label:关闭工作空间设置");
    await app.waitFor("新建对话");
    expect(requests).toEqual(id === "offline" ? ["get:main:::", "get:offline:::"] : ["get:main:::"]);
  }
});
