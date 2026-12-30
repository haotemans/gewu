import { expect, open, test } from "nsh/test";
import { endpoint, type ModelProfile } from "./sdk";

const book = { id: "b", book: "b", kind: "book", title: "物理", rev: 1 };
const note = { ...book, id: "n", kind: "note", title: "光学" };
const sample = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const imageBase = "https://api.openai.com/v1/images/generations";

async function launch(imagesReady = true, profiles?: ModelProfile[]) {
  const diagrams: string[] = [], saved: string[] = [], asks: string[] = [];
  const app = await open("./App.tsx", {
    width: 1360, height: 880, clock: {},
    network: {
      ["POST " + endpoint + "status"]: { body: { session: "ui", demo: false, model: "tutor", ai_config: true } },
      ["POST " + endpoint + "changes"]: { open: true },
      ["POST " + endpoint + "checkpoint"]: { body: [] },
      ["POST " + endpoint + "layout"]: { body: { book: book.id, generation: 0, layout: null } },
      ["POST " + endpoint + "snapshot"]: { body: { cursor: "1", books: [book], items: [note], drafts: [], plan: [],
        progress: { attempts: 0, earned: 0, possible: 0 } } },
      ["POST " + endpoint + "query"]: ({ body }) => {
        const req = JSON.parse(body!);
        return { body: req.id === "answer" ? { ...note, id: "answer", content: { kind: "chat", response: "光速随介质变化。" } }
          : { ...note, content: { kind: "note", text: "候选资料中的文字" } } };
      },
      ["POST " + endpoint + "ai-config"]: ({ body }) => {
        const req = JSON.parse(body!);
        if (req.op === "save") saved.push(body!);
        const image = req.op === "image-get" || req.provider === "images";
        const provider = req.provider ?? (image ? "images" : "openai");
        const prior = profiles?.find((v) => v.provider === provider);
        return { body: { provider, profiles, model: req.model ?? prior?.model ?? (profiles ? "" : image ? "diagram" : "tutor"),
          protocol: req.protocol ?? prior?.protocol ?? (image ? "images" : "chat"), base_url: req.base_url ?? prior?.base_url ?? "",
          has_key: !image || imagesReady || req.op === "save", key_source: !image || imagesReady || req.op === "save" ? "credential" : "none",
          endpoint: image ? imageBase : (prior?.base_url || "https://api.openai.com/v1") + "/chat/completions" } };
      },
      ["POST " + endpoint + "preview"]: ({ body }) => ({ body: { provider: "openai", model: "tutor", request: "chat-id",
        endpoint: "https://api.openai.com/v1/chat/completions", expires: 1900000000,
        payload: { instruction: JSON.parse(body!).prompt, evidence: { sources: [], memory: [], turns: [] } } } }),
      ["POST " + endpoint + "ask"]: ({ body }) => { asks.push(body!); return { body: { id: "answer" } }; },
      ["POST " + endpoint + "illustration"]: ({ body }) => {
        diagrams.push(body!);
        const req = JSON.parse(body!);
        return { body: req.op === "preview" ? { request: "image-id", endpoint: imageBase,
          payload: { prompt: req.prompt, n: 1, model: "diagram", size: "1024x1024" } } : { image: sample } };
      },
    },
  });
  await app.waitFor("光学");
  return { app, diagrams, saved, asks };
}

test("empty settings prefill all eight providers, compatible protocols and images without saving", async () => {
  const { app, saved, asks, diagrams } = await launch(false, []);
  await app.press("label:工作空间设置");
  await app.waitFor("当前实际请求地址：https://api.openai.com/v1/chat/completions");
  expect(app.count("旧版兼容配置")).toBe(0);
  expect(app.count("商汤日日新")).toBe(0);
  expect(app.value("id:ai-model-input")).toBe("gpt-5.4-mini");
  for (const [name, model] of [
    ["Responses", "gpt-5.4-mini"], ["Anthropic Messages", "claude-haiku-5-5"], ["Gemini 原生", "gemini-helium"],
    ["Chat Completions", "gpt-5.4-mini"], ["DeepSeek", "deepseek-flash"], ["通义千问", "qwen-plus"],
    ["Kimi", "kimi-k3.2-flash"], ["智谱 GLM", "glm-4.7-flash"], ["Claude", "claude-haiku-5-5"],
    ["Grok", "grok-4.7"], ["Gemini", "gemini-helium"],
  ] as const) {
    await app.press(name);
    expect(app.value("id:ai-model-input")).toBe(model);
    expect(app.value("id:ai-key-input")).toBe("");
  }
  await app.waitFor("请求地址：https://generativelanguage.googleapis.com/v1beta/models/gemini-helium:generateContent");
  await app.press("讲解图模型");
  await app.waitFor("OpenAI Images · 生图");
  expect(app.value("id:ai-model-input")).toBe("gpt-image-2.6-flare");
  expect(saved).toHaveLength(0);
  expect(asks).toHaveLength(0);
  expect(diagrams).toHaveLength(0);
});

test("saved model IDs win and restoring a default only edits the current model field", async () => {
  const { app, saved } = await launch(true, [
    { provider: "openai", model: "my-router", base_url: "https://gateway.example/v1" },
    { provider: "glm", model: "my-glm" },
    { provider: "images", model: "my-png" },
  ]);
  await app.press("label:工作空间设置");
  await app.waitFor("当前实际请求地址：https://gateway.example/v1/chat/completions");
  expect(app.value("id:ai-model-input")).toBe("my-router");
  await app.press("Anthropic Messages");
  expect(app.value("id:ai-model-input")).toBe("my-router");
  await app.type("id:ai-key-input", "example");
  const keyField = app.value("id:ai-key-input");
  await app.press("恢复默认");
  expect(app.value("id:ai-model-input")).toBe("claude-haiku-5-5");
  expect(app.value("id:ai-baseurl-input")).toBe("https://gateway.example/v1");
  expect(app.value("id:ai-key-input")).toBe(keyField);
  await app.press("智谱 GLM");
  expect(app.value("id:ai-model-input")).toBe("my-glm");
  expect(app.value("id:ai-key-input")).toBe("");
  await app.press("OpenAI / 兼容");
  expect(app.value("id:ai-model-input")).toBe("my-router");
  await app.press("讲解图模型");
  await app.waitFor("OpenAI Images · 生图");
  expect(app.value("id:ai-model-input")).toBe("my-png");
  await app.press("恢复默认");
  expect(app.value("id:ai-model-input")).toBe("gpt-image-2.6-flare");
  expect(saved).toHaveLength(0);
});

test("the eight primary profiles fit the panel and images leave the chat model intact", async () => {
  const { app, saved } = await launch();
  await app.press("label:工作空间设置");
  await app.waitFor("当前实际请求地址：https://api.openai.com/v1/chat/completions");
  for (const name of ["OpenAI / 兼容","Claude","Gemini","Grok","DeepSeek","通义千问","Kimi","智谱 GLM"]) {
    expect(app.texts()).toContain(name);
  }
  expect(app.count("商汤日日新")).toBe(0);
  await app.press("Responses");
  await app.press("保存模型配置");
  await app.waitFor("模型配置已保存，立即生效");
  expect(JSON.parse(saved[0]).protocol).toBe("responses");
  await app.type("id:ai-key-input","unsaved-fixture");
  await app.press("Claude");
  await app.waitFor("Anthropic Messages");
  expect(app.value("id:ai-key-input")).toBe("");
  await app.press("讲解图模型");
  await app.waitFor("OpenAI Images · 生图");
  await app.press("保存讲解图配置");
  await app.waitFor("讲解图配置已保存");
  expect(JSON.parse(saved[1])).toEqual({op:"save", provider:"images",protocol:"images",model:"diagram",base_url:"",clear_key:false});
  await app.press("label:关闭工作空间设置");
  await app.waitFor("tutor");
});

test("first image setup returns to the edited explanation without sending the prompt", async () => {
  const { app, diagrams, saved } = await launch(false);
  await app.press("label:添加资料与工具");
  await app.press("生成讲解图");
  await app.waitFor("配置讲解图模型");
  await app.clear("id:diagram-text");
  await app.type("id:diagram-text", "我想看折射角的变化");
  await app.press("配置讲解图模型");
  await app.waitFor("OpenAI Images · 生图");
  await app.type("id:ai-key-input", "fixture");
  await app.press("保存讲解图配置");
  await app.waitFor("diagram");
  expect(app.value("id:diagram-text")).toBe("我想看折射角的变化");
  expect(saved).toHaveLength(1);
  expect(diagrams).toHaveLength(0);
  await app.press("label:关闭讲解图");
  await app.waitFor("tutor");
});

test("the plus menu sends only edited teaching content after a separate confirmation", async () => {
  const { app, diagrams, asks } = await launch();
  await app.type("id:workspace-question", "解释折射现象");
  await app.press("label:添加资料与工具");
  await app.press("生成讲解图");
  await app.waitFor("diagram");
  expect(app.value("id:diagram-text")).toContain("候选资料中的文字");
  await app.clear("id:diagram-text");
  await app.type("id:diagram-text", "空气和水中的光速");
  await app.press("对比图");
  expect(diagrams).toHaveLength(0);
  await app.press("预览生图请求");
  await app.waitFor("核对生图请求");
  expect(diagrams).toHaveLength(1);
  const draft = JSON.parse(diagrams[0]);
  expect(draft.prompt).toContain("空气和水中的光速");
  expect(draft.prompt).toContain("对比图");
  expect(draft.prompt.includes("候选资料中的文字")).toBe(false);
  await app.press("修改提示内容");
  await app.press("预览生图请求");
  await app.waitFor("确认生成讲解图");
  await app.press("确认生成讲解图");
  await app.waitFor("复制图片");
  expect(JSON.parse(diagrams[2])).toEqual({op:"generate",request:"image-id",allow_cloud:true});
  await app.press("label:关闭讲解图");
  await app.press("label:查看讲解图");
  await app.waitFor("复制图片");
  expect(diagrams).toHaveLength(3);
  expect(asks).toHaveLength(0);
});

test("explaining a sidebar answer reuses just this turn and does not call the image service automatically", async () => {
  const { app, diagrams, asks } = await launch();
  await app.press("label:侧栏对话");
  await app.type("id:side-question", "为什么光会折射？");
  await app.press("id:composer-send");
  await app.waitFor("确认发送至 tutor");
  expect(asks).toHaveLength(0);
  await app.press("确认发送至 tutor");
  await app.waitFor("label:复制回答");
  await app.press("生成讲解图");
  await app.waitFor("diagram");
  expect(app.value("id:diagram-text")).toBe("为什么光会折射？\n\n光速随介质变化。");
  await app.press("label:关闭讲解图");
  expect(diagrams).toHaveLength(0);
  expect(asks).toHaveLength(1);
});
