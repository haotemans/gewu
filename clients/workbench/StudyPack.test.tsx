import { expect, open, test } from "nsh/test";
import { endpoint, type Doc, type StudyPack } from "./sdk";
import { elapsed, highlights, maximumLabel, requestedColumn, sourcesByDocument, taskCountNotice, taskMatch } from "./StudyInfo";
import { studySentence } from "./StudyText";
import { branches, difference } from "./StudyVisuals";
import { workGoal, workInstructions } from "./StudyIntake";

const book = { id: "book", book: "book", rev: 1, title: "考研资料", kind: "book" };
const note = { ...book, id: "chapter", title: "01 考纲", kind: "note" };
const file = { ...book, id: "handout", title: "第二讲.docx", kind: "file" };
const outline = "抽样误差随样本量变化。";
const quote = "本次实验甲组 37 人，乙组 61 人。";
const sources = [
  { id: note.id, part: 0, rev: 1, quote: outline },
  { id: file.id, part: 1, rev: 1, quote },
];
const task = "比较两个样本的大小";
function sample(): StudyPack {
  return {
    book: book.id,
    id: "result",
    local: false,
    model: "fixture",
    elapsed_seconds: 128,
    prompt: "核对不同组的样本量",
    title: "抽样实验",
    summary: "两组样本有差异。",
    revision: 1,
    layout: "map",
    checked: [],
    sources: sources.map((s, i) => ({ ...s, title: [note, file][i].title })),
    points: [
      { label: "样本量", quote: outline, source: 1, detail: "讨论抽样大小的关系。", parent: 0 },
      { label: "两组数据", quote, source: 2, detail: "乙组样本更大。", parent: 1 },
    ],
    checklist: [
      { task: "复习考纲", point: 1 },
      { task, point: 2 },
    ],
    chart: {
      title: "参与人数",
      unit: "人",
      bounds: { minimum: [0], maximum: [1] },
      items: [
        { label: "甲组", number: "37", source: 2, quote: "甲组 37 人" },
        { label: "乙组", number: "61", source: 2, quote: "乙组 61 人" },
      ],
    },
    chart_omitted: false,
    questions: [
      { id: "q1", state: "pending", point: 2, prompt: "哪组样本更大？", choices: ["甲组", "乙组", "一样大"] },
      { id: "q2", state: "ready", point: 1, prompt: "选文提到哪项误差？", choices: ["读数误差", "抽样误差"] },
    ],
  };
}

async function launch(online = true, windows = false, missing = false, requested?: number, initial?: "saved" | "unknown") {
  let correction: string | undefined;
  const pack = sample();
  // A storage snapshot is ordered by id, independently of the visible titles.
  const entries: Doc[] = [file, note];
  const saved = { ...note, id: "saved", title: "复习笔记" };
  const link = "12000000-4111-4444-8888-1234567890ab";
  const requests: string[] = [],
    previews: string[] = [],
    commands: string[] = [],
    starts: string[] = [],
    notes: string[] = [];
  const add = () => entries.push({ ...book, id: pack.id, kind: "chat", title: "学习包 · " + pack.title, study_pack: true });
  const savedText = "[打开交互学习包](#gewu-study-" + link + ")\n\n[返回原文](#gewu-reading-" + link + "-2)";
  let lastNote = "";
  if (initial) {
    entries.push(saved);
    add();
    lastNote = "我的复习记录\n\n" + savedText;
  }
  let failReview = false;
  const app = await open("./App.tsx", {
    width: 1400,
    height: 910,
    clock: {},
    platform: windows ? "windows" : undefined,
    network: {
      ["POST " + endpoint + "status"]: {
        body: { session: "s", demo: true, model: online ? "offline-test" : null, ai_config: true },
      },
      ["POST " + endpoint + "checkpoint"]: { body: [] },
      ["POST " + endpoint + "layout"]: { body: { book: null, layout: null, generation: 0 } },
      ["POST " + endpoint + "changes"]: { open: true },
      ["POST " + endpoint + "list"]: { body: [book] },
      ["POST " + endpoint + "snapshot"]: () => ({
        body: {
          cursor: "1",
          books: [book],
          items: entries,
          plan: [],
          progress: { attempts: 0, earned: 0, possible: 0 },
          drafts: pack.questions
            .filter((q) => q.state === "pending")
            .map((q) => ({
              draft: q.id,
              unlisted_choices: missing ? ["D"] : undefined,
              requested_choices: requested,
              activity: {
                topic: "实验",
                prompt: q.prompt,
                exercise: { kind: "multiple", choices: q.choices, answers: [1] },
                explanation: missing ? "选项 B 人数更多，D 项错误。" : "人数更多。",
              },
            })),
        },
      }),
      ["POST " + endpoint + "query"]: ({ body }) => {
        const req = JSON.parse(body!);
        requests.push(body!);
        switch (req.op) {
          case "study_sources": {
            const rows = req.documents.flatMap((d: Doc) => sources.filter((s) => d.id === s.id)) as typeof sources;
            return {
              body: {
                sources: rows,
                budget: 12000,
                coverage: rows.map((s) => ({ id: s.id, parts: 1, included: 1, chars: 15, used: 15 })),
              },
            };
          }
          case "study_pack":
            return { body: pack };
          case "reading_note_preview":
            notes.push(body!);
            lastNote = savedText;
            return { body: { title: saved.title, markdown: lastNote, approval_digest: "shown" } };
          case "reading_note_links":
            if (initial === "unknown") return { body: [] };
            return { body: [{ id: file.id, rev: 1, part: 1, request: link + "-2", pack: pack.id }] };
          case "reading_note_pack":
            return { body: { id: pack.id } };
          case "parts":
            return {
              body: [
                { part: 0, text: "前言", label: "Paragraph 1" },
                { part: 1, text: quote, label: "Paragraph 2" },
              ],
            };
          case "links":
            return { body: [] };
          case "get": {
            const doc = entries.find((d) => d.id === req.id);
            return { body: { ...doc, content: { kind: doc?.kind, text: req.id === note.id ? outline : lastNote } } };
          }
        }
        return { body: [] };
      },
      ["POST " + endpoint + "office"]: {
        body: { kind: "word", part: 1, assets: [], paragraphs: [], outline: [], omitted: 0 },
      },
      ["POST " + endpoint + "ai-config"]: ({ body }) => {
        const request = JSON.parse(body!);
        if (request.op === "save") commands.push(body!);
        return {
          body: {
            provider: request.provider ?? "openai",
            model: request.model ?? "",
            has_key: false,
            key_source: "none",
            base_url: request.base_url ?? "http://localhost:8000/v1",
            endpoint:
              request.provider === "sensenova"
                ? "https://token.sensenova.cn/v1/chat/completions"
                : "http://localhost:8000/v1/chat/completions",
          },
        };
      },
      ["POST " + endpoint + "agent-preview"]: ({ body }) => {
        previews.push(body!);
        const req = JSON.parse(body!);
        return {
          body: {
            request: pack.id,
            provider: "openai",
            model: "fixture",
            ready: true,
            max_calls: 4,
            expires: 4000000000,
            endpoint: "http://localhost:8080/v1/chat/completions",
            study_roles: ["复核输出格式"],
            requested_choices: req.structured ? 3 : undefined,
            requested_tasks: req.prompt === "按课件列三项待办" ? 3 : undefined,
            response_format: req.structured
              ? { type: "json_schema", json_schema: { name: "gewu_study", strict: true, schema: { type: "object" } } }
              : undefined,
            local_study_minutes: req.slow_local ? 15 : 5,
            payload: {
              instruction: req.prompt,
              evidence: {
                sources: pack.sources.map((s, i) => ({ n: i + 1, title: s.title, text: s.quote })),
                columns: pack.metrics?.map((m) => ({
                  source: m.chart.items[0].source,
                  column: m.column,
                  title: m.chart.title,
                  count: m.chart.items.length,
                  comparison: "2 项，最小值为甲组（37人），最大值为乙组（61人）。",
                })),
              },
            },
          },
        };
      },
      ["POST " + endpoint + "agent-start"]: ({ body }) => {
        starts.push(body!);
        if (!failReview) add();
        return { body: { id: pack.id, state: "queued" } };
      },
      ["POST " + endpoint + "agent-status"]: () => ({
        body: failReview
          ? {
              id: pack.id, study_pack: true, structured: true, prompt: "三选一", created: 100, state: "failed",
              steps: ["planner", "researcher", "tutor"].map((step) => ({ step, state: "done" })),
            }
          : { id: pack.id, study_pack: true, prompt: "出题", created: 100, state: "done", steps: [] },
      }),
      ["POST " + endpoint + "run"]: ({ body }) => {
        commands.push(body!);
        const { command: c } = JSON.parse(body!);
        if (c.op === "create_study_pack") {
          add();
          pack.local = true;
          pack.questions[0].state = "ready";
          return { body: { id: pack.id } };
        }
        if (c.op === "set_study_checks") {
          pack.checked = c.checked;
          pack.revision++;
          return { body: { revision: pack.revision, checked: pack.checked } };
        }
        if (c.op === "review_activity") pack.questions[0].state = c.approve ? "ready" : "rejected";
        if (c.op === "approve_revised_activity") {
          pack.questions[0].state = "ready";
          correction = c.explanation;
        }
        if (c.op === "submit") {
          const q = pack.questions.find((v) => v.id === c.activity)!;
          q.last = { answer: [1], picked: c.reply, explanation: correction ?? "人数更多。", explanation_edited: !!correction, correct: c.reply[0] === 1 };
          return { body: q.last };
        }
        if (c.op === "save_reading_note") {
          entries.push(saved);
          return { body: saved };
        }
        return { body: {} };
      },
    },
  });
  await app.waitFor("id:studio-generate");
  return { app, pack, previews, starts, commands, requests, notes, saved, rejectReview: () => { failReview = true; } };
}

test("the Studio shelf starts a scoped model review and opens a live multi-source result", async () => {
  const { app, previews, starts, pack } = await launch();
  await app.press("id:studio-generate");
  await app.waitFor("从资料生成学习包");
  await app.waitFor("引用原文  2 / 64");
  await app.clear("id:agent-question");
  await app.type("id:agent-question", "比较实验数据");
  await app.press("按新问题重选");
  await app.waitFor("预览 Agent 任务");
  await app.press("预览 Agent 任务");
  await app.waitFor("核对附加的生成要求");
  await app.press("核对附加的生成要求");
  await app.waitFor("复核输出格式");
  expect(starts).toHaveLength(0);
  const input = JSON.parse(previews[0]);
  expect(input.study_pack).toBe(true);
  expect(input.prompt).toBe("比较实验数据");
  expect(input.context.sources).toEqual(sources);
  await app.press("确认调用 Agent");
  await app.waitFor("id:study-chart");
  expect(JSON.parse(starts[0])).toEqual({ request: pack.id, allow_cloud: true });
  await app.press("设为基准");
  await app.press("label:乙组 61人");
  await app.waitFor("相对 甲组　+24人（本地计算）");
  await app.press("折线");
  await app.press("表格");
  await app.press("label:查看数据 甲组");
  await app.waitFor("甲组 37 人");
  await app.press("id:pack-map");
  await app.press("id:study-node-1");
  await app.waitFor("乙组样本更大。");
  await app.press("label:定位来源 2");
  await app.waitFor("label:选择第 2 段");
  expect(app.count("id:pack-save")).toBe(1);
  expect(starts).toHaveLength(1);
  await app.press("生成详情");
  await app.waitFor("核对不同组的样本量");
  await app.waitFor("用时 2 分 8 秒");
  await app.press("label:查看选段 第二讲.docx");
  await app.waitFor("id:pack-source-2");
  await app.waitFor("已引用");
  await app.press("id:pack-source-2");
  await app.waitFor("label:选择第 2 段");
  await app.press("再次生成");
  await app.waitFor("id:agent-question");
  expect(app.value("id:agent-question")).toBe(pack.prompt);
  expect(previews).toHaveLength(1);
  expect(starts).toHaveLength(1);
});

test("a slow local study model can get a longer preview without dispatching a request", async () => {
  const { app, previews, starts } = await launch();
  await app.press("id:studio-generate");
  await app.waitFor("预览 Agent 任务");
  await app.press("预览 Agent 任务");
  await app.waitFor("慢速模型用 15 分钟");
  await app.press("慢速模型用 15 分钟");
  await app.waitFor("本机模型 · 本次授权 15 分钟");
  await app.clock!.fastForward(301000);
  expect(app.enabled("label:确认调用 Agent")).toBe(true);
  await app.clock!.fastForward(600000);
  await app.waitFor("本次预览已过期。");
  expect(app.enabled("label:确认调用 Agent")).toBe(false);
  await app.press("改回 5 分钟");
  await app.waitFor("本机模型 · 本次授权 5 分钟");
  expect(JSON.parse(previews[1])).toEqual({ ...JSON.parse(previews[0]), slow_local: true });
  expect(JSON.parse(previews[2])).toEqual(JSON.parse(previews[0]));
  expect(starts).toHaveLength(0);
});

test("only a new preview can enable structured study output and its deadline can change independently", async () => {
  const { app, previews, starts, pack } = await launch();
  await app.press("id:studio-generate");
  await app.waitFor("预览 Agent 任务");
  await app.clear("id:agent-question");
  await app.type("id:agent-question", "三选一");
  await app.press("预览 Agent 任务");
  await app.waitFor("label:约束输出格式");
  const standard = JSON.parse(previews[0]);
  expect(standard.structured).toBe(undefined);
  await app.press("label:约束输出格式");
  await app.waitFor("仅复核步骤发送 JSON Schema，要求每题 3 个选项。请自行核对答案。");
  expect(JSON.parse(previews[1])).toEqual({ ...standard, structured: true });
  await app.press("核对附加的生成要求");
  await app.waitFor("复核请求中的 response_format");
  await app.press("慢速模型用 15 分钟");
  await app.waitFor("本机模型 · 本次授权 15 分钟");
  expect(JSON.parse(previews[2])).toEqual({ ...standard, structured: true, slow_local: true });
  await app.clock!.fastForward(901000);
  await app.waitFor("本次预览已过期。");
  await app.press("重新预览");
  await app.waitFor("label:约束输出格式");
  expect(JSON.parse(previews[3])).toEqual(JSON.parse(previews[2]));
  await app.press("label:约束输出格式");
  await app.waitFor("可减少格式错误。仅在模型支持 JSON Schema 时开启，否则复核可能失败。");
  expect(JSON.parse(previews[4])).toEqual({ ...standard, slow_local: true });
  expect(app.count("复核请求中的 response_format")).toBe(0);
  expect(starts).toHaveLength(0);
  await app.press("确认调用 Agent");
  await app.waitFor("id:study-chart");
  expect(JSON.parse(starts[0])).toEqual({ request: pack.id, allow_cloud: true });
});

test("a rejected review can return to its excerpts without retrying or silently falling back", async () => {
  const { app, previews, starts, commands, rejectReview } = await launch();
  rejectReview();
  await app.press("id:studio-generate");
  await app.waitFor("预览 Agent 任务");
  await app.clear("id:agent-question");
  await app.type("id:agent-question", "三选一");
  await app.press("预览 Agent 任务");
  await app.press("label:约束输出格式");
  await app.press("确认调用 Agent");
  await app.waitFor("复核未完成。请核对授权时限和模型是否支持 JSON Schema。如不支持，请用默认格式重新预览。");
  await app.press("修改问题和选段");
  await app.waitFor("id:agent-question");
  expect(app.value("id:agent-question")).toBe("三选一");
  expect(previews).toHaveLength(2);
  await app.press("预览 Agent 任务");
  await app.waitFor("确认调用 Agent");
  expect(JSON.parse(previews[2])).toEqual(JSON.parse(previews[0]));
  expect(starts).toHaveLength(1);
  expect(commands).toHaveLength(0);
});

test("the work preset keeps personal instructions and the approved excerpts in an interactive pack", async () => {
  const { app, previews, starts } = await launch();
  await app.press("id:studio-generate");
  await app.press("工作待办");
  expect(app.value("id:agent-question")).toBe(workGoal);
  await app.clear("id:agent-question");
  const personal = "按原始排班表分组，再出两道四选一题";
  await app.type("id:agent-question", personal);
  await app.press("工作待办");
  await app.press("工作待办");
  expect(app.value("id:agent-question")).toBe(personal + "\n" + workInstructions);
  await app.press("交互学习包");
  expect(app.value("id:agent-question")).toBe(personal);
  await app.press("工作待办");
  await app.press("预览 Agent 任务");
  await app.waitFor("确认调用 Agent");
  const body = JSON.parse(previews[0]);
  expect(body.study_pack).toBe(true);
  expect(body.context.sources).toEqual(sources);
  expect(body.prompt).toBe(personal + "\n" + workInstructions);
  expect(body.prompt.includes("三选一")).toBe(false);
  expect(starts).toHaveLength(0);
});

test("task counts are shown before consent and mismatches survive opening a note", async () => {
  const { app, pack, starts, previews } = await launch();
  expect(taskCountNotice(pack)).toBe("");
  expect(taskCountNotice({ ...pack, requested_tasks: 2 })).toBe("");
  expect(taskCountNotice({ ...pack, requested_tasks: 4, local: true })).toBe("");
  pack.requested_tasks = 3;
  const before = JSON.stringify(pack.checklist);
  await app.press("id:studio-generate");
  await app.clear("id:agent-question");
  await app.type("id:agent-question", "按课件列三项待办");
  await app.press("预览 Agent 任务");
  await app.waitFor("从问题识别出清单 3 项。未约束条数，生成后会核对。");
  await app.press("label:约束输出格式");
  await app.waitFor("从问题识别出清单 3 项。复核时约束条数，仍需对照原文核实内容。");
  expect(previews).toHaveLength(2);
  expect(starts).toHaveLength(0);
  await app.press("确认调用 Agent");
  await app.waitFor("问题要求清单 3 项，模型给出了 2 项。请核对清单出处，或调整问题后再次生成。");
  await app.press("id:pack-save");
  await app.waitFor("问题要求清单 3 项，模型给出了 2 项。笔记将保留全部条目，可在下方核对和修订。");
  expect(JSON.stringify(pack.checklist)).toBe(before);
  expect(starts).toHaveLength(1);
});

test("a checklist source opens its own passage without checking an item or starting a model", async () => {
  const { app, pack, commands, starts } = await launch(true, false, false, undefined, "saved");
  await app.press("复习笔记");
  await app.waitFor("打开学习包");
  await app.press("打开学习包");
  await app.waitFor("id:pack-list");
  await app.press("id:pack-list");
  await app.press("label:查看清单第 2 项原文");
  await app.waitFor("label:选择第 2 段");
  await app.waitFor("0 / 2 已完成");
  await app.press("label:查看要点 2");
  await app.waitFor("乙组样本更大。");
  expect(pack.checked).toHaveLength(0);
  expect(commands).toHaveLength(0);
  expect(starts).toHaveLength(0);
});

test("literal task matches require a distinct unambiguous quotation", () => {
  const pack = sample();
  const row = { task: "周一上午，站点主管核对逾期清单，标记重复工单。", point: 1 };
  pack.points[1].quote = "上午\n站点主管核对逾期清单，标记重复工单。";
  expect(taskMatch(pack, row)).toEqual({ point: 2, text: "站点主管核对逾期清单" });
  expect(taskMatch(pack, { ...row, point: 2 })).toBe(undefined);
  expect(taskMatch(pack, { ...row, task: "标记重复工单" })).toBe(undefined);
  expect(taskMatch({ ...pack, local: true }, row)).toBe(undefined);
  pack.points.push({ ...pack.points[1], source: 3 });
  expect(taskMatch(pack, row)).toBe(undefined);
});

test("a paraphrased ending keeps the exact shared clause in both the task and the cited slide", () => {
  const pack = sample();
  pack.points[1].quote = "上午\n项目经理核实交接名单，登记缺席情况。\n下午\n负责人确认设备到货，更新库存。";
  for (const [task, text] of [
    ["周一上午，项目经理核实交接名单并登记缺席情况", "项目经理核实交接名单"],
    ["下午请负责人确认设备到货并汇总", "负责人确认设备到货"],
  ]) {
    expect(taskMatch(pack, { task, point: 1 })).toEqual({ point: 2, text });
    expect(taskMatch(pack, { task, point: 2 })).toBe(undefined);
  }
  pack.points[1].quote = "核实  🧪 现场记录";
  expect(taskMatch(pack, { task: "核实  🧪 现场记录", point: 1 })).toBe(undefined);
  pack.points[1].quote = "核实  🧪 现场记录表";
  expect(taskMatch(pack, { task: "核实  🧪 现场记录表并签字", point: 1 })?.text).toBe("核实  🧪 现场记录表");
  expect(taskMatch(pack, { task: "核实🧪现场记录表", point: 1 })).toBe(undefined);
});

test("a checklist overlap opens the other passage and changes only the note after an explicit edit", async () => {
  const { app, pack, notes, starts, commands } = await launch(true, false, false, undefined, "saved");
  const text = "核实人数，本次实验甲组 37 人并登记。";
  pack.checklist[0] = { task: text, point: 1 };
  const before = JSON.stringify(pack.checklist);
  await app.press("复习笔记");
  await app.waitFor("打开学习包");
  await app.press("打开学习包");
  await app.waitFor("id:pack-list");
  await app.press("id:pack-list");
  await app.waitFor("“本次实验甲组 37 人”");
  await app.press("label:核对清单第 1 项相同文字");
  await app.waitFor("label:选择第 2 段");
  await app.waitFor("0 / 2 已完成");
  expect(commands).toHaveLength(0);
  await app.press("id:pack-save");
  await app.waitFor("其他要点含相同文字，请核对出处");
  await app.press("核对和修订清单");
  await app.waitFor("要点 2 含相同文字 · 第二讲.docx");
  await app.press("改为关联要点 2");
  await app.waitFor("已修订 1 条任务 · 仅此笔记");
  await app.press("预览笔记");
  await app.waitFor("确认保存笔记");
  expect(JSON.parse(notes[0]).plan.pack.task_revisions).toEqual([{ item: 1, task: text, points: [2] }]);
  expect(JSON.stringify(pack.checklist)).toBe(before);
  expect(pack.checked).toHaveLength(0);
  expect(starts).toHaveLength(0);
});

test("checklist, draft approval, grading, save and reopen keep the original pack", async () => {
  const { app, pack, commands, notes, starts } = await launch();
  await app.press("根据资料生成");
  await app.press("预览 Agent 任务");
  await app.press("确认调用 Agent");
  await app.waitFor("id:pack-list");
  await app.press("id:pack-list");
  await app.press("id:pack-check-1");
  await app.waitFor("1 / 2 已完成");
  expect(pack.checked).toEqual([1]);
  await app.press("id:pack-quiz");
  await app.waitFor("加入学习活动");
  expect(app.count("人数更多。")).toBe(0);
  await app.press("加入学习活动");
  await app.waitFor("id:pack-choice-0");
  expect(app.enabled("提交答案")).toBe(false);
  await app.press("id:pack-choice-0");
  await app.press("提交答案");
  await app.waitFor("人数更多。");
  await app.press("再练一次");
  await app.press("id:pack-choice-1");
  await app.press("提交答案");
  await app.waitFor("回答正确　B. 乙组");
  await app.press("下一题");
  await app.waitFor("选文提到哪项误差？");
  await app.press("id:pack-save");
  await app.press("预览笔记");
  await app.waitFor("确认保存笔记");
  expect(JSON.parse(notes[0]).plan.pack).toEqual({ id: pack.id, revision: 2, answers: true });
  await app.press("确认保存笔记");
  await app.setViewport(392, 750);
  await app.press("打开已保存的笔记");
  await app.waitFor("打开学习包");
  expect(app.layout("打开学习包")!.width > 0).toBe(true);
  expect(app.count("原文定位")).toBe(0);
  await app.press("打开学习包");
  await app.waitFor("id:study-chart");
  await app.press("id:pack-list");
  await app.waitFor("1 / 2 已完成");
  expect(commands.filter((s) => JSON.parse(s).command.op === "submit")).toHaveLength(2);
  expect(starts).toHaveLength(1);
});

test("choosing whole files locally replaces only confirmed selections and never contacts a model", async () => {
  const { app, commands, requests, previews, starts } = await launch(false, true);
  await app.press("id:studio-generate");
  await app.press("选择整份资料");
  await app.press("清空");
  expect(app.enabled("本地摘录")).toBe(false);
  expect(app.enabled("设置模型")).toBe(false);
  await app.press("label:整份选择 第二讲.docx");
  await app.press("按问题选取原文");
  await app.waitFor("引用原文  1 / 64");
  expect(JSON.parse(requests.filter((s) => JSON.parse(s).op === "study_sources").pop()!).documents).toEqual([
    { id: file.id, rev: 1 },
  ]);
  await app.press("本地摘录");
  await app.waitFor("本地摘录 · 未调用模型");
  expect(JSON.parse(commands[0]).command.sources).toEqual([sources[1]]);
  await app.waitFor("id:study-chart-bar-1");
  await app.setViewport(392, 730);
  await app.press("id:pack-quiz");
  await app.waitFor("提交答案");
  const box = app.layout("提交答案")!;
  expect(box.x + box.width <= 392).toBe(true);
  expect(previews).toHaveLength(0);
  expect(starts).toHaveLength(0);
});

test("the SenseNova profile has an isolated endpoint and returns to the study draft", async () => {
  const { app, commands, previews } = await launch(false);
  await app.press("id:studio-generate");
  await app.press("设置模型");
  await app.waitFor("id:ai-key-input");
  await app.type("id:ai-key-input", "unused-fixture");
  await app.press("旧版兼容配置");
  await app.press("商汤日日新");
  await app.waitFor("SenseNova · 中国区 Token Plan");
  expect(app.value("id:ai-model-input")).toBe("sensenova-6.8-flash-lite");
  expect(app.count("id:ai-baseurl-input")).toBe(0);
  await app.press("保存模型配置");
  await app.waitFor("模型配置已保存，立即生效");
  expect(JSON.parse(commands[0])).toEqual({
    op: "save",
    provider: "sensenova",
    model: "sensenova-6.8-flash-lite",
    base_url: "",
    clear_key: false,
  });
  await app.press("label:关闭工作空间设置");
  await app.waitFor("引用原文  2 / 64");
  expect(previews).toHaveLength(0);
});

test("provenance counts distinct excerpts even when two bars and a point all refer to one row", () => {
  const pack = sample();
  pack.sources.push({ ...pack.sources[1], part: 3 });
  pack.sources.push({ ...pack.sources[1], id: "uncited", title: "补充资料.pdf" });
  expect(sourcesByDocument(pack).map((d) => [d.id, d.inputs, d.refs.length])).toEqual([
    ["chapter", [1], 1],
    ["handout", [2, 3], 1],
    ["uncited", [4], 0],
  ]);
  expect(elapsed(500)).toBe("8 分 20 秒");
  expect(elapsed(0)).toBe("不足 1 秒");
});

test("map navigation exposes only children of the chosen branch", () => {
  const { points } = sample();
  points.push({ ...points[0], label: "另一项" });
  expect(branches(points, 0).map((r) => r.children.map((c) => c.i))).toEqual([[0, 2], [1]]);
  expect(branches(points, 2).map((r) => r.parent)).toEqual([-1]);
});

test("study sentences format inline code and math while leaving links, currency and tasks inert", () => {
  const tail = " [跳转](#gewu-study-test) ![图](image.png) - [ ] 未完成";
  expect(studySentence("请解释 `flag` 和 $x^2$。" + tail)?.blocks).toEqual([
    {
      type: "paragraph",
      content: [
        { type: "text", text: "请解释 " },
        { type: "code", code: "flag" },
        { type: "text", text: " 和 " },
        { type: "math", tex: "x^2" },
        { type: "text", text: "。" + tail },
      ],
    },
  ]);
  expect(studySentence("从 $10 降到 $5") === undefined).toBe(true);
  expect(studySentence("```html```") === undefined).toBe(true);
});

test("code and formula options still behave as a single-choice quiz", async () => {
  const { app, pack } = await launch(false);
  pack.questions[0].prompt = "哪个值能保存在 `flag` 中？";
  pack.questions[0].choices = ["`0`", "$x^2$"];
  await app.press("id:studio-generate");
  await app.press("本地摘录");
  await app.waitFor("id:pack-quiz");
  await app.press("id:pack-quiz");
  await app.waitFor("id:pack-choice-1");
  expect(app.enabled("提交答案")).toBe(false);
  await app.press("id:pack-choice-0");
  expect(app.enabled("提交答案")).toBe(true);
  await app.press("id:pack-choice-1");
  expect(app.enabled("提交答案")).toBe(true);
});

test("model prose stays reviewable while extrema and optional additional note sources follow the verified rows", async () => {
  const { app, pack, notes, starts } = await launch();
  pack.summary = "模型把最小值写错了";
  pack.sources.push({ ...pack.sources[1], part: 2, quote: "增加出处" });
  await app.press("id:studio-generate");
  await app.press("预览 Agent 任务");
  await app.press("确认调用 Agent");
  await app.waitFor("id:pack-bound-min");
  expect(app.count(pack.summary)).toBe(0);
  await app.press("生成详情");
  await app.waitFor(pack.summary);
  await app.press("收起详情");
  await app.press("id:pack-map");
  await app.press("id:pack-bound-max");
  await app.waitFor("乙组 61 人");
  await app.press("id:pack-bound-min");
  await app.waitFor("甲组 37 人");
  await app.press("id:pack-save");
  await app.waitFor("补充出处");
  await app.press("补充出处");
  await app.waitFor("id:note-extra-3");
  expect(app.count("id:note-extra-2")).toBe(0);
  await app.press("id:note-read-3");
  await app.waitFor("label:收起完整选段 3");
  await app.press("id:note-extra-3");
  await app.press("label:关闭随读笔记");
  await app.waitFor("放弃这次笔记");
  await app.press("继续写");
  await app.waitFor("已补充 1 / 4 段");
  await app.press("预览笔记");
  await app.waitFor("确认保存笔记");
  expect(JSON.parse(notes[0]).plan.pack).toEqual({ id: pack.id, revision: 1, answers: false, supplement: [3] });
  expect(starts).toHaveLength(1);
});

test("moving across a plot toward a citation never changes the pinned source or the baseline", async () => {
  const { app } = await launch(false, true);
  await app.press("id:studio-generate");
  await app.press("本地摘录");
  await app.waitFor("id:study-chart-bar-1");
  await app.press("设为基准");
  await app.press("id:pack-bound-max");
  await app.waitFor("相对 甲组　+24人（本地计算）");
  await app.hover("id:study-chart-bar-0");
  await app.waitFor("乙组 61 人");
  expect(app.count("相对 甲组　+24人（本地计算）")).toBe(1);
  await app.hover("id:pack-save");
  expect(app.count("乙组 61 人")).toBe(1);
  await app.press("label:甲组 37人");
  await app.waitFor("甲组 37 人");
  await app.waitFor("取消基准");
});

test("equal extrema have one cycling control and no false winner", async () => {
  const { app, pack } = await launch(false);
  pack.chart!.items[0].number = "61";
  pack.chart!.items[0].quote = "甲组 61 人";
  pack.sources[1].quote = "实验甲组 61 人，乙组 61 人。";
  pack.chart!.bounds = { minimum: [0, 1], maximum: [0, 1] };
  expect(highlights(pack.chart!).map((g) => g.name)).toEqual(["数值相同 · 2 项"]);
  await app.press("id:studio-generate");
  await app.press("本地摘录");
  await app.waitFor("id:pack-bound-same");
  await app.press("id:pack-bound-same");
  await app.waitFor("乙组 61 人");
  await app.press("id:pack-bound-same");
  await app.waitFor("甲组 61 人");
});

test("comparison differences retain the approved decimal precision", () => {
  expect(difference("99999999999999.01", "99999999999999")).toBe("+0.01");
  expect(difference("-1.20", "0.8")).toBe("-2");
  expect(difference("10.00", "-0.00")).toBe("+10");
  expect(difference("0.3", "0.1")).toBe("+0.2");
  expect(difference("0.1", "0.10")).toBe("0");
});

test("switching a worksheet metric keeps the group, recalculates the delta and saves only the column identifier", async () => {
  const { app, pack, starts, notes } = await launch(false);
  const original = pack.chart!;
  const rate = {
    title: "通过率（选段）",
    unit: "%",
    bounds: { minimum: [1], maximum: [0] },
    items: original.items.map((b, i) => ({ ...b, number: i === 0 ? "70.5" : "68.1" })),
  };
  pack.metrics = [
    { column: "B", primary: true, chart: original },
    { column: "C", primary: false, chart: rate },
  ];
  await app.press("id:studio-generate");
  await app.press("本地摘录");
  await app.waitFor("id:pack-metric-C");
  await app.press("设为基准");
  await app.press("表格");
  await app.press("label:查看数据 乙组");
  await app.press("id:pack-metric-C");
  await app.waitFor("相对 甲组　-2.4 个百分点（本地计算）");
  await app.waitFor("label:最小值 乙组 68.1%");
  await app.press("id:pack-metric-B");
  await app.waitFor("相对 甲组　+24人（本地计算）");
  await app.press("id:pack-metric-C");
  await app.press("id:pack-save");
  await app.waitFor("附上同表对照 · 通过率（选段）");
  await app.press("预览笔记");
  await app.waitFor("确认保存笔记");
  expect(JSON.parse(notes[0]).plan.pack).toEqual({ id: pack.id, revision: 1, metric: "C", answers: false });
  expect(starts).toHaveLength(0);
});

test("an unverified model chart stays omitted while verified worksheet data is available by explicit choice", async () => {
  const { app, pack, starts, notes } = await launch();
  pack.metrics = [{ column: "B", primary: false, chart: pack.chart! }];
  pack.chart = null;
  pack.chart_omitted = true;
  await app.press("id:studio-generate");
  await app.press("预览 Agent 任务");
  await app.waitFor("原文 2 · B 列　参与人数 · 2 项");
  expect(app.texts()).toContain("2 项，最小值为甲组（37人），最大值为乙组（61人）。");
  expect(starts).toHaveLength(0);
  await app.press("确认调用 Agent");
  await app.waitFor("模型图表未通过原文核对，已略过。可在「原表」中直接对比工作表数据。");
  expect(app.count("id:study-chart")).toBe(0);
  expect(app.texts()).not.toContain(pack.summary);
  await app.press("生成详情");
  await app.waitFor(pack.summary);
  await app.press("收起详情");
  await app.press("id:pack-chart");
  await app.waitFor("id:study-chart");
  await app.press("label:乙组 61人");
  await app.waitFor("乙组 61 人");
  await app.press("id:pack-save");
  await app.waitFor("附上本地原表 · 参与人数");
  await app.press("预览笔记");
  await app.waitFor("确认保存笔记");
  expect(JSON.parse(notes[0]).plan.pack.metric).toBe("B");
  expect(starts).toHaveLength(1);
});

test("switching study panels preserves the comparison and an unsubmitted answer", async () => {
  const { app, commands, starts } = await launch(false, true);
  await app.press("id:studio-generate");
  await app.press("本地摘录");
  await app.waitFor("id:study-chart-bar-1");
  await app.press("设为基准");
  await app.press("表格");
  await app.press("label:查看数据 乙组");
  await app.waitFor("相对 甲组　+24人（本地计算）");
  await app.press("id:pack-quiz");
  await app.press("id:pack-choice-1");
  expect(app.enabled("提交答案")).toBe(true);
  await app.press("摘录详情");
  await app.press("label:查看选段 第二讲.docx");
  await app.press("id:pack-source-2");
  await app.waitFor("label:选择第 2 段");
  await app.press("收起详情");
  expect(app.enabled("提交答案")).toBe(true);
  await app.keyboard.press("alt+2");
  expect(app.count("label:查看数据 乙组")).toBe(1);
  expect(app.count("相对 甲组　+24人（本地计算）")).toBe(1);
  await app.keyboard.press("alt+4");
  expect(app.enabled("提交答案")).toBe(true);
  expect(commands.map((s) => JSON.parse(s).command.op)).toEqual(["create_study_pack"]);
  await app.press("提交答案");
  await app.waitFor("再练一次");
  expect(starts).toHaveLength(0);
});

function withSheet(pack: StudyPack) {
  const data = pack.chart!;
  pack.sources[1].title = "阅读成绩.xlsx";
  pack.metrics = [
    { column: "B", primary: false, chart: { ...data, title: "用时分钟（选段）" } },
    { column: "C", primary: false, chart: { ...data, title: "错题数（选段前 8 项）", unit: "" } },
  ];
  pack.chart = null;
  pack.prompt = "请比较工作表中的错题数，并给我一道题。";
  return pack;
}

test("a local comparison needs an unambiguous header and must never override a rejected or accepted chart", () => {
  const base = withSheet(sample());
  expect(requestedColumn(base)).toBe("C");
  expect(requestedColumn({ ...base, chart: sample().chart })).toBe(undefined);
  expect(requestedColumn({ ...base, chart_omitted: true })).toBe(undefined);
  expect(requestedColumn({ ...base, prompt: "不要生成错题数图表" })).toBe(undefined);
  expect(requestedColumn({ ...base, prompt: "对比用时分钟和错题数" })).toBe(undefined);
  expect(requestedColumn({ ...base, prompt: "讲解错题数的含义" })).toBe(undefined);
  expect(requestedColumn({ ...base, sources: [...base.sources, { ...base.sources[1], part: 2 }] })).toBe(undefined);
  base.metrics![0].chart.title = "Rate（选段）";
  expect(requestedColumn({ ...base, prompt: "Plot the separate groups" })).toBe(undefined);
  expect(requestedColumn({ ...base, prompt: "Plot the rate by group" })).toBe("B");
});

test("a question naming a column opens its local plot without another request and allows omitting it from a note", async () => {
  const {app,pack,starts,notes} = await launch();
  withSheet(pack);
  await app.press("id:studio-generate");
  await app.press("预览 Agent 任务");
  await app.waitFor("确认调用 Agent");
  await app.press("确认调用 Agent");
  await app.waitFor("本机按问题中的列名绘图，数值取自原表。");
  await app.waitFor("id:study-chart");
  await app.waitFor("本机核算 · 错题数 · 图中 2 项");
  await app.press("id:pack-metric-B");
  await app.waitFor("本机核算 · 用时分钟 · 图中 2 项");
  await app.press("id:pack-metric-C");
  await app.press("id:pack-save");
  const label = "附上本地原表 · 错题数（选段前 8 项）";
  await app.waitFor(label);
  await app.press(label);
  await app.press("预览笔记");
  await app.waitFor("确认保存笔记");
  expect(JSON.parse(notes[0]).plan.pack.metric).toBe(undefined);
  expect(starts).toHaveLength(1);
});

test("try each plausible option without revealing the key or writing a scored attempt", async () => {
  const { app, starts, commands } = await launch();
  await app.press("根据资料生成");
  await app.press("预览 Agent 任务");
  await app.press("确认调用 Agent");
  await app.waitFor("id:pack-quiz");
  await app.press("id:pack-quiz");
  await app.press("逐项试答");
  await app.waitFor("勾选所有符合题意的选项。试答不计分，也不写入记录。");
  await app.press("label:B. 乙组");
  expect(app.enabled("加入学习活动")).toBe(false);
  expect(app.texts()).not.toContain("答案  B");
  await app.press("label:A. 甲组");
  await app.waitFor("你选了 2 项。单选题应只有一个正确答案。若多项成立，请驳回这道题。");
  await app.press("审核答案与解析");
  await app.waitFor("答案  B");
  expect(app.enabled("加入学习活动")).toBe(false);
  await app.press("label:B. 乙组");
  await app.waitFor("你的选择与模型不同。若模型有误，请驳回。确认模型答案后可改选或退出试答。");
  expect(app.enabled("加入学习活动")).toBe(false);
  await app.press("退出试答");
  expect(app.texts()).not.toContain("答案  B");
  await app.press("逐项试答");
  await app.waitFor("勾选所有符合题意的选项。试答不计分，也不写入记录。");
  await app.press("label:B. 乙组");
  await app.press("审核答案与解析");
  await app.waitFor("你的选择和模型一致。请对照原文核实解析。");
  expect(app.enabled("加入学习活动")).toBe(true);
  expect(starts).toHaveLength(1);
  expect(commands).toHaveLength(0);
  await app.press("加入学习活动");
  await app.waitFor("id:pack-choice-1");
  expect(commands.map((s) => JSON.parse(s).command.op)).toEqual(["review_activity"]);
  expect(app.enabled("提交答案")).toBe(false);
});

async function openFlaggedDraft() {
  const context = await launch(true, false, true);
  const { app } = context;
  await app.press("根据资料生成");
  await app.press("预览 Agent 任务");
  await app.press("确认调用 Agent");
  await app.waitFor("id:pack-quiz");
  await app.press("id:pack-quiz");
  await app.waitFor("请核对解析中的选项");
  expect(app.texts()).toContain("本题只有 3 个选项，原解析提到了 D。请对照原文修订，或驳回这道题。");
  expect(app.enabled("加入学习活动")).toBe(false);
  expect(app.texts()).not.toContain("选项 B 人数更多，D 项错误。");
  await app.press("审核答案与解析");
  await app.waitFor("修订解析");
  return context;
}

test("revise only the explanation before approval and keep the grading key hidden until submission", async () => {
  const { app, commands, starts } = await openFlaggedDraft();
  expect(app.enabled("加入学习活动")).toBe(false);
  await app.press("修订解析");
  await app.waitFor("id:draft-explanation");
  expect(app.value("id:draft-explanation")).toBe("选项 B 人数更多，D 项错误。");
  expect(app.enabled("保存修订并加入")).toBe(false);
  await app.clear("id:draft-explanation");
  expect(app.enabled("保存修订并加入")).toBe(false);
  const revision = "甲组 37 人，乙组 61 人，因此乙组的样本量较大。";
  await app.type("id:draft-explanation", revision);
  expect(commands).toHaveLength(0);
  await app.press("保存修订并加入");
  await app.waitFor("id:pack-choice-1");
  expect(JSON.parse(commands[0]).command).toEqual({ op: "approve_revised_activity", draft: "q1", explanation: revision });
  expect(app.texts()).not.toContain(revision);
  await app.press("id:pack-choice-1");
  await app.press("提交答案");
  await app.waitFor("解析已手动修订");
  expect(app.texts()).toContain(revision);
  expect(app.texts()).not.toContain("选项 B 人数更多，D 项错误。");
  expect(starts).toHaveLength(1);
});

test("a reviewer can cancel an edit and explicitly keep a flagged original", async () => {
  const { app, commands } = await openFlaggedDraft();
  await app.setViewport(406, 782);
  await app.press("修订解析");
  await app.clear("id:draft-explanation");
  await app.type("id:draft-explanation", "不要提交草稿");
  await app.press("取消修订");
  await app.waitFor("选项 B 人数更多，D 项错误。");
  expect(commands).toHaveLength(0);
  await app.press("label:我已核对，保留原解析");
  expect(app.enabled("加入学习活动")).toBe(true);
  await app.press("加入学习活动");
  await app.waitFor("id:pack-choice-0");
  expect(JSON.parse(commands[0]).command).toEqual({ op: "review_activity", draft: "q1", approve: true });
});

test("each worksheet column reports its own exact maximum, including ties", () => {
  const series = sample().chart!;
  expect(maximumLabel(series)).toBe("最大 乙组 61人");
  const items = series.items.map((item) => ({ ...item, number: "0.32" }));
  const same = { ...series, items, unit: "%", bounds: { minimum: [0, 1], maximum: [0, 1] } };
  expect(maximumLabel(same)).toBe("各项均为 0.32%");
  expect(maximumLabel({ ...same, items: [...items, { ...items[0], number: "-1" }],
    bounds: { minimum: [2], maximum: [0, 1] } })).toBe("并列最大 0.32% · 2 项");
  expect(maximumLabel({ ...series, bounds: undefined })).toBe("");
});

test("a different number of options requires a decision even if only the explanation was edited", async () => {
  const { app, commands } = await launch(true, false, false, 4);
  await app.press("根据资料生成");
  await app.press("预览 Agent 任务");
  await app.press("确认调用 Agent");
  await app.waitFor("id:pack-quiz");
  await app.press("id:pack-quiz");
  await app.waitFor("请核对选项数量");
  expect(app.enabled("加入学习活动")).toBe(false);
  await app.press("审核答案与解析");
  await app.press("修订解析");
  await app.type("id:draft-explanation", "请查看表格。");
  expect(app.enabled("保存修订并加入")).toBe(false);
  await app.press("label:我已核对，接受当前选项数量");
  expect(app.enabled("保存修订并加入")).toBe(true);
  await app.press("驳回");
  await app.waitFor("这道题已驳回，不计入练习，也不会保存到笔记。");
  expect(JSON.parse(commands[0]).command).toEqual({ op: "review_activity", draft: "q1", approve: false });
});

test("whole-file order follows the library at launch and manual moves survive re-selection without sending", async () => {
  const { app, requests, previews, starts, commands } = await launch();
  const order = () =>
    requests.map((s) => JSON.parse(s)).filter((q) => q.op === "study_sources")
      .map((q) => q.documents.map((d: Doc) => d.id));
  await app.press("id:studio-generate");
  await app.waitFor("引用原文  2 / 64");
  expect(order()).toEqual([[note.id, file.id]]);
  await app.press("选择整份资料");
  await app.press("label:调整顺序");
  expect(app.enabled("label:上移 01 考纲")).toBe(false);
  expect(app.enabled("label:下移 第二讲.docx")).toBe(false);
  await app.press("label:上移 第二讲.docx");
  expect(app.enabled("label:上移 第二讲.docx")).toBe(false);
  await app.press("恢复资料栏顺序");
  expect(app.enabled("label:上移 01 考纲")).toBe(false);
  await app.press("label:下移 01 考纲");
  await app.press("按问题选取原文");
  await app.waitFor("按新问题重选");
  await app.press("按新问题重选");
  await app.waitFor("预览 Agent 任务");
  expect(order()).toEqual([[note.id, file.id], [file.id, note.id], [file.id, note.id]]);
  await app.press("预览 Agent 任务");
  await app.waitFor("确认调用 Agent");
  expect(JSON.parse(previews[0]).context.sources).toEqual([sources[1], sources[0]]);
  expect([...starts, ...commands]).toHaveLength(0);
});

test("filtering adds visible documents without losing earlier picks, cancel discards pending moves", async () => {
  const { app, requests, previews, starts } = await launch();
  await app.press("id:studio-generate");
  await app.press("选择整份资料");
  await app.press("清空");
  await app.press("label:整份选择 第二讲.docx");
  await app.type("id:study-file-filter", "考纲");
  await app.press("全选可见");
  await app.waitFor("选择资料  2 / 16");
  await app.press("label:调整顺序");
  expect(app.enabled("label:上移 第二讲.docx")).toBe(false);
  await app.press("label:取消");
  await app.waitFor("预览 Agent 任务");
  await app.press("预览 Agent 任务");
  expect(JSON.parse(previews[0]).context.sources).toEqual(sources);
  expect(requests.filter((req) => JSON.parse(req).op === "study_sources")).toHaveLength(1);
  expect(starts).toHaveLength(0);
});

test("a new task respects the explicit library order even after resampling", async () => {
  const { app, requests, previews, starts } = await launch();
  await app.press("label:按标题排序");
  await app.press("id:studio-generate");
  await app.waitFor("引用原文  2 / 64");
  await app.press("按新问题重选");
  await app.waitFor("预览 Agent 任务");
  const docs = [{ id: file.id, rev: 1 }, { id: note.id, rev: 1 }];
  const orders = requests.map((r) => JSON.parse(r)).filter((q) => q.op === "study_sources");
  expect(orders.map((r) => r.documents)).toEqual([docs, docs]);
  expect([...previews, ...starts]).toHaveLength(0);
});

test("note corrections use the point's own column, keep the original and survive preview and back", async () => {
  const { app, pack, notes, starts } = await launch();
  pack.metrics = [
    { column: "B", primary: true, chart: pack.chart! },
    { column: "C", primary: false, chart: { ...pack.chart!, title: "记录数" } },
  ];
  const original = JSON.stringify(pack.points);
  await app.press("id:studio-generate");
  await app.press("预览 Agent 任务");
  await app.press("确认调用 Agent");
  await app.waitFor("id:pack-map");
  await app.press("id:pack-map");
  await app.press("label:下个要点");
  await app.waitFor("对照原表 · 保存笔记时可修订这个要点");
  await app.press("id:pack-save");
  await app.waitFor("核对和修订要点");
  await app.press("核对和修订要点");
  await app.press("label:使用 C 列核算结果");
  await app.waitFor("已采用");
  await app.press("id:note-point-1");
  expect(app.count("label:使用 C 列核算结果")).toBe(0);
  await app.press("自己修订");
  await app.waitFor("id:note-point-detail");
  await app.clear("id:note-point-detail");
  expect(app.enabled("预览笔记")).toBe(false);
  await app.clear("id:note-point-label");
  await app.type("id:note-point-label", "个人理解");
  await app.type("id:note-point-detail", "先核对抽样条件。");
  await app.press("更换出处");
  await app.press("id:note-point-source-2");
  await app.waitFor("笔记来源 2 · 第二讲.docx");
  await app.press("id:note-point-2");
  await app.waitFor("已修订 2 项 · 只影响这篇笔记");
  await app.press("label:关闭随读笔记");
  await app.waitFor("放弃这次笔记");
  await app.press("继续写");
  await app.press("预览笔记");
  await app.waitFor("确认保存笔记");
  expect(JSON.parse(notes[0]).plan.pack.revisions).toEqual([
    { kind: "personal", point: 1, label: "个人理解", detail: "先核对抽样条件。", source: 2 },
    { kind: "metric", point: 2, column: "C" },
  ]);
  await app.press("返回编辑");
  await app.waitFor("核对和修订要点");
  await app.press("核对和修订要点");
  await app.waitFor("id:note-point-detail");
  expect(app.value("id:note-point-detail")).toBe("先核对抽样条件。");
  await app.press("恢复原稿");
  await app.press("id:note-point-2");
  await app.press("恢复原稿");
  await app.press("预览笔记");
  await app.waitFor("确认保存笔记");
  expect(JSON.parse(notes[1]).plan.pack.revisions === undefined).toBe(true);
  expect(JSON.stringify(pack.points)).toBe(original);
  expect(starts).toHaveLength(1);
});


test("a replacement source already chosen as an extra appears exactly once and can be restored", async () => {
  const { app, pack, notes } = await launch();
  pack.sources.push({ ...pack.sources[1], part: 2, quote: "同分才比较用时。" });
  await app.press("id:studio-generate");
  await app.press("预览 Agent 任务");
  await app.press("确认调用 Agent");
  await app.waitFor("id:pack-save");
  await app.press("id:pack-save");
  await app.press("补充出处");
  await app.press("id:note-extra-3");
  await app.press("核对和修订要点");
  await app.press("自己修订");
  await app.press("更换出处");
  await app.press("id:note-point-source-3");
  await app.waitFor("笔记来源 3 · 第二讲.docx");
  expect(app.count("id:note-extra-3")).toBe(0);
  expect(app.count("id:note-extra-1")).toBe(1);
  await app.press("预览笔记");
  await app.waitFor("确认保存笔记");
  const plan = JSON.parse(notes[0]).plan.pack;
  expect(plan.supplement === undefined).toBe(true);
  expect(plan.revisions).toEqual([{
    kind: "personal", point: 1, label: pack.points[0].label, detail: pack.points[0].detail, source: 3,
  }]);
  await app.press("返回编辑");
  await app.press("核对和修订要点");
  await app.press("恢复原稿");
  await app.press("补充出处");
  expect(app.count("id:note-extra-3")).toBe(1);
  expect(app.count("id:note-extra-1")).toBe(0);
  await app.waitFor("已补充 1 / 4 段");
  await app.press("预览笔记");
  await app.waitFor("确认保存笔记");
  expect(JSON.parse(notes[1]).plan.pack.supplement).toEqual([3]);
});

test("a local quotation is never displayed as a model claim to revise", async () => {
  const { app } = await launch(false);
  await app.press("id:studio-generate");
  await app.press("本地摘录");
  await app.waitFor("id:pack-save");
  await app.press("id:pack-save");
  await app.waitFor("预览笔记");
  expect(app.count("核对和修订要点")).toBe(0);
  expect(app.count("核对和修订清单")).toBe(0);
});
test("a corrected checklist can cite several points and preserves the original task and grade", async () => {
  const { app, pack, notes, starts } = await launch();
  pack.checked = [1];
  const original = JSON.stringify(pack.checklist);
  await app.press("id:studio-generate");
  await app.press("预览 Agent 任务");
  await app.press("确认调用 Agent");
  await app.waitFor("id:pack-save");
  await app.press("id:pack-save");
  await app.press("核对和修订清单");
  await app.waitFor("id:note-task-2");
  await app.press("id:note-task-2");
  await app.waitFor("原稿 · 要点 2 · 已完成");
  expect(app.value("id:note-task-input")).toBe(task);
  await app.press("id:task-point-2");
  await app.waitFor("第 2 项至少关联一个要点");
  expect(app.enabled("预览笔记")).toBe(false);
  await app.press("id:task-point-1");
  await app.press("id:task-point-2");
  await app.clear("id:note-task-input");
  expect(app.enabled("预览笔记")).toBe(false);
  await app.type("id:note-task-input", "对照两组样本量和考纲。");
  await app.press("label:核对清单依据 2");
  await app.waitFor("来源 2 · 第二讲.docx");
  await app.press("id:note-task-1");
  expect(app.value("id:note-task-input")).toBe("复习考纲");
  await app.press("id:task-point-2");
  await app.press("id:task-point-1");
  await app.waitFor("已修订 2 条任务 · 仅此笔记");
  await app.press("label:关闭随读笔记");
  await app.waitFor("放弃这次笔记");
  await app.press("继续写");
  await app.press("预览笔记");
  await app.waitFor("确认保存笔记");
  expect(JSON.parse(notes[0]).plan.pack.task_revisions).toEqual([
    { item: 1, task: "复习考纲", points: [2] },
    { item: 2, task: "对照两组样本量和考纲。", points: [1, 2] },
  ]);
  await app.press("返回编辑");
  await app.waitFor("核对和修订清单");
  await app.press("核对和修订清单");
  await app.press("恢复此项原稿");
  await app.press("id:note-task-2");
  expect(app.value("id:note-task-input")).toBe("对照两组样本量和考纲。");
  await app.press("恢复此项原稿");
  await app.press("预览笔记");
  await app.waitFor("确认保存笔记");
  expect(JSON.parse(notes[1]).plan.pack.task_revisions === undefined).toBe(true);
  expect(JSON.stringify(pack.checklist)).toBe(original);
  expect(pack.checked).toEqual([1]);
  expect(starts).toHaveLength(1);
});

test("checklist evidence tracks the revised point and its restored source", async () => {
  const { app, notes } = await launch();
  await app.press("id:studio-generate");
  await app.press("预览 Agent 任务");
  await app.press("确认调用 Agent");
  await app.waitFor("id:pack-save");
  await app.press("id:pack-save");
  await app.press("核对和修订要点");
  await app.press("自己修订");
  await app.clear("id:note-point-label");
  await app.type("id:note-point-label", "样本复查");
  await app.press("更换出处");
  await app.press("id:note-point-source-2");
  await app.press("收起要点");
  await app.press("核对和修订清单");
  await app.waitFor("label:关联要点 1 样本复查");
  await app.press("label:核对清单依据 1");
  await app.waitFor("来源 2 · 第二讲.docx");
  await app.press("核对和修订要点");
  await app.press("恢复原稿");
  await app.waitFor("来源 1 · 01 考纲");
  await app.waitFor("label:关联要点 1 样本量");
  await app.press("预览笔记");
  await app.waitFor("确认保存笔记");
  expect(JSON.parse(notes[0]).plan.pack.task_revisions === undefined).toBe(true);
});

test("a saved study note stays readable beside its live exercise, including on a source round-trip", async () => {
  const { app, requests, starts, commands, pack } = await launch(false, true, false, undefined, "saved");
  await app.press("复习笔记");
  await app.waitFor("打开学习包");
  expect(app.count("id:note-editor")).toBe(0);
  expect(requests.filter((s) => JSON.parse(s).op === "reading_note_links")).toHaveLength(1);
  await app.press("打开学习包");
  await app.waitFor("id:study-chart");
  await app.waitFor("勾选和答题只更新学习包，已保存的笔记不变。");
  expect(app.count("打开学习包")).toBe(1);
  expect(app.count("id:study-origin")).toBe(0);
  await app.press("id:pack-list");
  await app.press("id:pack-check-1");
  await app.waitFor("1 / 2 已完成");
  expect(pack.checked).toEqual([1]);
  await app.press("id:pack-map");
  await app.press("id:study-node-1");
  await app.press("label:定位来源 2");
  await app.waitFor("label:选择第 2 段");
  await app.press("id:study-origin");
  await app.waitFor("打开学习包");
  expect(app.count("id:study-origin")).toBe(0);
  expect(app.count("乙组样本更大。")).toBe(1);
  expect(app.count("id:note-editor")).toBe(0);
  await app.press("编辑");
  await app.waitFor("id:note-editor");
  expect(app.value("id:note-editor")?.startsWith("我的复习记录")).toBe(true);
  expect(commands.map((s) => JSON.parse(s).command.op)).toEqual(["set_study_checks"]);
  expect(starts).toHaveLength(0);
});

test("the saved pack toolbar moves below the note title when citations constrain the reader", async () => {
  const { app, starts } = await launch(false, true, false, undefined, "saved");
  await app.setViewport(1208, 804);
  await app.press("复习笔记");
  await app.waitFor("打开学习包");
  const title = app.layout("id:reader-title")!;
  const action = app.layout("打开学习包")!;
  expect(action.y >= title.y + title.height).toBe(true);
  expect(title.width > 400).toBe(true);
  await app.setViewport(1560, 1060);
  const wide = app.layout("id:reader-title")!;
  const next = app.layout("打开学习包")!;
  expect(next.x >= wide.x + wide.width).toBe(true);
  expect(next.y < wide.y + wide.height).toBe(true);
  await app.press("打开学习包");
  await app.waitFor("id:study-chart");
  expect(starts).toHaveLength(0);
});

test("narrow note and quiz navigation keeps the unsent choice, without another model call or a grade", async () => {
  const { app, requests, starts, commands } = await launch(false, false, false, undefined, "saved");
  await app.press("复习笔记");
  await app.waitFor("打开学习包");
  await app.setViewport(392, 750);
  await app.press("打开学习包");
  await app.waitFor("id:pack-quiz");
  await app.press("id:pack-quiz");
  await app.press("下一题");
  await app.waitFor("id:pack-choice-0");
  await app.press("id:pack-choice-0");
  expect(app.enabled("提交答案")).toBe(true);
  await app.press("id:study-origin");
  await app.waitFor("打开学习包");
  await app.press("打开学习包");
  await app.waitFor("提交答案");
  expect(app.enabled("提交答案")).toBe(true);
  expect(requests.filter((s) => JSON.parse(s).op === "study_pack")).toHaveLength(1);
  expect(starts).toHaveLength(0);
  expect(commands).toHaveLength(0);
});

test("a typed study URL without a matching receipt stays in the Markdown editor", async () => {
  const { app, starts, requests } = await launch(false, false, false, undefined, "unknown");
  await app.press("复习笔记");
  await app.waitFor("id:note-editor");
  expect(app.count("打开学习包")).toBe(0);
  expect(app.value("id:note-editor")?.includes("#gewu-study-")).toBe(true);
  expect(requests.some((s) => JSON.parse(s).op === "study_pack")).toBe(false);
  expect(starts).toHaveLength(0);
});

test("a newer version cannot silently replace the note during a source lookup", async () => {
  const { app, starts, saved } = await launch(false, false, false, undefined, "saved");
  await app.press("复习笔记");
  await app.waitFor("打开学习包");
  await app.press("打开学习包");
  await app.waitFor("id:pack-map");
  await app.press("id:pack-map");
  await app.press("id:study-node-1");
  await app.press("label:定位来源 2");
  await app.waitFor("label:选择第 2 段");
  saved.rev++;
  await app.press("id:study-origin");
  await app.waitFor("Error: 已保存笔记已更新、移动或归档，请从资料列表打开当前版本。");
  expect(app.count("label:选择第 2 段")).toBe(1);
  expect(app.count("id:study-origin")).toBe(1);
  expect(starts).toHaveLength(0);
});


test("new task setup leaves the paired exercise without uploading the learner's own note", async () => {
  const { app, pack, requests, previews, starts } = await launch(true, false, false, undefined, "saved");
  await app.press("复习笔记");
  await app.waitFor("打开学习包");
  await app.press("打开学习包");
  await app.waitFor("id:study-chart");
  await app.press("再次生成");
  await app.waitFor("id:agent-question");
  expect(app.value("id:agent-question")).toBe(pack.prompt);
  expect(app.count("勾选和答题只更新学习包，已保存的笔记不变。")).toBe(0);
  await app.press("预览 Agent 任务");
  await app.waitFor("确认调用 Agent");
  expect(JSON.parse(previews[0]).context.sources).toEqual(sources);
  expect(previews[0].includes("我的复习记录")).toBe(false);
  await app.press("label:关闭 Agent");
  await app.waitFor("打开学习包");
  await app.press("打开学习包");
  await app.waitFor("id:study-chart");
  expect(requests.filter((s) => JSON.parse(s).op === "reading_note_pack")).toHaveLength(2);
  expect(starts).toHaveLength(0);
});
