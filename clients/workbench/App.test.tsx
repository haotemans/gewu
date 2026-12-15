import { expect, open, test } from "nsh/test";
import { endpoint } from "./sdk";
test("open a notebook and navigate back to the library", async () => {
  const app = await open("./App.tsx", {
    width: 1440,
    height: 900,
    clock: {},
    network: {
      ["POST " + endpoint + "status"]: { body: { demo: false, model: null } },
      ["POST " + endpoint + "list"]: ({ body }) => ({
        body: String(body).includes("book")
          ? [{ id: "n", book: "a", title: "求导", kind: "note", rev: 1 }]
          : [{ id: "a", book: "a", title: "数学", kind: "book", rev: 1 }],
      }),
      ["POST " + endpoint + "snapshot"]: ({ body }) => ({
        body: {
          cursor: "0",
          books: [{ id: "a", book: "a", title: "数学", kind: "book", rev: 1 }],
          items: String(body).includes('"book"')
            ? [{ id: "n", book: "a", title: "求导", kind: "note", rev: 1 }]
            : null,
          drafts: [],
          plan: [],
          progress: { attempts: 0, earned: 0, possible: 0 },
        },
      }),
    },
  });
  await app.waitFor("数学");
  await app.press("数学");
  await app.waitFor("求导");
  await app.press("id:library-home");
  await app.waitFor("全部笔记本");
  expect(app.texts()).toContain("全局进度");
});

test("resume after a disconnect and never acknowledge a failed snapshot", async () => {
  const cursors: string[] = [];
  let reads = 0;
  const app = await open("./App.tsx", {
    width: 1440,
    height: 900,
    clock: {},
    network: {
      ["POST " + endpoint + "status"]: { body: { demo: false, model: null, session: "current" } },
      ["POST " + endpoint + "snapshot"]: () => {
        reads++;
        if (reads === 2) return { error: "temporary error" };
        const updated = reads > 2;
        return {
          body: {
            cursor: updated ? "8" : "1",
            books: [
              {
                id: "a",
                book: "a",
                title: updated ? "已更新" : "原笔记本",
                kind: "book",
                rev: updated ? 2 : 1,
              },
            ],
            items: null,
            drafts: [],
            plan: [],
            progress: { attempts: 0, earned: 0, possible: 0 },
          },
        };
      },
      ["POST " + endpoint + "changes"]: ({ body }) => {
        cursors.push(JSON.parse(body!).after);
        if (cursors.length === 1) return { error: "offline" };
        if (cursors.length > 3) return { status: 412 };
        return { body: { cursor: "7" } };
      },
    },
  });
  await app.waitFor("已更新");
  await app.waitFor("服务已重启，请先保留编辑内容，再重新打开工作台");
  expect(cursors.join(",")).toBe("1,1,1,8");
});

test("restore a local checkpoint to a new note without editing the source", async () => {
  const book = { id: "a", book: "a", title: "数学", kind: "book", rev: 1 };
  const copy = { id: "copy", book: "a", title: "求导（恢复副本）", kind: "note", rev: 1 };
  let action = "";
  const app = await open("./App.tsx", {
    width: 1440,
    height: 900,
    clock: {},
    network: {
      ["POST " + endpoint + "status"]: { body: { session: "current", model: null, demo: false } },
      ["POST " + endpoint + "changes"]: { open: true },
      ["POST " + endpoint + "snapshot"]: ({ body }) => ({
        body: {
          cursor: "1",
          books: [book],
          items: JSON.parse(body!).book ? [copy] : null,
          drafts: [],
          plan: [],
          progress: { attempts: 0, earned: 0, possible: 0 },
        },
      }),
      ["POST " + endpoint + "checkpoint"]: ({ body }) => {
        const req = JSON.parse(body!);
        if (req.op === "list")
          return {
            body: [
              { slot: "old", generation: 7, doc: "source", rev: 1, book: "a", title: "求导", updated: 1 },
            ],
          };
        action = [req.op, req.slot, req.generation, req.copy, req.book].join(",");
        return { body: copy };
      },
      ["POST " + endpoint + "query"]: ({ body }) => ({
        body:
          JSON.parse(body!).op === "links"
            ? []
            : { ...copy, content: { kind: "note", text: "draft contents" } },
      }),
    },
  });
  await app.waitFor("待恢复 1");
  await app.press("待恢复 1");
  await app.waitFor("恢复为副本");
  await app.press("恢复为副本");
  await app.waitFor("阅读");
  expect(action).toBe("publish,old,7,true,a");
  expect(app.texts()).toContain("求导（恢复副本）");
});

test("pair a PDF and a note, then close only the PDF", async () => {
  const book = { id: "a", book: "a", title: "微积分", kind: "book", rev: 1 };
  const file = { id: "f", book: "a", title: "paper.pdf", kind: "file", rev: 1 };
  const note = { id: "n", book: "a", title: "推导笔记", kind: "note", rev: 1 };
  const app = await open("./App.tsx", {
    width: 1440,
    height: 900,
    clock: {},
    network: {
      ["POST " + endpoint + "status"]: { body: { demo: true, model: null } },
      ["POST " + endpoint + "list"]: { body: [book] },
      ["POST " + endpoint + "snapshot"]: {
        body: {
          cursor: "0",
          books: [book],
          items: [file, note],
          drafts: [],
          plan: [],
          progress: { attempts: 0, earned: 0, possible: 0 },
        },
      },
      ["POST " + endpoint + "query"]: ({ body }) => {
        const req = JSON.parse(body!);
        const d = req.id === "f" ? file : note;
        return { body: req.op === "links" ? [] : { ...d, content: { kind: d.kind, text: "原笔记" } } };
      },
      ["POST " + endpoint + "page"]: {
        body: { index: 0, pages: 2, width: 612, height: 792, rotation: 0, words: [], src: "" },
      },
    },
  });
  await app.waitFor("paper.pdf");
  await app.press("paper.pdf");
  await app.waitFor("并排写作");
  await app.press("整页");
  await app.waitFor("适宽");
  await app.press("适宽");
  await app.press("推导笔记");
  await app.waitFor("结束分屏");
  await app.press("结束分屏");
  await app.waitFor("引用 0");
  expect(app.texts()).toContain("推导笔记");
});

test("practice replaces the dashboard and stays accessible with the sidebars hidden", async () => {
  const book = { id: "a", book: "a", kind: "book", title: "微积分", rev: 1 };
  const activity = {
    id: "q",
    book: "a",
    topic: "导数自测",
    kind: "polynomial",
    attempts: 0,
    streak: 0,
    step: "ready",
  };
  const app = await open("./App.tsx", {
    width: 1440,
    height: 900,
    clock: {},
    network: {
      ["POST " + endpoint + "status"]: { body: { demo: true, model: null } },
      ["POST " + endpoint + "list"]: { body: [book] },
      ["POST " + endpoint + "snapshot"]: {
        body: {
          books: [book],
          items: [],
          drafts: [],
          plan: [activity],
          progress: { attempts: 0, earned: 0, possible: 0 },
          cursor: "0",
        },
      },
      ["POST " + endpoint + "query"]: { body: { prompt: "求导数", exercise: { kind: "polynomial" } } },
    },
  });
  await app.waitFor("导数自测");
  await app.press("导数自测");
  await app.waitFor("求导数");
  expect(app.texts()).toContain("演算草稿");
  expect(app.texts().includes("新建对话")).toBe(false);
  expect(app.texts().includes("添加资料")).toBe(false);
  await app.press("提交答案");
  await app.waitFor("请填写有效的数字答案");
  await app.press("退出练习");
  await app.waitFor("新建对话");
});

function savedReaderFixture(pdfFails = false) {
  const book = { id: "a", book: "a", title: "预存笔记本", kind: "book", rev: 1 };
  const file = { id: "f", book: "a", title: "paper.pdf", kind: "file", rev: 2 };
  const note = { id: "n", book: "a", title: "已存笔记", kind: "note", rev: 3 };
  const layout = { note: note.id, pdf: { id: file.id, rev: file.rev, page: 1, whole_page: true }, split: 0.62 };
  const requests: unknown[] = [];
  const pages: unknown[] = [];
  const launch = () => open("./App.tsx", {
    width: 1440,
    height: 900,
    clock: {},
    network: {
      ["POST " + endpoint + "status"]: { body: { session: "current", demo: false, model: null } },
      ["POST " + endpoint + "changes"]: { open: true },
      ["POST " + endpoint + "checkpoint"]: { body: [] },
      ["POST " + endpoint + "layout"]: ({ body }) => {
        const req = JSON.parse(body!);
        requests.push(req);
        if (req.op === "get") return { body: { book: book.id, generation: 7, layout } };
        return { status: 409 }; // Another app window saved a newer generation.
      },
      ["POST " + endpoint + "snapshot"]: ({ body }) => ({
        body: {
          cursor: "0",
          books: [book],
          items: JSON.parse(body!).book ? [file, note] : null,
          drafts: [],
          plan: [],
          progress: { attempts: 0, earned: 0, possible: 0 },
        },
      }),
      ["POST " + endpoint + "query"]: ({ body }) => {
        const req = JSON.parse(body!);
        const d = req.id === file.id ? file : note;
        return { body: req.op === "links" ? [] : { ...d, content: { kind: d.kind, text: "已保存正文" } } };
      },
      ["POST " + endpoint + "page"]: ({ body }) => {
        const req = JSON.parse(body!);
        pages.push(req);
        if (pdfFails) return { status: 409 };
        return {
          body: { index: req.index, pages: 3, width: 612, height: 792, rotation: 0, words: [], src: "" },
        };
      },
    },
  });
  return { launch, requests, pages, layout };
}

test("reload a saved split and don't overwrite a newer layout from another window", async () => {
  const { launch, requests, pages, layout } = savedReaderFixture();
  const app = await launch();
  await app.waitFor("结束分屏");
  await app.waitFor("2 / 3");
  expect(app.texts()).toContain("已存笔记");
  expect(pages).toEqual([{ id: "f", index: 1 }]);
  expect(requests).toEqual([{ op: "get", window: "main" }]);

  await app.press("适宽");
  await app.waitFor("阅读位置已在另一窗口改变。重新打开笔记本后可继续记录。");
  await app.press("结束分屏");
  await app.waitFor("引用 0");
  expect(requests).toEqual([
    { op: "get", window: "main" },
    {
      op: "save",
      window: "main",
      book: "a",
      expected: 7,
      layout: { ...layout, pdf: { ...layout.pdf, whole_page: false } },
    },
  ]);
});

test("a saved PDF that cannot render leaves the note open without changing the profile", async () => {
  const { launch, requests, pages } = savedReaderFixture(true);
  const app = await launch();
  await app.waitFor("未能恢复 PDF，已打开笔记。");
  expect(app.texts()).toContain("已存笔记");
  expect(app.texts().includes("结束分屏")).toBe(false);
  expect(pages).toEqual([{ id: "f", index: 1 }]);
  expect(requests).toEqual([{ op: "get", window: "main" }]);
});
