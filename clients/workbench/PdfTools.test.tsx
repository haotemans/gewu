import { expect, open, test } from "nsh/test";
import { endpoint } from "./sdk";

const component = "PDF 组件不可用。请安装可运行的 Poppler 命令工具，再重启格物。";
const book = { id: "b", book: "b", kind: "book", title: "离线笔记本", rev: 1 };
const note = { id: "n", book: "b", kind: "note", title: "课程笔记", rev: 2 };
const file = { id: "p", book: "b", kind: "file", title: "课程资料.pdf", rev: 1 };

async function launch(status: 409 | 412 | 424, { text = "", restore = false } = {}) {
  const layouts: unknown[] = [], pages: unknown[] = [];
  let indexReads = 0;
  const app = await open("./App.tsx", {
    width: 1440, height: 900, clock: {},
    network: {
      ["POST " + endpoint + "status"]: { body: { demo: true, model: null, session: "fixture" } },
      ["POST " + endpoint + "list"]: { body: [book] },
      ["POST " + endpoint + "changes"]: { open: true },
      ["POST " + endpoint + "checkpoint"]: { body: [] },
      ["POST " + endpoint + "layout"]: ({ body }) => {
        layouts.push(JSON.parse(body!));
        return { body: {
          book: book.id, generation: 3, layout: restore ? {
            note: note.id, pdf: { id: file.id, rev: file.rev, page: 4, whole_page: false }, split: 0.7,
          } : null,
        } };
      },
      ["POST " + endpoint + "snapshot"]: { body: {
        books: [book], cursor: "0", items: [note, file], drafts: [], plan: [],
        progress: { attempts: 0, earned: 0, possible: 0 },
      } },
      ["POST " + endpoint + "page"]: ({ body }) => {
        pages.push(JSON.parse(body!));
        return { status };
      },
      ["POST " + endpoint + "query"]: ({ body }) => {
        const q = JSON.parse(body!);
        switch (q.op) {
          case "links": return { body: [] };
          case "get": return q.id === file.id ? { body: { ...file, content: { kind: "file" } } } :
            { body: { ...note, content: { kind: "note", text: "本地正文照常可读" } } };
          case "parts":
            indexReads++;
            return { body: text ? [{ part: 0, label: "第 1 页", text }] : [] };
          default: return { status: 409 };
        }
      },
    },
  });
  return { app, layouts, pages, indexReads: () => indexReads };
}

test("missing PDF tools show existing indexed text without implying a render", async () => {
  const { app, pages, indexReads } = await launch(424, { text: "早先索引的原文" });
  await app.press("课程资料.pdf");
  await app.waitFor(component + " 已显示原有索引文本。");
  await app.waitFor("早先索引的原文");
  expect(pages).toEqual([{ id: "p", index: 0 }]);
  expect(indexReads()).toBe(1);
  expect(app.count("id:pdf-page")).toBe(0);
});

test("unindexed original with missing PDF tools is not described as a text preview", async () => {
  const { app } = await launch(424);
  await app.press("课程资料.pdf");
  await app.waitFor(component);
  await app.waitFor("已保留原件，暂无可预览的文本。");
  expect(app.texts().includes(component + " 已显示原有索引文本。")).toBe(false);
  await app.press("课程笔记");
  await app.waitFor("本地正文照常可读");
});

test("saved PDF with missing tools leaves the note and persisted reading position intact", async () => {
  const { app, pages, layouts, indexReads } = await launch(424, { restore: true });
  await app.waitFor(component + " 已打开笔记。");
  await app.waitFor("本地正文照常可读");
  expect(pages).toEqual([{ id: "p", index: 4, restore: { book: "b", rev: 1 } }]);
  expect(layouts).toEqual([{ op: "get", window: "main" }]);
  expect(indexReads()).toBe(0);
  expect(app.count("id:pdf-page")).toBe(0);
});

test("a broken PDF and an expired session remain different from missing tools", async () => {
  const broken = await launch(409);
  await broken.app.press("课程资料.pdf");
  await broken.app.waitFor("无法打开 PDF 原页，请检查原件。");
  expect(broken.app.texts().includes(component)).toBe(false);
  const expired = await launch(412);
  await expired.app.press("课程资料.pdf");
  await expired.app.waitFor("Error: 服务已重启，请先保留编辑内容，再重新打开工作台");
  expect(expired.indexReads()).toBe(0);
  expect(expired.app.texts().includes(component)).toBe(false);
});
