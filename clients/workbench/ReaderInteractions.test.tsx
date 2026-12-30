import { expect, open, test } from "nsh/test";
import { endpoint, type Part, type ReadingSource } from "./sdk";
import {
  blocks, columnWidth, displayCell, orderByManifest, printedMatch, sheetLocation, slideHeadings,
  wordWindows, type SheetView,
} from "./office";
import { sheetData, wordEquations } from "./passages";
import { agentBoard, agentChecks, diagramFormat } from "./agentBoard";
import { slideOutline } from "./SlideDocument";
import { paint, vectorImage } from "./VectorImage";

const book = { id: "b", book: "b", kind: "book", title: "复习", rev: 1 };
const docs = ["docx","pptx","xlsx"].map((id) => ({ id, book: "b", title: "讲义."+id, kind: "file", rev: 3 }));
const part = (part: number, text: string): Part => ({ part, text, label: "Section " + (part+1) });
const equation: Part = {
  ...part(3,"计算 $x^2$"),metadata:{layout:"docx.flow.v1",runs:[{start:7,end:12,math:true,bold:false,italic:false}]},
};
const data = {
  docx: [part(0,"主标题"),part(1,"bit 保存状态。"),part(2,"sbit 绑定位地址。"),equation],
  pptx: [part(0,"页眉\n端口"),part(1,"页眉\n事件")],
  xlsx: [part(0,"A1=科目\tB1=完成率\t\nA2=数学\tB2=0.875\t\nA3=英语\t\n")],
};
const deck = [{part:1,label:"幻灯片 1"},{part:0,label:"幻灯片 2"}];
const sheetTabs = [{part:0,label:"进度"}];
const sheet: SheetView = {
  kind:"sheet",part:0,assets:[],omitted:0,tabs:sheetTabs,date1904:false,
  styles:[{bold:false,format:{kind:"percent",digits:1}},{bold:true,format:{kind:"date"}}],
  cells:{ B2:{style:0,kind:"number",formula:false}, C2:{style:1,kind:"number",formula:true} },
  merged:[],widths:[{first:2,last:3,width:132}],
};

test("Office display order, dates, rates and lookups retain exact original identities", () => {
  const sorted = orderByManifest(docs[1].title,data.pptx,deck);
  expect(sorted.map((p) => p.part)).toEqual([1,0]);
  expect(slideHeadings(sorted)).toEqual(["事件","端口"]);
  expect(data.pptx[0].label).toBe("Section 1");
  const original = sheetData(data.xlsx[0])!;
  expect(columnWidth(sheet,"B")).toBe(132);
  expect(displayCell(sheet,"B2","0.875").text).toBe("87.5%");
  expect(displayCell(sheet,"C2","60").text).toBe("1900-02-29");
  expect(displayCell({...sheet,date1904:true},"C2","0").text).toBe("1904-01-01");
  expect(displayCell(sheet,"C2","").text).toBe("未缓存");
  expect(sheetLocation(original,"B2=0.875")).toEqual({row:1,column:2});
  expect(sheetLocation(original,"B2=87.5%")).toBe(undefined);
  expect(sheetLocation(original,"B3=")).toBe(undefined);
  expect(sheetLocation(original,"A2=数学\tB2=0.875")).toEqual({row:1});
});

test("Word keeps rows together, raw text is unstyled and repeated print hits are refused", () => {
  const items = Array.from({length:75},(_,i) => ({
    ...part(i,"格"+i),metadata:{ cell:{ table:1,row:Math.floor(i/3),column:i%3,span:1 } },
  }));
  expect(wordWindows(items)).toEqual([0,63]);
  expect(blocks(items,0,63)[0].rows?.length).toBe(21);
  expect(blocks(items,0,63,undefined,true)[0].entry?.part.metadata).toBe(null);
  const words = [{text:"保存"},{text:"状态"}];
  expect(printedMatch([part(9,"bit 保存  状态。")],words)).toEqual({index:0,quote:"保存  状态"});
  expect(printedMatch([part(1,"保存状态"),part(2,"保存  状态")],words)).toBe(undefined);
  expect(printedMatch([part(1,"保存状态保存状态")],words)).toBe(undefined);
});

async function launch(model = true, response = "请检查两条依据。", ready = true, windows = false) {
  const previews: string[] = [], started: string[] = [], stops: string[] = [], prints: string[] = [], notes: string[] = [];
  const sources: ReadingSource[] = [], settings: string[] = [];
  const job = { id:"j",created:1760000000,prompt:"对比一下",state:"running" };
  const status = () => ({ ...job,steps: (job.state === "done" ? ["planner","researcher","tutor","reviewer"] : ["planner"])
    .map((step) => ({step,state:job.state === "done" ? "done" : "running"})) });
  const app = await open("./App.tsx",{
    width:1440,height:960,clock:{},platform:windows ? "windows" : undefined,
    network:{
      ["POST "+endpoint+"status"]:{ body:{session:"r",demo:true,model:model?"fixture":null,ai_config:true} },
      ["POST "+endpoint+"ai-config"]:({body})=>{
        const req=JSON.parse(body!);
        if(req.op==="save") settings.push(body!);
        return {body:{provider:req.provider ?? "openai",model:req.model ?? "",has_key:false,key_source:"none",
          base_url:req.base_url ?? "http://localhost:1234/v1",
          endpoint:req.provider==="gemini" ? "https://generativelanguage.googleapis.com/v1beta/models/fixture-gemini:generateContent" : "http://localhost:1234/v1/chat/completions"}};
      },
      ["POST "+endpoint+"changes"]:{open:true},
      ["POST "+endpoint+"list"]:{body:[book]},
      ["POST "+endpoint+"checkpoint"]:{body:[]},
      ["POST "+endpoint+"layout"]:{body:{book:null,generation:0,layout:null}},
      ["POST "+endpoint+"snapshot"]:{body:{cursor:"0",books:[book],items:docs,drafts:[],plan:[],
        progress:{attempts:0,earned:0,possible:0}}},
      ["POST "+endpoint+"query"]:({body})=>{
        const request=JSON.parse(body!);
        if (request.op==="links") return {body:[]};
        if (request.op==="parts") return {body:data[request.id as keyof typeof data].filter((p) => p.part>=request.offset)};
        if (request.op==="thread") return {body:[{id:job.id,context:{sources}}]};
        if (request.op==="reading_note_preview") {
          notes.push(body!);
          return {body:{title:"笔记",markdown:"本地草稿",approval_digest:"checked"}};
        }
        if (request.id===job.id) return {body:{id:job.id,book:"b",rev:1,title:"研读",
          content:{kind:"chat",prompt:job.prompt,response}}};
        return {body:{ ...docs.find((d) => d.id===request.id),content:{kind:"file"} }};
      },
      ["POST "+endpoint+"office-order"]:({body})=>({body:JSON.parse(body!).id==="pptx"?deck:sheetTabs}),
      ["POST "+endpoint+"office"]:({body})=>{
        const req=JSON.parse(body!);
        const base={part:req.part,assets:[],omitted:0};
        if (req.id==="docx") return {body:{...base,kind:"word",paragraphs:[],outline:[{part:1,level:2}]}};
        if (req.id==="xlsx") return {body:sheet};
        return {body:{...base,kind:"slide",width:960,height:540,fill:"#FFF",tabs:deck,
          shapes:[{x:100,y:196,w:240,h:0,kind:"line",anchor:"center",endArrow:true,stroke:"#3a67ee",lines:[]},
            {x:382,y:251,w:168,h:126,kind:"ellipse",anchor:"center",fill:"#F8A2F0",lines:[]},
            {x:20,y:20,w:420,h:150,kind:"rect",anchor:"center",
            lines:[{text:req.part===1?"事件":"端口",size:28,align:"left",bold:true}]}]}};
      },
      ["POST "+endpoint+"office-print"]:({body})=>{
        prints.push(body!);
        return {body:{index:0,pages:1,width:600,height:760,src:"",rotation:0,x:0,y:0,
          words:[{line:1,left:10,right:98,top:10,bottom:35,text:"bit 保存状态。"}]}};
      },
      ["POST "+endpoint+"agent-preview"]:({body})=>{
        const requested=JSON.parse(body!);
        previews.push(body!);
        sources.splice(0,sources.length,...requested.context.sources);
        return {body:{request:job.id,provider:"openai",model:"fixture",ready,max_calls:4,max_tools:4,expires:4000000000,
          endpoint:"http://localhost:8901",payload:{instruction:requested.prompt,
            evidence:{sources:sources.map((s)=>({...s,text:s.quote,title:docs.find((d)=>d.id===s.id)!.title}))}}}};
      },
      ["POST "+endpoint+"agent-start"]:({body})=>{started.push(body!);return {body:{id:job.id,state:"queued"}};},
      ["POST "+endpoint+"agent-status"]:()=>({body:status()}),
      ["POST "+endpoint+"agent-list"]:()=>({body:[job]}),
      ["POST "+endpoint+"agent-cancel"]:({body})=>{stops.push(body!);job.state="cancelled";return {body:status()};},
    }
  });
  await app.waitFor(docs[0].title);
  return { app, job, previews, started, stops, prints, notes, sources, settings };
}

test("setting up Gemini preserves the review draft and never carries over a different endpoint or credential",async()=>{
  const {app,previews,started,settings,sources}=await launch(false);
  await app.press("讲义.docx");
  await app.press("label:选择第 2 段");
  await app.press("Agent");
  await app.press("图解清单");
  await app.clear("id:agent-question");
  await app.type("id:agent-question","这个声明的用途是什么？");
  await app.press("配置模型");
  await app.waitFor("当前实际请求地址：http://localhost:1234/v1/chat/completions");
  await app.type("id:ai-key-input","fixture-unsaved");
  await app.press("Gemini");
  await app.waitFor("Google Gemini · 原生接口");
  expect(app.count("id:ai-baseurl-input")).toBe(0);
  expect(app.value("id:ai-model-input")).toBe("gemini-helium");
  await app.clear("id:ai-model-input");
  await app.type("id:ai-model-input","fixture-gemini");
  await app.press("保存模型配置");
  await app.waitFor("模型配置已保存，立即生效");
  expect(JSON.parse(settings[0])).toEqual({op:"save",provider:"gemini",protocol:"gemini",model:"fixture-gemini",base_url:"",clear_key:false});
  await app.press("label:关闭工作空间设置");
  await app.waitFor("id:agent-question");
  expect(app.value("id:agent-question")).toBe("这个声明的用途是什么？");
  expect(previews).toHaveLength(0);
  await app.press("预览 Agent 任务");
  await app.waitFor("确认调用 Agent");
  expect(JSON.parse(previews[0]).prompt).toBe("这个声明的用途是什么？"+diagramFormat);
  expect(sources[0].quote).toBe("bit 保存状态。");
  expect(started).toHaveLength(0);
});

test("equations are copied on request and can also be inserted without a clipboard",async()=>{
  expect(wordEquations(equation,"计算")).toBe(undefined);
  expect(wordEquations(equation,"$x^2$")).toBe("$x^2$");
  const {app,notes,previews}=await launch(false);
  await app.press("讲义.docx");
  await app.press("label:选择第 4 段");
  await app.press("复制含公式原文");
  expect(app.clipboard()).toBe(equation.text);
  await app.keyboard.press("alt+n");
  await app.waitFor("id:reading-note-memo");
  await app.type("id:reading-note-memo","由此得出 ");
  await app.press("插入原文公式");
  expect(app.value("id:reading-note-memo")).toBe("由此得出 $x^2$");
  await app.press("预览笔记");
  await app.waitFor("确认保存笔记");
  expect(JSON.parse(notes[0]).plan.memo).toBe("由此得出 $x^2$");
  expect(previews).toHaveLength(0);
});

test("keyboard, Word outline and optional local print do not start a model or a converter on open",async()=>{
  const {app,previews,prints}=await launch(false);
  await app.press("讲义.docx");
  await app.waitFor("目录");
  await app.press("目录");
  await app.press("第 2 段");
  await app.press("label:打印预览");
  await app.waitFor("生成本地预览");
  expect(prints).toHaveLength(0);
  await app.press("生成本地预览");
  await app.waitFor("label:下一预览页");
  expect(JSON.parse(prints[0])).toEqual({id:"docx",book:"b",rev:3,local_print:true,index:0});
  await app.press("label:切换到文字版");
  await app.waitFor("id:pdf-word-0");
  await app.press("id:pdf-word-0");
  await app.waitFor("定位第 2 段");
  await app.press("label:查看原页");
  await app.waitFor("id:pdf-page");
  await app.waitFor("定位第 2 段");
  expect(prints.length).toBe(1);
  await app.press("返回阅读");
  await app.keyboard.press("alt+r");
  await app.waitFor("退出专注");
  await app.keyboard.press("alt+a");
  await app.waitFor("连接模型后可启动 Agent");
  expect(app.texts()).toContain("讲义.docx · 第 2 段");
  expect(app.enabled("id:agent-preview")).toBe(false);
  await app.press("使用本地伴读");
  await app.waitFor("本地整理并自测");
  expect(previews).toHaveLength(0);
});

test("Agent preview is read-only, uses ordered slides, follows live steps and keeps the answer beside source two",async()=>{
  const {app,job,previews,started,notes,sources}=await launch();
  await app.press("讲义.docx");
  await app.waitFor("label:选择第 2 段");
  await app.press("label:选择第 2 段");
  await app.press("id:reader-agent");
  await app.press("选资料");
  await app.press("label:选择资料 讲义.pptx");
  await app.press("幻灯片 1");
  await app.press("添加这段原文");
  await app.clear("id:agent-question");
  await app.type("id:agent-question",job.prompt);
  await app.press("预览 Agent 任务");
  await app.waitFor("确认调用 Agent");
  expect(started).toHaveLength(0);
  expect(sources).toEqual([
    {id:"docx",rev:3,part:1,quote:"bit 保存状态。"},
    {id:"pptx",rev:3,part:1,quote:"页眉\n事件"},
  ]);
  expect(JSON.parse(previews[0]).prompt).toBe(job.prompt);
  await app.press("确认调用 Agent");
  await app.waitFor("正在规划");
  expect(started.map((s)=>JSON.parse(s))).toEqual([{request:job.id,allow_cloud:true}]);
  job.state="done";
  await app.clock!.runFor(800);
  await app.waitFor("4 / 4 步");
  await app.waitFor("label:查看来源 2");
  await app.press("label:查看来源 2");
  await app.waitFor("id:slide-canvas");
  expect(app.texts()).toContain("请检查两条依据。");
  await app.press("label:从 Agent 回答写笔记");
  await app.waitFor("Agent 回答 · 供写作时参考");
  await app.type("id:reading-note-memo","自己的解释");
  await app.press("预览笔记");
  await app.waitFor("确认保存笔记");
  const plan=JSON.parse(notes[0]).plan;
  expect(plan.source).toEqual(sources[1]);
  expect(plan.memo).toBe("自己的解释");
  expect(app.count("预览研究笔记")).toBe(0);
  expect(started).toHaveLength(1);
});

test("slide vectors mirror arrowheads and keep the drawing bounded and self-contained", () => {
  const line = { kind:"line",x:0,y:0,w:120,h:0,endArrow:true,anchor:"center",lines:[] } as const;
  const flipped = slideOutline({...line,lines:[],flipX:true},1,136,16);
  expect(flipped.path.startsWith("M128 8L8 8")).toBe(true);
  expect(flipped.path.split("M")).toHaveLength(4);
  const ellipse = slideOutline({...line,lines:[],kind:"ellipse",stroke:"#fff"},1,100,200);
  expect(ellipse.path.split("A")).toHaveLength(3);
  expect(ellipse.path.endsWith("Z")).toBe(true);
  expect(paint("#398cf2")).toBe("#398cf2");
  expect(paint("url(#pattern)")).toBe("none");
  expect(paint('#fff" opacity="0')).toBe("none");
  const svg = decodeURIComponent(vectorImage(5000,2500,""));
  expect(svg).toContain('width="448" height="224"');
  expect(svg).toContain('viewBox="0 0 5000 2500"');
});

test("Windows slide vectors preserve text selection and opening a note is local", async () => {
  const {app,previews,started}=await launch(false, undefined, true, true);
  await app.press("讲义.pptx");
  await app.waitFor("id:slide-canvas");
  await app.press("label:选择文本框 事件");
  await app.press("label:边读边写");
  await app.waitFor("id:reading-note-memo");
  expect([...previews,...started]).toHaveLength(0);
});

test("only selected slide text is sent, and an in-progress review can be stopped and revisited",async()=>{
  const {app,started,stops,sources}=await launch();
  await app.press("讲义.pptx");
  await app.waitFor("label:选择文本框 事件");
  await app.press("label:选择文本框 事件");
  await app.press("Agent");
  await app.press("预览 Agent 任务");
  await app.press("确认调用 Agent");
  await app.waitFor("停止任务");
  expect(sources).toEqual([{id:"pptx",rev:3,part:1,quote:"事件"}]);
  await app.press("停止任务");
  await app.waitFor("已停止");
  expect(stops.map((s)=>JSON.parse(s))).toEqual([{book:book.id,request:"j"}]);
  await app.press("任务记录");
  await app.press("已停止");
  await app.waitFor("新建任务");
  expect(started).toHaveLength(1);
});

test("picking an Excel percentage sends its address and raw value, never a neighbouring row",async()=>{
  const {app,sources}=await launch();
  await app.press("讲义.xlsx");
  await app.waitFor("87.5%");
  await app.press("label:选择单元格 B2");
  await app.press("id:reader-agent");
  await app.press("预览 Agent 任务");
  await app.waitFor("确认调用 Agent");
  expect(sources).toEqual([{id:"xlsx",rev:3,part:0,quote:"B2=0.875"}]);
});

test("clicking a blank cell never widens to the entire Excel row, even at narrow widths",async()=>{
  const {app,previews}=await launch();
  await app.press("讲义.xlsx");
  await app.waitFor("87.5%");
  await app.press("label:选择单元格 B3");
  await app.setViewport(464,822);
  await app.press("id:reader-agent");
  await app.waitFor("引用原文  0 / 16");
  expect(app.enabled("id:agent-preview")).toBe(false);
  expect(previews).toHaveLength(0);
});

test("a compact reader can select a second passage without losing the Agent draft",async()=>{
  const {app,sources,started}=await launch();
  await app.press("讲义.docx");
  await app.press("label:选择第 2 段");
  await app.press("Agent");
  await app.setViewport(390,760);
  await app.clear("id:agent-question");
  await app.type("id:agent-question","对比这两段");
  await app.press("回到原文继续选段");
  await app.press("label:选择第 3 段");
  await app.press("返回 Agent");
  await app.press("加入当前选文");
  expect(app.value("id:agent-question")).toBe("对比这两段");
  await app.press("预览 Agent 任务");
  await app.waitFor("确认调用 Agent");
  expect(sources.map((s)=>s.quote)).toEqual(["bit 保存状态。","sbit 绑定位地址。"]);
  expect(started).toHaveLength(0);
});

test("a missing cloud key points to settings without creating a failed run",async()=>{
  const {app,started}=await launch(true,"",false);
  await app.press("讲义.docx");
  await app.press("label:选择第 2 段");
  await app.press("Agent");
  await app.press("预览 Agent 任务");
  await app.waitFor("配置 API Key");
  expect(app.count("确认调用 Agent")).toBe(0);
  await app.press("配置 API Key");
  await app.waitFor("为本次研读选择模型");
  expect(app.count("检查数据库完整性")).toBe(0);
  expect(started).toHaveLength(0);
});

test("a long task can be read to its last character during a review", async () => {
  const {app,job,started}=await launch();
  job.prompt = "请区分状态和端口。".repeat(23) + "最后出一道题。";
  await app.press("讲义.docx");
  await app.waitFor("目录");
  await app.press("Agent");
  await app.clear("id:agent-question");
  await app.type("id:agent-question",job.prompt);
  await app.press("预览 Agent 任务");
  await app.press("确认调用 Agent");
  await app.waitFor("展开完整问题");
  await app.press("展开完整问题");
  await app.waitFor("收起问题");
  expect(app.texts()).toContain(job.prompt);
  expect(started).toHaveLength(1);
});

test("an expired preview must be refreshed or revised, never run directly",async()=>{
  const {app,previews,started}=await launch();
  await app.press("讲义.docx");
  await app.waitFor("目录");
  await app.press("Agent");
  await app.press("预览 Agent 任务");
  await app.waitFor("确认调用 Agent");
  await app.clock!.fastForward(301000);
  await app.waitFor("本次预览已过期。");
  expect(app.enabled("label:确认调用 Agent")).toBe(false);
  expect(app.count("慢速模型用 15 分钟")).toBe(0);
  await app.press("重新预览");
  await app.waitFor("确认调用 Agent");
  expect(app.enabled("label:确认调用 Agent")).toBe(true);
  expect(previews).toHaveLength(2);
  expect(previews[1]).toBe(previews[0]);
  await app.press("返回修改");
  expect(app.enabled("id:agent-preview")).toBe(true);
  expect(started).toHaveLength(0);
});

const outline = "# 易错点\n\n## 变量\n记录状态。\n> bit 保存状态\n\n## 用途\n留意何时触发。\n> 事件";
test("diagram points require literal, unique evidence and ignore fake or fenced citations",()=>{
  const sources=[
    {id:"n",rev:1,part:1,quote:"章节 bit 保存状态。"},
    {id:"f",rev:2,part:0,quote:"章节 事件"},
  ];
  const board=agentBoard(outline+"\n## 猜测\n来源 1\n> 未出现\n## 重复\n来源 2\n> 章节",sources)!;
  expect(board.partial).toBe(true);
  expect(board.points.map((p)=>p.source)).toEqual([0,1]);
  expect(agentChecks([{...board.points[0],label:"[!]\n*标题*"}],[0])).toBe("- [x] \\[\\!\\] \\*标题\\*");
  expect(agentBoard("```md\n"+outline+"\n```",sources)).toBe(undefined);
  expect(agentBoard(outline,[...sources,sources[1]])).toBe(undefined);
});

test("multi-source diagram, checklist, exact slide jump and note are one completed review",async()=>{
  const {app,job,started,notes,previews}=await launch(true,outline);
  await app.press("讲义.docx");
  await app.press("label:选择第 2 段");
  await app.press("Agent");
  await app.press("选资料");
  await app.press("label:选择资料 讲义.pptx");
  await app.press("幻灯片 1");
  await app.press("添加这段原文");
  await app.press("图解清单");
  await app.clear("id:agent-question");
  await app.type("id:agent-question","请解释位变量");
  await app.press("预览 Agent 任务");
  expect(JSON.parse(previews[0]).prompt).toBe("请解释位变量"+diagramFormat);
  job.state="done";
  await app.press("确认调用 Agent");
  await app.waitFor("要点图");
  await app.press("复习清单");
  await app.press("id:guide-check-1");
  await app.waitFor("已复习 1 / 2");
  await app.press("定位原文");
  await app.waitFor("id:slide-canvas");
  expect(app.texts()).toContain("留意何时触发。");
  await app.press("label:从 Agent 回答写笔记");
  await app.waitFor("用途　留意何时触发。");
  await app.press("label:展开或收起 Agent 回答");
  await app.waitFor("收起");
  await app.press("label:展开或收起 Agent 回答");
  await app.press("插入复习清单");
  expect(app.value("id:reading-note-memo")).toBe("- [ ] 变量\n- [x] 用途");
  await app.press("预览笔记");
  await app.waitFor("确认保存笔记");
  expect(JSON.parse(notes[0]).plan.source).toEqual({id:"pptx",rev:3,part:1,quote:"事件"});
  expect(started).toHaveLength(1);
});

test("command palette opens Word from a narrow window, cancels and launches Agent without sending",async()=>{
  const {app,previews,started,prints}=await launch();
  await app.setViewport(390,720);
  await app.keyboard.press("mod+k");
  await app.waitFor("label:搜索命令或标题");
  await app.type("label:搜索命令或标题","Excel");
  await app.keyboard.press("escape");
  expect(app.value("label:搜索命令或标题")).toBe("");
  await app.keyboard.press("escape");
  await app.waitFor("label:搜索命令或标题",{state:"gone"});
  await app.press("label:搜索资料或执行操作");
  expect(app.value("label:搜索命令或标题")).toBe("");
  await app.type("label:搜索命令或标题","word");
  await app.keyboard.press("enter");
  await app.waitFor("label:选择第 2 段");
  await app.press("label:选择第 2 段");
  await app.keyboard.press("mod+k");
  await app.type("label:搜索命令或标题","Agent");
  await app.keyboard.press("enter");
  await app.waitFor("id:agent-question");
  expect(app.texts()).toContain("讲义.docx · 第 2 段");
  expect([...started,...previews,...prints]).toHaveLength(0);
});

test("the native resize handle moves the document boundary without losing a selection",async()=>{
  const {app,started}=await launch();
  await app.press("讲义.docx");
  await app.press("label:选择第 2 段");
  const before=app.layout("id:source-navigation")!.width;
  await app.drag("label:调整工作区分栏 >> nth=0",{x:56,y:0});
  expect(app.layout("id:source-navigation")!.width).toBeGreaterThan(before+32);
  await app.press("label:边读边写");
  await app.waitFor("讲义.docx · 第 2 段");
  expect(started).toHaveLength(0);
});
