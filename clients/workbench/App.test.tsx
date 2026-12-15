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
      ["POST " + endpoint + "query"]: ({ body }) => ({
        body: String(body).includes("schedule") ? [] : { attempts: 0, earned: 0, possible: 0 },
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
