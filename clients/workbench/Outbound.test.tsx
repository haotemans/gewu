import { expect, open, test } from "nsh/test";
import { endpoint } from "./sdk";

test("practice shows the actual destination and confirms only the original preview once", async () => {
  const book = { id: "a", book: "a", title: "数学", kind: "book", rev: 1 };
  const note = { id: "n", book: "a", title: "极限", kind: "note", rev: 2 };
  const sent: string[] = [];
  const app = await open("./App.tsx", {
    width: 1440,
    height: 900,
    clock: {},
    network: {
      ["POST " + endpoint + "status"]: { body: { session: "workbench", demo: false, model: "fixture" } },
      ["POST " + endpoint + "changes"]: { open: true },
      ["POST " + endpoint + "checkpoint"]: { body: [] },
      ["POST " + endpoint + "layout"]: { body: { book: null, generation: 0, layout: null } },
      ["POST " + endpoint + "snapshot"]: ({ body }) => ({
        body: {
          cursor: "0", books: [book], items: JSON.parse(body!).book ? [note] : null,
          drafts: [], plan: [], progress: { attempts: 0, earned: 0, possible: 0 },
        },
      }),
      ["POST " + endpoint + "preview"]: ({ body }) => ({
        body: {
          request: "once", provider: "deepseek", model: "fixture",
          endpoint: "https://api.deepseek.com/chat/completions", expires: 1800000000,
          payload: { instruction: JSON.parse(body!).prompt, topic: "极限", note: "核实原文",
            progress: { attempts: 4, earned: 2, streak: 0, due: 1750000000, book: "a" } },
        },
      }),
      ["POST " + endpoint + "ask"]: ({ body }) => {
        sent.push(body!);
        return { body: { id: "quiz" } };
      },
    },
  });
  await app.waitFor("数学");
  await app.press("数学");
  await app.waitFor("基于首篇已选笔记出题");
  await app.press("基于首篇已选笔记出题");
  await app.waitFor("确认发送至 fixture");
  const preview = app.texts().join("\n");
  expect(preview.includes("api.deepseek.com/chat/completions")).toBe(true);
  expect(preview.includes("作答 4 次")).toBe(true);
  expect(preview.includes("核实原文")).toBe(true);
  expect(sent.length).toBe(0);
  await app.press("选择全部资料");
  await app.press("确认发送至 fixture");
  expect(sent.length).toBe(0);
  await app.press("选择全部资料");
  await app.press("基于首篇已选笔记出题");
  await app.waitFor("确认发送至 fixture");
  await app.press("确认发送至 fixture");
  expect(sent.length).toBe(1);
  expect(sent[0]).toBe(JSON.stringify({ allow_cloud: true, request: "once" }));
});
