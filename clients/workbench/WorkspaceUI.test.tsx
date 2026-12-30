import { expect, open, test } from "nsh/test";
import { endpoint } from "./sdk";
import { orderByTitle, visibleSources } from "./SourceNavigator";
import { documentName } from "./LibraryControls";
import { reviewDetails } from "./StudyReview";

const book = { id: "b", book: "b", kind: "book", title: "温习", rev: 1 };
const docs = [12, 8, 1, 5, 3, 4, 2].map((n) =>
  ({ ...book, id: "n"+n, kind: "note", title: "第 " + n + " 章" }));
const exercise = { kind:"multiple", choices:["甲","乙","丙"] };
const quiz = { id:"quiz", topic:"集合自测", book:book.id, kind:exercise.kind, step:"practice", attempts:0, streak:0 };

async function launch(options: { single?: boolean; appearance?: string; mode?: string; mixed?: boolean } = {}) {
  const sent: string[] = [], lookups: string[] = [], writes: string[] = [];
  const items = options.mixed ? [...docs, { ...book, id: "f", title: "文献.pdf", kind: "file" }] : docs;
  const app = await open("./App.tsx", {
    width:1440, height:920, clock:{}, colorScheme:"light",
    storage: { ...(options.appearance ? { "gewu.appearance":options.appearance } : {}),
      ...(options.mode ? { "gewu.workspace-mode":options.mode } : {}) },
    network: {
      ["POST "+endpoint+"status"]: {body:{session:"ui",demo:true,model:"fixture",research_publication:true}},
      ["POST "+endpoint+"changes"]: {open:true},
      ["POST "+endpoint+"list"]: ({body}) => {
        const req = JSON.parse(body!);
        if (req.book) lookups.push(body!);
        return {body:req.book ? docs.slice(1,3) : [book]};
      },
      ["POST "+endpoint+"checkpoint"]: {body:[]},
      ["POST "+endpoint+"layout"]: {body:{book:null,generation:0,layout:null}},
      ["POST "+endpoint+"snapshot"]: {body:{cursor:"0",books:[book],items,drafts:[],plan:[quiz],
        progress:{attempts:0,earned:0,possible:0}}},
      ["POST "+endpoint+"query"]: ({body}) => {
        const req = JSON.parse(body!);
        if (req.op==="links") return {body:[]};
        if (req.op==="activity") return {body:{
          prompt:options.single ? "选出正确答案。" : "选出集合中的全部元素。",exercise,single_choice:options.single,
        }};
        return {body:{...docs.find((d)=>d.id===req.id),content:{kind:"note",text:"打开了 "+req.id}}};
      },
      ["POST "+endpoint+"run"]: ({body}) => {
        writes.push(body!);
        return {body:options.single ? {correct:false,answer:[1],explanation:"只有乙符合条件。"}
          : {correct:true,answer:[0,2],explanation:"两项符合条件。"}};
      },
      ["POST "+endpoint+"preview"]: ({body}) => { sent.push(body!); return {body:{}}; },
      ["POST "+endpoint+"ask"]: ({body}) => { sent.push(body!); return {body:{}}; },
    },
  });
  await app.waitFor(docs[0].title);
  return { app, sent, lookups, writes };
}

test("workspace layouts prioritize different tools without reloading or sending the draft", async () => {
  const { app, sent, lookups, writes } = await launch({mode:"invalid", mixed:true});
  expect(app.count("label:侧栏 Studio")).toBe(1);
  expect(app.count("label:查看学习进度")).toBe(1);
  expect(app.count("审阅稿")).toBe(0);
  await app.type("id:workspace-question", "未发送的思路");
  await app.press("label:勾选 第 1 章");
  await app.press("label:科研模式");
  await app.waitFor("研读对话");
  expect(app.storage()["gewu.workspace-mode"]).toBe("research");
  expect(app.count("label:研读已选资料")).toBe(1);
  expect(app.count("审阅稿")).toBe(1);
  expect(app.count("label:侧栏 Studio")).toBe(0);
  expect(app.count("label:查看学习进度")).toBe(0);
  expect(app.value("id:side-question")).toBe("未发送的思路");
  expect(app.count("id:workspace-question")).toBe(0);
  const top = (title: string) => app.layout("label:打开 " + title)!.y;
  expect(top("文献.pdf")).toBeLessThan(top("第 1 章"));
  await app.press("label:工作模式");
  await app.waitFor("id:workspace-question");
  expect(app.count("id:inspector-scroll")).toBe(0);
  expect(app.count("审阅稿")).toBe(0);
  expect(app.count("写笔记")).toBe(0);
  expect(app.count("新建笔记")).toBe(1);
  expect(app.count("label:查看学习进度")).toBe(0);
  expect(top("第 1 章")).toBeLessThan(top("文献.pdf"));
  expect(app.value("id:workspace-question")).toBe("未发送的思路");
  expect(app.count("label:取消选用 第 1 章")).toBe(0);
  await app.press("label:切换右栏");
  expect(app.value("id:side-question")).toBe("未发送的思路");
  await app.press("label:学习模式");
  expect(app.count("label:侧栏 Studio")).toBe(1);
  expect(app.value("id:workspace-question")).toBe("未发送的思路");
  await app.press("label:工作模式");
  expect(app.value("id:side-question")).toBe("未发送的思路");
  expect(app.storage()["gewu.workspace-mode"]).toBe("work");
  expect([...sent,...lookups,...writes]).toHaveLength(0);
});

test("switching around an unsaved note preserves its editor and open notebook", async () => {
  const { app, sent, writes } = await launch({mode:"work"});
  expect(app.count("id:inspector-scroll")).toBe(0);
  await app.press("label:打开 第 1 章");
  await app.waitFor("id:note-editor");
  await app.type("id:note-editor", "未保存的想法");
  for (const name of ["科研","学习","工作"]) {
    await app.press("label:" + name + "模式");
    expect(app.value("id:note-editor")).toBe("打开了 n1未保存的想法");
    expect(app.count("label:切换笔记本 · 温习")).toBe(1);
    expect(app.count("label:放弃编辑")).toBe(1);
    expect(app.count("交互伴读")).toBe(name === "学习" ? 1 : 0);
  }
  expect([...sent,...writes]).toHaveLength(0);
});

test("the compact switcher preserves the visible pane and the saved mode across resizing", async () => {
  const { app, sent, writes } = await launch({mode:"research"});
  await app.waitFor("研读对话");
  await app.type("id:side-question", "继续编辑");
  await app.setViewport(390,740);
  await app.press("label:切换模式 · 科研模式");
  await app.press("label:工作模式");
  await app.waitFor("label:切换模式 · 工作模式");
  expect(app.value("id:workspace-question")).toBe("继续编辑");
  await app.setViewport(1440,920);
  expect(app.count("id:inspector-scroll")).toBe(0);
  expect(app.value("id:workspace-question")).toBe("继续编辑");
  await app.press("label:搜索资料或执行操作");
  await app.type("label:搜索命令或标题","切换到学习模式");
  await app.keyboard.press("enter");
  await app.waitFor("label:侧栏 Studio");
  expect(app.storage()["gewu.workspace-mode"]).toBe("study");
  expect([...sent,...writes]).toHaveLength(0);
});

test("switching layouts parks a Studio card draft without publishing or clearing it", async () => {
  const { app, sent, writes } = await launch();
  await app.press("制作卡片");
  await app.type("label:卡片正面", "定义");
  await app.type("label:卡片背面", "草稿");
  await app.press("label:科研模式");
  expect(app.count("label:卡片正面")).toBe(0);
  expect(app.count("id:side-composer")).toBe(1);
  await app.press("label:工作模式");
  expect(app.count("label:卡片背面")).toBe(0);
  await app.press("label:学习模式");
  expect(app.value("label:卡片正面")).toBe("定义");
  expect(app.value("label:卡片背面")).toBe("草稿");
  expect([...sent,...writes]).toHaveLength(0);
});

test("the smallest title bar leaves room for native window buttons without an orphan chevron", async () => {
  const { app } = await launch();
  for (const width of [182,220,252,288]) {
    await app.setViewport(width,720);
    expect(app.count("label:切换笔记本 · 温习")).toBe(0);
    const mode = app.layout("id:mode-trigger")!;
    const search = app.layout("label:搜索资料或执行操作")!;
    const end = app.layout("label:切换右栏")!;
    expect(mode.x + mode.width).toBeLessThanOrEqual(search.x);
    expect(end.x + end.width).toBeLessThanOrEqual(width);
  }
});

test("compact source names retain searchable extensions without changing titles or duplicating suffixes", async () => {
  const note = docs[0], md = { ...note, title: "复习.MD" }, pdf = { ...note, kind: "file", title: "讲义.pdf" };
  expect([book, note, md, pdf].map(documentName)).toEqual(["温习", "第 12 章.md", "复习.MD", "讲义.pdf"]);
  expect(visibleSources([book, note, md, pdf], ".md", "全部")).toEqual([note, md]);
  expect(visibleSources([book, note, md, pdf], "Markdown", "笔记")).toEqual([note, md]);
  expect(visibleSources([book, note, md, pdf], ".PDF", "文档")).toEqual([pdf]);
  const { app } = await launch();
  await app.waitFor("第 12 章.md");
  expect(app.texts().includes("MD")).toBe(false);
  expect(app.texts().some((v) => v.includes("阅读  ·  ") || v.includes("Markdown  ·  版本"))).toBe(false);
  expect(note.title).toBe("第 12 章");
});

test("one multiline composer follows the active pane and leaves its draft and selection intact", async () => {
  const { app, sent } = await launch();
  await app.type("id:workspace-question", "第一行");
  await app.press("label:侧栏对话");
  await app.waitFor("id:side-question");
  expect(app.count("id:workspace-question")).toBe(0);
  expect(app.value("id:side-question")).toBe("第一行");
  await app.type("id:side-question", "\n第二行");
  await app.press("label:取消选用 第 12 章");
  expect(app.count("label:取消选用 第 12 章")).toBe(0);
  for (const w of [1250, 980, 780]) {
    if (w === 780) await app.press("label:切换左栏");
    await app.setViewport(w,760);
    const editor = app.layout("id:side-composer")!;
    const send = app.layout("id:composer-send")!;
    expect(editor.y + editor.height).toBeGreaterThan(725);
    expect(send.x + send.width).toBeLessThanOrEqual(w);
    expect(send.clipped).toBe(false);
  }
  await app.press("label:侧栏 Studio");
  await app.waitFor("id:workspace-question");
  expect(app.value("id:workspace-question")).toBe("第一行\n第二行");
  expect(sent).toHaveLength(0);
});

test("display order is numeric, stable and separate from the selected source snapshot", () => {
  const first = docs[0];
  const list = [...docs, {...docs[1],id:"repeat"}];
  expect(orderByTitle(list).map((d)=>d.id)).toEqual(["n1","n2","n3","n4","n5","n8","repeat","n12"]);
  expect(list[0]).toBe(first);
});

test("the library shortcut shows documents first and opens the highlighted item by identity", async () => {
  const { app, sent } = await launch();
  await app.press("查找全部");
  await app.waitFor("label:搜索命令或标题");
  expect(app.count("快捷操作")).toBe(0);
  await app.keyboard.press("down");
  await app.keyboard.press("enter");
  await app.waitFor("打开了 n2");
  expect(sent).toHaveLength(0);
});

test("a local content lookup keeps the question draft and restricts results even when a model is configured", async () => {
  const { app, lookups, sent, writes } = await launch();
  await app.press("label:勾选 第 8 章");
  await app.type("id:workspace-question","稍后再问模型");
  await app.press("label:搜索资料或执行操作");
  await app.type("label:搜索命令或标题","导数");
  await app.keyboard.press("enter");
  await app.waitFor("“导数”  ·  1 条结果");
  expect(app.value("id:workspace-question")).toBe("稍后再问模型");
  expect(lookups.map((q)=>JSON.parse(q))).toEqual([{book:"b",text:"导数",archived:false}]);
  expect([...sent,...writes]).toHaveLength(0);
});

test("Studio multiple choice presents checked states and submits sorted indices without the scratch pad", async () => {
  const { app, writes } = await launch();
  await app.press(quiz.topic);
  await app.waitFor("选出集合中的全部元素。");
  await app.press("label:C. 丙");
  await app.press("label:A. 甲");
  expect(app.accessibility("label:B. 乙")?.checked).toBe("false");
  expect(app.accessibility("label:C. 丙")?.checked).toBe("true");
  await app.type("label:演算草稿","我的草稿");
  await app.press("提交答案");
  await app.waitFor("回答正确");
  expect(writes.map((s)=>JSON.parse(s).command)).toEqual([{op:"submit",activity:quiz.id,reply:[0,2]}]);
});

test("Studio draft review recognizes all exercise variants without disclosing unrecognized data", () => {
  expect(reviewDetails({...exercise,answers:[0,2]})?.key).toBe("答案  A、C");
  expect(reviewDetails({...exercise,answers:[4]})).toBe(undefined);
  expect(reviewDetails({kind:"fill",accepted:["bit","BIT"]})?.key).toBe("可接受的答案  bit、BIT");
  expect(reviewDetails({kind:"flashcard",back:"端口"})?.key).toBe("背面  端口");
  expect(reviewDetails({kind:"polynomial",coefficients:[2,1,3],x:2,tolerance:0.01})?.key).toContain("参考值  16");
  expect(reviewDetails({kind:"future",payload:"extra"})).toBe(undefined);
  expect(reviewDetails(null)).toBe(undefined);
});

test("a single-choice activity changes radio selection, reveals the key only after submission, then clears it", async () => {
  const { app, writes } = await launch({single:true});
  await app.press(quiz.topic);
  await app.waitFor("单选题");
  expect(app.enabled("label:提交答案")).toBe(false);
  expect(app.accessibility("id:studio-choice-0")?.role).toBe("radio");
  await app.press("id:studio-choice-2");
  await app.press("id:studio-choice-0");
  expect(app.accessibility("id:studio-choice-2")?.checked).toBe("false");
  expect(app.accessibility("id:studio-choice-0")?.checked).toBe("true");
  expect(app.count("参考答案  B. 乙")).toBe(0);
  await app.press("提交答案");
  await app.waitFor("参考答案  B. 乙");
  expect(app.texts()).toContain("只有乙符合条件。");
  expect(writes.map((s)=>JSON.parse(s).command)).toEqual([{op:"submit",activity:quiz.id,reply:[0]}]);
  await app.press("再练一次");
  expect(app.enabled("label:提交答案")).toBe(false);
  expect(app.count("参考答案  B. 乙")).toBe(0);
});

test("appearance follows system changes until explicitly set, without replacing the question draft", async () => {
  const { app, sent, writes } = await launch();
  const surface = () => app.viewStyle("id:source-surface")?.backgroundColor;
  const light = surface();
  expect(!!light).toBe(true);
  await app.type("id:workspace-question","未发送");
  await app.setColorScheme("dark");
  await app.waitFor("label:切换到浅色外观");
  const dark = surface();
  expect(dark).not.toBe(light);
  await app.press("label:切换到浅色外观");
  expect(surface()).toBe(light);
  expect(app.storage()["gewu.appearance"]).toBe("light");
  await app.setColorScheme("light");
  await app.setColorScheme("dark");
  expect(surface()).toBe(light);
  expect(app.value("id:workspace-question")).toBe("未发送");
  await app.press("label:工作空间设置");
  await app.press("label:跟随系统");
  expect(surface()).toBe(dark);
  expect(app.storage()["gewu.appearance"]).toBe("system");
  expect([...sent,...writes]).toHaveLength(0);
});

test("settings share the archive footer and stay reachable when the source panel is hidden", async () => {
  const { app, sent, writes } = await launch();
  const settings = "label:工作空间设置";
  const checkFooter = (other: string) => {
    expect(app.count(settings)).toBe(1);
    const sidebar = app.layout("id:source-surface")!;
    const gear = app.layout(settings)!;
    const action = app.layout("label:" + other)!;
    expect(gear.clipped).toBe(false);
    expect(gear.x).toBeGreaterThanOrEqual(action.x + action.width);
    expect(gear.x + gear.width).toBeLessThanOrEqual(sidebar.x + sidebar.width);
    expect(Math.abs(gear.y - action.y)).toBeLessThan(2);
    expect(sidebar.y + sidebar.height - gear.y - gear.height).toBeLessThan(16);
  };
  checkFooter("归档");
  await app.drag("label:调整工作区分栏 >> nth=0", { x: -90, y: 0 });
  checkFooter("写笔记");
  await app.press("label:归档");
  await app.waitFor("label:返回列表");
  checkFooter("返回列表");
  await app.press(settings);
  await app.waitFor("label:关闭工作空间设置");
  await app.press("label:关闭工作空间设置");
  await app.press("label:收起资料栏");
  expect(app.count(settings)).toBe(1);
  expect(app.layout(settings)!.y).toBeLessThan(48);
  await app.press(settings);
  await app.waitFor("label:关闭工作空间设置");
  expect([...sent, ...writes]).toHaveLength(0);
});

test("the local dark preference survives launch, and the narrow title bar has separate pointer targets", async () => {
  const { app } = await launch({appearance:"dark"});
  await app.waitFor("label:切换到浅色外观");
  for (const w of [320,390,480,730,945]) {
    await app.setViewport(w,700);
    const targets = ["切换笔记本 · 温习", ...(app.count("id:mode-trigger") ? ["切换模式 · 学习模式"] : ["科研模式","工作模式","学习模式"]), "搜索资料或执行操作"];
    if (!app.count("id:source-surface")) targets.push("工作空间设置");
    targets.push("切换左栏","切换右栏");
    expect(app.count("label:工作空间设置")).toBe(1);
    let end=0;
    for (const title of targets) {
      const rect = app.layout("label:"+title)!;
      expect(rect.x).toBeGreaterThanOrEqual(end-1);
      end=rect.x+rect.width;
    }
    expect(end).toBeLessThanOrEqual(w);
  }
});
