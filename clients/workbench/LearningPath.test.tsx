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

async function adjustmentApp(compatible = true) {
  const book = { id: "b", book: "b", kind: "book", title: "数学", rev: 1 };
  const note = { id: "note", book: "b", kind: "note", title: "补练笔记", rev: 1 };
  const before = { activity: "a", topic: "极限", reason: "diagnose" };
  const after = { activity: "b", topic: "函数", reason: "retry" };
  const data = { revision: "r1", digest: "evidence-1", applied: false };
  const writes: unknown[] = [];
  let comparisons = 0;
  const session = "only-this-workbench";
  const app = await open("./App.tsx", {
    width: 1440, height: 900, clock: {},
    network: {
      ["POST " + endpoint + "status"]: { body: {
        demo: true, model: null, session, ...(compatible ? { learning_adjustment: true } : {}),
      } },
      ["POST " + endpoint + "list"]: { body: [book] },
      ["POST " + endpoint + "snapshot"]: { body: {
        books: [book], cursor: "0", items: [note], drafts: [], plan: [{
          id: "g", book: "b", topic: "积分", kind: "fill", attempts: 0, streak: 0, step: "practice",
        }], progress: { attempts: 1, earned: 0, possible: 1 },
      } },
      ["POST " + endpoint + "query"]: ({ body, headers }) => {
        expect(headers["x-gewu-session"]).toBe(session);
        const q = JSON.parse(body!);
        if (q.op === "get" && q.id === note.id)
          return { body: { ...note, content: { kind: "note", text: "原始正文" } } };
        if (q.op === "links" && q.id === note.id) return { body: [] };
        expect(q.book).toBe("b");
        const goal = { book: "b", goal: "积分", revision: data.revision };
        switch (q.op) {
          case "learning_goal": return { body: goal };
          case "learning_path": return { body: {
            ...goal, steps: [], ready: false, next: data.applied ? after : before,
          } };
          case "learning_adjustment_preview":
            comparisons++;
            return { body: {
              ...goal, status: data.applied ? "already_applied" : "available",
              adjustment: data.applied ? null : { digest: data.digest, change: {
                before, after, reason: "repair_before_diagnose",
              } },
            } };
          case "learning_plan_history": return { body: { book: "b", before: null, items: [
            ...(data.applied ? [{ revision: data.revision, goal: "积分", reason: "adjustment" }] : []),
            { revision: "r1", goal: "积分", reason: "set" },
          ] } };
          default: throw Error("unexpected query " + q.op);
        }
      },
      ["POST " + endpoint + "run"]: ({ body, headers }) => {
        expect(headers["x-gewu-session"]).toBe(session);
        const { command } = JSON.parse(body!);
        writes.push(command);
        if (command.expected !== data.revision) return { status: 409 };
        if (command.op === "apply_learning_adjustment") {
          if (command.digest !== data.digest || data.applied) return { status: 409 };
          data.applied = true;
          data.revision = "approved";
        } else {
          expect(command.op).toBe("restore_learning_plan");
          expect(command.revision).toBe("r1");
          data.applied = false;
          data.revision = "restored";
        }
        return { body: { book: "b", revision: data.revision } };
      },
    },
  });
  await app.waitFor("学习计划");
  await app.press("学习计划");
  await app.waitFor("已保存：积分");
  return { app, data, writes, comparisons: () => comparisons };
}

test("plan adjustment compares without writing, rejects stale evidence, and restores the prior order", async () => {
  const { app, data, writes, comparisons } = await adjustmentApp();
  await app.press("查看调整建议");
  await app.waitFor("现在：极限 · 先做一次诊断");
  await app.waitFor("建议：函数 · 重做错题");
  await app.waitFor("有未解决的错题，先重做再做新主题诊断。");
  expect(writes).toEqual([]);
  await app.press("收起调整建议");
  expect(app.texts().includes("采用新顺序")).toBe(false);
  expect(writes).toEqual([]);
  await app.press("查看调整建议");
  data.digest = "evidence-2";
  await app.press("采用新顺序");
  await app.waitFor("建议或学习目标已变化，请重新查看后再确认");
  expect(app.texts().includes("采用新顺序")).toBe(false);
  expect(writes).toEqual([{ op: "apply_learning_adjustment", book: "b", expected: "r1", digest: "evidence-1" }]);
  expect(comparisons()).toBe(3);
  await app.press("查看调整建议");
  await app.press("采用新顺序");
  await app.waitFor("已采用新顺序，可在目标历史中恢复");
  await app.waitFor("函数 · 重做错题");
  await app.press("目标历史");
  await app.press("恢复原顺序");
  await app.waitFor("极限 · 先做一次诊断");
  expect(writes).toEqual([
    { op: "apply_learning_adjustment", book: "b", expected: "r1", digest: "evidence-1" },
    { op: "apply_learning_adjustment", book: "b", expected: "r1", digest: "evidence-2" },
    { op: "restore_learning_plan", book: "b", expected: "approved", revision: "r1" },
  ]);
});

test("another Workbench can already have adopted the recommendation without confirming again", async () => {
  const { app, data, writes } = await adjustmentApp();
  await app.press("查看调整建议");
  await app.waitFor("采用新顺序");
  data.applied = true;
  data.revision = "other-workbench";
  await app.press("采用新顺序");
  await app.waitFor("当前建议已采用");
  await app.waitFor("函数 · 重做错题");
  expect(app.texts().includes("采用新顺序")).toBe(false);
  expect(writes).toEqual([{ op: "apply_learning_adjustment", book: "b", expected: "r1", digest: "evidence-1" }]);
  await app.press("查看调整建议");
  await app.waitFor("当前建议已采用");
  expect(app.texts().includes("采用新顺序")).toBe(false);
  expect(writes.length).toBe(1);
});

test("an older Workbench host keeps its plan without showing an unsupported adjustment", async () => {
  const { app, writes, comparisons } = await adjustmentApp(false);
  await app.waitFor("极限 · 先做一次诊断");
  expect(app.texts().includes("查看调整建议")).toBe(false);
  expect(writes.length).toBe(0);
  expect(comparisons()).toBe(0);
});

test("confirming an adjustment never interleaves with a dirty reader draft or IME composition", async () => {
  const { app, writes } = await adjustmentApp();
  await app.press("补练笔记");
  await app.waitFor("原始正文");
  await app.press("查看调整建议");
  await app.waitFor("采用新顺序");
  await app.compose("id:note-editor", "pinyin");
  await app.press("采用新顺序");
  await app.waitFor("请先确认正在输入的文字");
  expect(writes).toEqual([]);
  await app.compose("id:note-editor", "");
  await app.type("id:note-editor", "未保存的笔记");
  await app.press("采用新顺序");
  await app.waitFor("请先保存或放弃编辑");
  expect(app.value("id:note-editor")).toBe("原始正文未保存的笔记");
  expect(writes).toEqual([]);
});
