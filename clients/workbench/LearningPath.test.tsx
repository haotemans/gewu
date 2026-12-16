import { expect, open, test } from "nsh/test";
import { endpoint } from "./sdk";

test("offline learning path rechecks an outdated recommendation and resumes at the next exercise", async () => {
  const book = { id: "b", book: "b", kind: "book", title: "数学", rev: 1 };
  const base = { id: "base", book: book.id, topic: "基础", kind: "fill", attempts: 0, streak: 0, step: "practice" };
  const goal = { ...base, id: "goal", topic: "进阶" };
  let stage = 0;
  const requests: string[] = [];
  const writes: string[] = [];
  const app = await open("./App.tsx", {
    width: 1440, height: 900, clock: {},
    network: {
      ["POST " + endpoint + "status"]: { body: { demo: true, model: null } },
      ["POST " + endpoint + "list"]: { body: [book] },
      ["POST " + endpoint + "snapshot"]: { body: {
        books: [book], cursor: "0", items: [], drafts: [], plan: [base, goal],
        progress: { attempts: 0, earned: 0, possible: 0 },
      } },
      ["POST " + endpoint + "query"]: ({ body }) => {
        const request = JSON.parse(body!);
        requests.push(request.op + ":" + (request.goal || request.id));
        if (request.op === "learning_path") {
          expect(request.book).toBe("b");
          return { body: {
            book: "b", goal: "进阶", ready: false,
            next: stage === 2 ? { activity: "goal", topic: "进阶", reason: "diagnose" }
              : { activity: "base", topic: "基础", reason: stage === 0 ? "diagnose" : "retry" },
            steps: [{ topic: "进阶", blocked_by: stage === 2 ? [] : ["基础"], reason: "diagnose", attempts: 0 }],
          } };
        }
        return { body: { prompt: request.id === "base" ? "基础题面" : "进阶题面", exercise: { kind: "fill" } } };
      },
      ["POST " + endpoint + "run"]: ({ body }) => {
        const { command } = JSON.parse(body!);
        writes.push(command.activity);
        stage = 2;
        return { body: { correct: true, explanation: "正确解释", answer: "x" } };
      },
    },
  });
  await app.waitFor("学习计划");
  await app.press("学习计划");
  await app.press("目标：进阶");
  await app.waitFor("基础 · 先做一次诊断");
  stage = 1;
  await app.press("开始推荐练习");
  await app.waitFor("Error: 推荐已更新，请核对后再开始");
  expect(requests).toEqual(["learning_path:进阶", "learning_path:进阶"]);
  await app.press("开始推荐练习");
  await app.waitFor("基础题面");
  await app.type("填写答案", "x");
  await app.press("提交答案");
  await app.waitFor("正确解释");
  await app.press("完成");
  await app.waitFor("进阶 · 先做一次诊断");
  await app.press("开始推荐练习");
  await app.waitFor("进阶题面");
  expect(writes).toEqual(["base"]);
});
