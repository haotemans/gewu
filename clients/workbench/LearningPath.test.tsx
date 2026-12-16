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
        if (request.op === "learning_goal")
          return { body: { book: "b", goal: null, revision: null } };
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

test("plan resumes the notebook goal, previews alternatives and only commits explicit edits", async () => {
  const book = { id: "b", book: "b", kind: "book", title: "数学", rev: 1 };
  const topic = { book: "b", kind: "fill", attempts: 0, streak: 0, step: "practice" };
  const plan = ["极限", "积分"].map((name) => ({ ...topic, id: name, topic: name }));
  const writes: string[] = [];
  const saved: { book: string; goal: string | null; revision: string } = { book: "b", goal: "极限", revision: "r1" };
  const app = await open("./App.tsx", {
    width: 1440, height: 900, clock: {},
    network: {
      ["POST " + endpoint + "status"]: { body: { demo: true, model: null } },
      ["POST " + endpoint + "list"]: { body: [book] },
      ["POST " + endpoint + "snapshot"]: { body: {
        books: [book], cursor: "0", items: [], drafts: [], plan,
        progress: { attempts: 0, earned: 0, possible: 0 },
      } },
      ["POST " + endpoint + "query"]: ({ body }) => {
        const q = JSON.parse(body!);
        expect(q.book).toBe(book.id);
        if (q.op === "learning_goal") return { body: { ...saved } };
        expect(q.op).toBe("learning_path");
        return { body: {
          book: "b", goal: q.goal, ready: false, steps: [],
          next: { activity: q.goal, topic: q.goal, reason: "diagnose" },
        } };
      },
      ["POST " + endpoint + "run"]: ({ body }) => {
        const { command } = JSON.parse(body!);
        expect(command.book).toBe("b");
        writes.push(command.op + ":" + command.expected);
        if (command.expected !== saved.revision) return { status: 409 };
        saved.revision = "r" + (writes.length + 1);
        saved.goal = command.goal ?? null;
        return { body: { book: saved.book, revision: saved.revision } };
      },
    },
  });
  await app.waitFor("学习计划");
  await app.press("学习计划");
  await app.waitFor("极限 · 先做一次诊断");
  await app.press("目标：积分");
  await app.waitFor("设为学习目标");
  expect(writes).toEqual([]);
  await app.press("设为学习目标");
  await app.waitFor("已保存：积分");
  await app.waitFor("积分 · 先做一次诊断");
  saved.revision = "remote";
  saved.goal = "极限";
  await app.press("清除目标");
  await app.waitFor("已保存：极限");
  await app.waitFor("极限 · 先做一次诊断");
  expect(writes).toEqual(["set_learning_goal:r1", "clear_learning_goal:r2"]);
  await app.press("清除目标");
  await app.waitFor("目标：极限");
  expect(writes).toEqual(["set_learning_goal:r1", "clear_learning_goal:r2", "clear_learning_goal:remote"]);
  expect(saved.goal).toBe(null);
});

test("course history restores only on an explicit action and refreshes after a stale revision", async () => {
  const book = { id: "b", book: "b", kind: "book", title: "数学", rev: 1 };
  const plan = ["极限", "积分"].map((topic) => ({
    book: "b", id: topic, topic, kind: "fill", attempts: 0, streak: 0, step: "practice",
  }));
  const saved = { book: "b", goal: "积分", revision: "r2" };
  const writes: string[] = [];
  const app = await open("./App.tsx", {
    width: 1440, height: 900, clock: {},
    network: {
      ["POST " + endpoint + "status"]: { body: { demo: true, model: null } },
      ["POST " + endpoint + "list"]: { body: [book] },
      ["POST " + endpoint + "snapshot"]: { body: {
        books: [book], cursor: "0", items: [], drafts: [], plan,
        progress: { attempts: 0, earned: 0, possible: 0 },
      } },
      ["POST " + endpoint + "query"]: ({ body }) => {
        const q = JSON.parse(body!);
        expect(q.book).toBe("b");
        if (q.op === "learning_goal") return { body: { ...saved } };
        if (q.op === "learning_plan_history") return { body: {
          book: "b", items: [{ revision: "r1", goal: "极限", reason: "set" }], before: null,
        } };
        expect(q.op).toBe("learning_path");
        return { body: { book: "b", goal: q.goal, steps: [], ready: true, next: null } };
      },
      ["POST " + endpoint + "run"]: ({ body }) => {
        const { command } = JSON.parse(body!);
        expect(command.op).toBe("restore_learning_plan");
        expect(command.book).toBe("b");
        expect(command.revision).toBe("r1");
        writes.push(command.expected);
        if (command.expected !== saved.revision) return { status: 409 };
        Object.assign(saved, { goal: "极限", revision: "r4" });
        return { body: { book: "b", revision: "r4" } };
      },
    },
  });
  await app.waitFor("学习计划");
  await app.press("学习计划");
  await app.waitFor("已保存：积分");
  await app.press("目标历史");
  await app.waitFor("恢复：极限");
  expect(writes).toEqual([]);
  saved.revision = "r3";
  await app.press("恢复：极限");
  await app.waitFor("Error: 操作未完成，请检查资料版本和输入内容");
  expect(writes).toEqual(["r2"]);
  await app.press("恢复：极限");
  await app.waitFor("已保存：极限");
  expect(writes).toEqual(["r2", "r3"]);
});

test("synced wrong questions request material checks without starting local grading", async () => {
  const book = { id: "book", book: "book", kind: "book", title: "数学", rev: 1 };
  let checks = 0;
  let writes = 0;
  const app = await open("./App.tsx", {
    width: 1440, height: 900, clock: {},
    network: {
      ["POST " + endpoint + "status"]: { body: { demo: true, model: null } },
      ["POST " + endpoint + "list"]: { body: [book] },
      ["POST " + endpoint + "snapshot"]: { body: {
        books: [book], cursor: "0", items: [], drafts: [], plan: [],
        progress: { attempts: 1, earned: 0, possible: 1 },
      } },
      ["POST " + endpoint + "query"]: ({ body }) => {
        expect(JSON.parse(body!)).toEqual({ op: "review_continuation", book: "book" });
        checks++;
        return { body: { book: "book", after: null, items: [
          { question: "q", failed_tips: 1, step: "verify_material" },
        ] } };
      },
      ["POST " + endpoint + "run"]: () => {
        writes++;
        return { status: 409 };
      },
    },
  });
  await app.waitFor("错题复习");
  await app.press("错题复习");
  await app.waitFor("核对资料 · 1 题");
  await app.press("重新核对");
  await app.waitFor("核对资料 · 1 题");
  expect(checks).toBe(2);
  expect(writes).toBe(0);
});

test("an adjusted order offers one explicit same-goal restore", async () => {
  const book = { id: "a", book: "a", kind: "book", title: "数学", rev: 1 };
  const saved = { book: "a", goal: "积分", revision: "r3" };
  const writes: unknown[] = [];
  const app = await open("./App.tsx", {
    width: 1440, height: 900, clock: {},
    network: {
      ["POST " + endpoint + "status"]: { body: { demo: true, model: null } },
      ["POST " + endpoint + "list"]: { body: [book] },
      ["POST " + endpoint + "snapshot"]: { body: {
        books: [book], cursor: "0", items: [], drafts: [], plan: [],
        progress: { attempts: 0, earned: 0, possible: 0 },
      } },
      ["POST " + endpoint + "query"]: ({ body }) => {
        const q = JSON.parse(body!);
        if (q.op === "learning_goal") return { body: { ...saved } };
        if (q.op === "learning_plan_history") return { body: {
          book: "a", before: null, items: [
            ...(saved.revision === "r4" ? [{ revision: "r4", reason: "restore", goal: saved.goal }] : []),
            { revision: "r3", reason: "adjustment", goal: saved.goal },
            { revision: "r2", reason: "set", goal: saved.goal },
            { revision: "r1", reason: "set", goal: saved.goal },
          ],
        } };
        return { body: { book: "a", goal: saved.goal, steps: [], ready: true, next: null } };
      },
      ["POST " + endpoint + "run"]: ({ body }) => {
        writes.push(JSON.parse(body!).command);
        saved.revision = "r4";
        return { body: { book: "a", revision: "r4" } };
      },
    },
  });
  await app.waitFor("学习计划");
  await app.press("学习计划");
  await app.waitFor("已保存：积分");
  await app.press("目标历史");
  await app.waitFor("积分 · 已调整顺序 · 当前");
  expect(app.texts().filter((s) => s === "恢复原顺序")).toEqual(["恢复原顺序"]);
  expect(writes).toEqual([]);
  await app.press("恢复原顺序");
  await app.waitFor("积分 · 当前");
  expect(writes).toEqual([{ op: "restore_learning_plan", book: "a", expected: "r3", revision: "r2" }]);
  expect(app.texts().includes("恢复原顺序")).toBe(false);
});
