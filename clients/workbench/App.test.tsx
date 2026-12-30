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
  expect(app.texts()).toContain("求导（恢复副本）.md");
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
        return { body: req.op === "links" || req.op === "history" ? [] : { ...d, content: { kind: d.kind, text: "原笔记" } } };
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
  await app.press("历史");
  await app.waitFor("还没有可比较的旧版本。");
  expect(app.texts()).toContain("paper.pdf");
  expect(app.texts()).toContain("1 / 2");
  await app.press("返回笔记");
  await app.waitFor("结束分屏");
  await app.press("结束分屏");
  await app.waitFor("引用 0");
  expect(app.texts()).toContain("推导笔记.md");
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

function savedReaderFixture(pdfFails = false, withTabs = false, extraCount = 0,
  zoomFixture?: { percent: number; writable?: boolean; position?: { x_ppm: number; y_ppm: number };
    delayRestore?: number; citation?: boolean }) {
  const book = { id: "a", book: "a", title: "预存笔记本", kind: "book", rev: 1 };
  const file = { id: "f", book: "a", title: "paper.pdf", kind: "file", rev: 2 };
  const note = { id: "n", book: "a", title: "已存笔记", kind: "note", rev: 3 };
  const other = { ...note, id: "next", title: "另一篇笔记" };
  const extra = Array.from({ length: extraCount }, (_, i) => ({
    ...note, id: "extra" + i, title: "分屏笔记 " + i,
  }));
  const layout = { note: note.id as string | null,
    pdf: { id: file.id, rev: file.rev, page: 1, whole_page: true,
      ...(zoomFixture ? { zoom_percent: zoomFixture.percent, scroll_position: zoomFixture.position } : {}) }, split: 0.62,
    ...(withTabs ? { tabs: [other.id, ...extra.map((d) => d.id), note.id] } : {}) };
  let profile = layout, generation = 7;
  const citation = {
    link: "abc", note: note.id, source: file.id, noteTitle: note.title,
    sourceTitle: file.title, active: true, page: 1, quote: "正文片段",
  };
  const requests: unknown[] = [];
  const pages: unknown[] = [];
  const launch = (width = 1440) => open("./App.tsx", {
    width,
    height: 900,
    clock: {},
    network: {
      ["POST " + endpoint + "status"]: { body: { session: "current", demo: false, model: null } },
      ["POST " + endpoint + "changes"]: { open: true },
      ["POST " + endpoint + "checkpoint"]: { body: [] },
      ["POST " + endpoint + "layout"]: ({ body }) => {
        const req = JSON.parse(body!);
        requests.push(req);
        if (req.op === "get") return { body: { book: book.id, generation, layout: profile } };
        if (zoomFixture?.writable && req.expected === generation) {
          profile = req.layout;
          return { body: { book: book.id, generation: ++generation, layout: profile } };
        }
        return { status: 409 }; // Another app window saved a newer generation.
      },
      ["POST " + endpoint + "snapshot"]: ({ body }) => ({
        body: {
          cursor: "0",
          books: [book],
          items: JSON.parse(body!).book ? [file, note, ...(withTabs ? [other, ...extra] : [])] : null,
          drafts: [],
          plan: [],
          progress: { attempts: 0, earned: 0, possible: 0 },
        },
      }),
      ["POST " + endpoint + "query"]: ({ body }) => {
        const req = JSON.parse(body!);
        const d = req.id === file.id ? file : req.id === other.id ? other : extra.find((x) => x.id === req.id) ?? note;
        if (req.op === "links") return { body: zoomFixture?.citation && d.id === note.id ? [citation] : [] };
        if (req.op === "resolve" && zoomFixture?.citation) return { body: {
          page_index: 1, quote: "正文片段", rects: [{ left: 15, top: 752, right: 50, bottom: 732 }],
        } };
        const text = zoomFixture?.citation && d.id === note.id
          ? "正文\n\n[PDF · p. 2](./f.pdf#page=2) <!-- gewu:abc -->" : "已保存正文";
        return { body: { ...d, content: { kind: d.kind, text } } };
      },
      ["POST " + endpoint + "page"]: ({ body }) => {
        const req = JSON.parse(body!);
        pages.push(req);
        if (pdfFails) return { status: 409 };
        return {
          ...(req.restore && zoomFixture?.delayRestore ? { delay: zoomFixture.delayRestore } : {}),
          body: { index: req.restore ? Math.min(req.index, 2) : req.index,
            pages: 3, width: 612, height: 792, x: 0, y: 0, rotation: 0, words: [], src: "" },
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
  expect(app.texts()).toContain("已存笔记.md");
  expect(pages).toEqual([{ id: "f", index: 1, restore: { book: "a", rev: 2 } }]);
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
  expect(app.texts()).toContain("已存笔记.md");
  expect(app.texts().includes("结束分屏")).toBe(false);
  expect(pages).toEqual([{ id: "f", index: 1, restore: { book: "a", rev: 2 } }]);
  expect(requests).toEqual([{ op: "get", window: "main" }]);
});

test("single PDF resumes at the actual last page without writing the profile", async () => {
  const { launch, requests, pages, layout } = savedReaderFixture();
  layout.note = null;
  layout.pdf.page = 99;
  const app = await launch();
  await app.waitFor("3 / 3");
  expect(pages).toEqual([{ id: "f", index: 99, restore: { book: "a", rev: 2 } }]);
  expect(requests).toEqual([{ op: "get", window: "main" }]);
});

test("a newer PDF revision cannot receive a stale reading position", async () => {
  const { launch, requests, pages, layout } = savedReaderFixture(false, false, 0, {
    percent: 170, position: { x_ppm: 0, y_ppm: 480000 },
  });
  layout.pdf.rev--;
  const app = await launch();
  await app.waitFor("未能恢复 PDF，已打开笔记。");
  expect(pages).toEqual([]);
  expect(app.count("适宽 170%")).toBe(0);
  expect(requests).toEqual([{ op: "get", window: "main" }]);
});

test("explicit PDF zoom resumes per saved layout and switching back to fit removes the override", async () => {
  const { launch, requests, pages, layout } = savedReaderFixture(false, false, 0, { percent: 175, writable: true });
  const app = await launch();
  await app.waitFor("结束分屏");
  await app.waitFor("适宽 175%");
  expect(pages).toEqual([{ id: "f", index: 1, restore: { book: "a", rev: 2 } }]);
  expect(requests).toEqual([{ op: "get", window: "main" }]);
  await app.press("role:button[放大 PDF]");
  await app.waitFor("适宽 200%");
  expect(requests[1]).toEqual({
    op: "save", book: "a", window: "main", expected: 7,
    layout: { ...layout, pdf: { ...layout.pdf, zoom_percent: 200 } },
  });
  const reopened = await launch();
  await reopened.waitFor("适宽 200%");
  await reopened.press("适宽 200%");
  await reopened.waitFor("整页");
  expect(requests[3]).toEqual({
    op: "save", book: "a", window: "main", expected: 8,
    layout: { ...layout, pdf: { id: "f", rev: 2, page: 1, whole_page: false } },
  });
});

test("explicit PDF zoom clamps without rewriting a restored single reader, and rejects stale revisions", async () => {
  const single = savedReaderFixture(false, false, 0, { percent: 990, writable: true });
  single.layout.note = null;
  const app = await single.launch();
  await app.waitFor("适宽 400%");
  await app.press("role:button[放大 PDF]");
  expect(single.requests).toEqual([{ op: "get", window: "main" }]);
  await app.press("role:button[缩小 PDF]");
  await app.waitFor("适宽 375%");
  const stale = savedReaderFixture(false, false, 0, { percent: 220 });
  stale.layout.pdf.rev--;
  const outdated = await stale.launch();
  await outdated.waitFor("未能恢复 PDF，已打开笔记。");
  expect(outdated.count("适宽 220%")).toBe(0);
  expect(stale.pages).toEqual([]);
  expect(stale.requests).toEqual([{ op: "get", window: "main" }]);
});

test("actual PDF Scroll restores the same page point at a new width and clears it on page turn", async () => {
  const fixture = savedReaderFixture(false, false, 0, {
    percent: 100, writable: true, position: { x_ppm: 0, y_ppm: 280000 },
  });
  fixture.layout.note = null;
  const before = await fixture.launch(1300);
  await before.waitFor("适宽 100%");
  await before.clock!.runFor(300);
  expect(fixture.requests).toEqual([{ op: "get", window: "main" }]);
  await before.scroll("id:pdf-scroll", 90);
  await before.clock!.runFor(250);
  const afterScroll = fixture.requests[1] as { layout: { pdf: { scroll_position: { y_ppm: number } } } };
  const baseline = before.layout("id:pdf-page")!.height;
  const firstPosition = afterScroll.layout.pdf.scroll_position.y_ppm;
  expect(Math.abs(firstPosition - (280000 + 90000000 / baseline))).toBeLessThan(1800);
  const reopened = await fixture.launch(1440);
  await reopened.waitFor("适宽 100%");
  await reopened.clock!.runFor(300);
  expect(fixture.requests).toHaveLength(3);
  await reopened.scroll("id:pdf-scroll", 90);
  await reopened.clock!.runFor(250);
  const afterRestart = fixture.requests[3] as typeof afterScroll;
  const reopenedHeight = reopened.layout("id:pdf-page")!.height;
  expect(reopenedHeight).toBeGreaterThan(baseline);
  expect(Math.abs(afterRestart.layout.pdf.scroll_position.y_ppm -
     (firstPosition + 90000000 / reopenedHeight))).toBeLessThan(1800);
  await reopened.press("下一页");
  await reopened.waitFor("3 / 3");
  const pageTurn = fixture.requests[4] as { layout: { pdf: { page: number; scroll_position?: object } } };
  expect(pageTurn.layout.pdf.page).toBe(2);
  expect(pageTurn.layout.pdf.scroll_position).toBe(undefined);
});

test("startup blocks tab navigation until its delayed PDF restore has settled", async () => {
  const fixture = savedReaderFixture(false, true, 0, {
    percent: 250, writable: true, position: { x_ppm: 0, y_ppm: 800000 }, delayRestore: 700,
  });
  const app = await fixture.launch();
  await app.waitFor("另一篇笔记");
  expect(fixture.pages).toEqual([{ id: "f", index: 1, restore: { book: "a", rev: 2 } }]);
  await app.press("label:切换：另一篇笔记");
  await app.waitFor("操作中，请稍候");
  expect(fixture.requests).toHaveLength(1);
  await app.clock!.runFor(800);
  await app.waitFor("结束分屏");
  await app.press("label:切换：另一篇笔记");
  const save = fixture.requests[1] as { layout: { note: string; pdf: { scroll_position: { y_ppm: number } } } };
  expect(save.layout.note).toBe("next");
  expect(save.layout.pdf.scroll_position.y_ppm).toBe(800000);
});

test("citation landing survives initial resize, then manual movement wins without losing repeat jumps", async () => {
  const fixture = savedReaderFixture(false, true, 0, {
    percent: 100, writable: true, citation: true, position: { x_ppm: 0, y_ppm: 420000 },
  });
  const app = await fixture.launch(1440);
  type Save = { op: string; layout?: { pdf?: { scroll_position?: { y_ppm: number } } } };
  const lastSave = () => (fixture.requests as Save[]).filter(req => req.op === "save")
    .at(-1)?.layout?.pdf?.scroll_position?.y_ppm;
  await app.waitFor("结束分屏");
  await app.clock!.runFor(300);
  await app.press("预览");
  await app.waitFor("返回原文 · 第 2 页");
  await app.press("返回原文 · 第 2 页");
  await app.clock!.runFor(250);
  // A measured-width update before the user moves still keeps the citation,
  // rather than restoring the older manual origin at 42% of this page.
  await app.setViewport(1500, 900);
  await app.clock!.runFor(250);
  await app.scroll("id:pdf-scroll", 160);
  await app.clock!.runFor(250);
  const prior = lastSave()!;
  expect(prior).toBeGreaterThan(110000);
  expect(prior).toBeLessThan(200000);
  // After deliberate scrolling the same persistent highlight can be rendered
  // as often as needed without being treated as another navigation request.
  await app.setViewport(1580, 900);
  await app.clock!.runFor(250);
  await app.scroll("id:pdf-scroll", 30);
  await app.clock!.runFor(250);
  const expected = prior + 30e6 / app.layout("id:pdf-page")!.height;
  expect(Math.abs(lastSave()! - expected)).toBeLessThan(2500);
  // The exact same link is still an explicit new navigation when pressed again.
  await app.press("返回原文 · 第 2 页");
  await app.clock!.runFor(250);
  await app.scroll("id:pdf-scroll", 30);
  await app.clock!.runFor(250);
  expect(lastSave()!).toBeGreaterThan(10000);
  expect(lastSave()!).toBeLessThan(70000);
});

test("append distinct PDF references without leaving the Markdown editor", async () => {
  const book = { id: "a", book: "a", title: "微积分", kind: "book", rev: 1 };
  const file = { id: "aabb", book: "a", title: "paired.pdf", kind: "file", rev: 1 };
  const note = { id: "n", book: "a", title: "我的笔记", kind: "note", rev: 1 };
  let stored = "甲😀乙";
  let draft = "";
  const citations: { link: string; first: number; rev: number }[] = [];
  const resolved: string[] = [];
  const views = () => citations.map(({ link }) => ({
    link, note: note.id, source: file.id, noteTitle: note.title, sourceTitle: file.title,
    active: true, page: 0, quote: "同一句",
  }));
  const document = (d: typeof file | typeof note) => ({
    ...d, content: { kind: d.kind, text: d.id === note.id ? stored : "" },
  });
  const app = await open("./App.tsx", {
    width: 1440,
    height: 900,
    clock: {},
    network: {
      ["POST " + endpoint + "status"]: { body: { demo: true, model: null } },
      ["POST " + endpoint + "list"]: { body: [book] },
      ["POST " + endpoint + "snapshot"]: ({ body }) => {
        const req = JSON.parse(body!);
        return {
          body: {
            cursor: "0", books: [book], items: [file, note], drafts: [], plan: [],
            progress: { attempts: 0, earned: 0, possible: 0 },
            document: req.opened ? document(note) : undefined,
            links: views(),
          },
        };
      },
      ["POST " + endpoint + "query"]: ({ body }) => {
        const req = JSON.parse(body!);
        if (req.op === "links") return { body: req.id === note.id ? views() : [] };
        if (req.op === "resolve") {
          resolved.push(req.link);
          return { body: { page_index: 0, quote: "同一句", rects: [] } };
        }
        return { body: document(req.id === file.id ? file : note) };
      },
      ["POST " + endpoint + "page"]: {
        body: {
          index: 0, pages: 2, width: 612, height: 792, rotation: 0, x: 0, y: 0, src: "", token: "pdf0",
          words: [20, 100].map((top, line) => ({ text: "同一句", left: 10, right: 90, top, bottom: top + 24, line })),
        },
      },
      ["POST " + endpoint + "checkpoint"]: ({ body }) => {
        const req = JSON.parse(body!);
        if (req.op === "put") {
          draft = req.text;
          return { body: { generation: req.generation } };
        }
        if (req.op === "publish") {
          stored = draft;
          return { body: { ...note, rev: ++note.rev } };
        }
        return { body: [] };
      },
      ["POST " + endpoint + "cite"]: ({ body }) => {
        const req = JSON.parse(body!);
        citations.push({ link: req.request, first: req.first, rev: req.rev });
        stored += "\n\n> 同一句\n\n[PDF · p. 1](./aabb.pdf#page=1) <!-- gewu:" + req.request + " -->\n";
        return { body: { rev: ++note.rev } };
      },
    },
  });
  await app.waitFor("paired.pdf");
  await app.press("paired.pdf");
  await app.waitFor("并排写作");
  await app.press("我的笔记");
  await app.waitFor("结束分屏");
  const editor = "id:note-editor";
  const paper = "id:pdf-page";
  const pickWord = async (y: number) => {
    const ratio = app.layout(paper)!.width / 612;
    await app.press(paper, { position: { x: 25 * ratio, y: y * ratio } });
  };
  await app.type(editor, "已改");
  await pickWord(30);
  await app.compose(editor, "xin");
  await app.press("保存并引用");
  await app.waitFor("请先确认正在输入的文字，再插入引用");
  expect(citations).toHaveLength(0);
  await app.compose(editor, "");
  await app.press("保存并引用");
  await app.waitFor("版本 3");
  expect(app.value(editor)).toBe(stored);
  expect(stored.startsWith("甲😀乙已改\n\n> 同一句")).toBe(true);
  await app.keyboard.press("x");
  expect(app.value(editor)).toBe(stored + "x");
  await pickWord(110);
  await app.press("保存并引用");
  await app.waitFor("版本 5");
  expect(app.value(editor)).toBe(stored);
  expect(citations.map(({ first, rev }) => [first, rev])).toEqual([[0, 2], [1, 4]]);
  expect(citations[1].link === citations[0].link).toBe(false);
  expect(resolved).toEqual(citations.map(({ link }) => link));
  await app.press("预览");
  await app.waitFor("返回原文 · 第 1 页");
  await app.press("返回原文 · 第 1 页 >> nth=0");
  expect(resolved).toEqual([citations[0].link, citations[1].link, citations[0].link]);
  await app.waitFor("编辑");
  expect(app.value(editor)).toBe(null);
  expect(app.count("id:focused-note-citation")).toBe(0);
  await app.press("编辑");
  expect(app.value(editor)).toBe(stored);
});

test("offer a separate copy when save observes a concurrent edit before the event feed", async () => {
  const book = { id: "a", book: "a", title: "并发测试", kind: "book", rev: 1 };
  const doc = { id: "n", book: "a", title: "原笔记", kind: "note", rev: 1 };
  const copy = { ...doc, id: "copy", title: "原笔记（恢复副本）" };
  let remoteChanged = false, copied = false, buffer = "";
  const publishes: boolean[] = [];
  const app = await open("./App.tsx", {
    width: 1440,
    height: 900,
    clock: {},
    network: {
      ["POST " + endpoint + "status"]: { body: { demo: true, model: null } },
      ["POST " + endpoint + "list"]: { body: [book] },
      ["POST " + endpoint + "snapshot"]: () => ({
        body: {
          cursor: "0", books: [book], items: copied ? [doc, copy] : [doc],
          drafts: [], plan: [], progress: { attempts: 0, earned: 0, possible: 0 },
        },
      }),
      ["POST " + endpoint + "query"]: ({ body }) => {
        const req = JSON.parse(body!);
        if (req.op === "links") return { body: [] };
        const d = req.id === copy.id ? copy : doc;
        return { body: {
          ...d, rev: remoteChanged && d === doc ? 2 : d.rev, archived: false,
          content: { kind: "note", text: d === copy ? buffer : remoteChanged ? "另一窗口" : "原版" },
        } };
      },
      ["POST " + endpoint + "checkpoint"]: ({ body }) => {
        const req = JSON.parse(body!);
        if (req.op === "put") {
          buffer = req.text;
          return { body: { generation: req.generation } };
        }
        if (req.op === "publish") {
          publishes.push(req.copy);
          if (!req.copy) return { status: 409 };
          copied = true;
          return { body: copy };
        }
        return { body: [] };
      },
    },
  });
  await app.waitFor("原笔记");
  await app.press("原笔记");
  await app.waitFor("版本 1");
  await app.type("id:note-editor", "本地草稿");
  await app.press("保存");
  await app.waitFor("Error: 草稿未发布，请检查版本或重试。");
  expect(app.count("另存副本")).toBe(0);
  remoteChanged = true;
  await app.press("保存");
  await app.waitFor("原文已在其他位置更改。已保留你的编辑，可另存副本。");
  expect(app.value("id:note-editor")).toBe("原版本地草稿");
  expect(publishes).toEqual([false, false]);
  await app.press("另存副本");
  await app.waitFor("原笔记（恢复副本）");
  expect(app.value("id:note-editor")).toBe("原版本地草稿");
  expect(publishes).toEqual([false, false, true]);
});

test("compare history without writing and require fresh confirmation after a concurrent edit", async () => {
  const book = { id: "a", book: "a", title: "数学", kind: "book", rev: 1 };
  let rev = 2;
  const bodies: Record<number, string> = { 1: "原文", 2: "第二版" };
  const doc = () => ({ id: "n", book: book.id, title: "导数笔记", kind: "note", rev });
  const record = (version = rev) => ({
    ...doc(), archived: false, rev: version, content: { kind: "note", text: bodies[version] },
  });
  const writes: unknown[] = [];
  const app = await open("./App.tsx", {
    width: 1440, height: 900, clock: {},
    network: {
      ["POST " + endpoint + "status"]: { body: { demo: true, model: null } },
      ["POST " + endpoint + "list"]: { body: [book] },
      ["POST " + endpoint + "snapshot"]: () => ({
        body: { cursor: "0", books: [book], items: [doc()], drafts: [], plan: [],
          progress: { attempts: 0, earned: 0, possible: 0 }, document: record() },
      }),
      ["POST " + endpoint + "query"]: ({ body }) => {
        const q = JSON.parse(body!);
        if (q.op === "links") return { body: [] };
        if (q.op === "history") return { body: [2, 1].map((r) => ({ rev: r, created: null })) };
        return { body: record(q.version) };
      },
      ["POST " + endpoint + "run"]: ({ body }) => {
        const { command: { change } } = JSON.parse(body!);
        writes.push(change);
        if (rev !== change.rev) return { status: 409 };
        bodies[++rev] = bodies[change.version];
        return { body: { id: "n", rev } };
      },
    },
  });
  await app.waitFor("导数笔记");
  await app.press("导数笔记");
  await app.waitFor("版本 2");
  await app.press("历史");
  await app.waitFor("比较版本 1");
  await app.press("比较版本 1");
  await app.waitFor("历史正文 · 版本 1");
  expect(app.value("id:history-current")).toBe("第二版");
  expect(app.value("id:history-previous")).toBe("原文");
  await app.press("恢复此正文");
  await app.waitFor("确认恢复正文");
  expect(writes).toEqual([]);
  await app.press("取消恢复");
  expect(app.count("确认恢复正文")).toBe(0);
  await app.press("恢复此正文");
  rev = 3;
  bodies[3] = "其他窗口刚保存的正文";
  await app.press("确认恢复正文");
  await app.waitFor("Error: 当前笔记已有新版本，未恢复；请重新比较。");
  expect(app.count("确认恢复正文")).toBe(0);
  await app.press("比较版本 1");
  await app.waitFor("比较基准 · 版本 3");
  expect(app.value("id:history-current")).toBe("其他窗口刚保存的正文");
  await app.press("恢复此正文");
  await app.press("确认恢复正文");
  await app.waitFor("版本 4");
  expect(app.value("id:note-editor")).toBe("原文");
  expect(writes).toEqual([
    { op: "restore_note", id: "n", rev: 2, version: 1 },
    { op: "restore_note", id: "n", rev: 3, version: 1 },
  ]);
  await app.type("id:note-editor", "草稿");
  await app.press("历史");
  await app.waitFor("请先保存或放弃编辑");
  expect(app.value("id:note-editor")).toBe("原文草稿");
});

test("a twelve-tab strip reveals the last tab and reorders without replacing a dirty editor", async () => {
  const { launch, pages, requests, layout } = savedReaderFixture(false, true, 10);
  const app = await launch();
  await app.waitFor("2 / 3");
  const active = "label:切换：已存笔记";
  await app.waitFor(active);
  expect(app.layout(active)!.clipped).toBe(false);
  expect(app.layout("label:切换：另一篇笔记")!.clipped).toBe(true);
  expect(app.layout(active)!.y).toBe(app.layout("label:切换：另一篇笔记")!.y);
  await app.type("id:note-editor", "保留草稿");
  expect(app.enabled("label:右移标签")).toBe(false); // already at the right edge
  expect(app.enabled("label:左移标签")).toBe(true);
  expect(requests.length).toBe(1);
  await app.press("label:左移标签");
  await app.waitFor("阅读位置已在另一窗口改变。重新打开笔记本后可继续记录。");
  const reordered = [...layout.tabs!.slice(0, -2), "n", "extra9"];
  expect(requests).toEqual([
    { op: "get", window: "main" },
    { op: "save", window: "main", book: "a", expected: 7, layout: { ...layout, tabs: reordered } },
  ]);
  expect(app.value("id:note-editor")).toBe("已保存正文保留草稿");
  expect(pages).toEqual([{ id: "f", index: 1, restore: { book: "a", rev: 2 } }]);
  await app.press("label:关闭标签：已存笔记");
  await app.waitFor("请先保存或放弃编辑");
  expect(app.value("id:note-editor")).toBe("已保存正文保留草稿");
});

test("closing the last active tab in a six-tab legacy layout opens its nearest neighbour", async () => {
  const { launch, requests, layout } = savedReaderFixture(false, true, 4);
  const app = await launch();
  await app.waitFor("2 / 3");
  await app.press("label:关闭标签：已存笔记");
  await app.waitFor("阅读位置已在另一窗口改变。重新打开笔记本后可继续记录。");
  expect(requests).toEqual([
    { op: "get", window: "main" },
    { op: "save", window: "main", book: "a", expected: 7,
      layout: { ...layout, note: "extra3", tabs: layout.tabs!.slice(0, -1) } },
  ]);
  expect(app.texts()).toContain("2 / 3");
  expect(app.layout("label:切换：分屏笔记 3")!.clipped).toBe(false);
});

test("restore saved tabs and keep the PDF page and dirty draft when switching", async () => {
  const { launch, pages, requests, layout } = savedReaderFixture(false, true);
  const app = await launch();
  await app.waitFor("label:切换：已存笔记");
  await app.waitFor("2 / 3");
  await app.press("label:切换：另一篇笔记");
  await app.waitFor("另一篇笔记.md");
  await app.waitFor("阅读位置已在另一窗口改变。重新打开笔记本后可继续记录。");
  expect(app.texts()).toContain("2 / 3");
  expect(pages).toEqual([{ id: "f", index: 1, restore: { book: "a", rev: 2 } }]);
  expect(requests).toEqual([
    { op: "get", window: "main" },
    { op: "save", window: "main", book: "a", expected: 7, layout: { ...layout, note: "next" } },
  ]);
  await app.type("id:note-editor", "保留草稿");
  await app.press("label:切换：已存笔记");
  await app.waitFor("请先保存或放弃编辑");
  expect(app.value("id:note-editor")).toBe("已保存正文保留草稿");
  expect(app.texts()).toContain("另一篇笔记.md");
  expect(requests.length).toBe(2);
});
