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
  await app.press("格物");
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
