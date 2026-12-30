import { expect, open, test } from "nsh/test";
import { endpoint, type ModelProfile, type Provider } from "./sdk";

const book = { id: "b", book: "b", kind: "book", title: "物理", rev: 1 };
const note = { ...book, id: "n", kind: "note", title: "光学" };
const sample = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const imageBase = "https://api.openai.com/v1/images/generations";

async function launch(imagesReady = true, profiles: ModelProfile[] = [
  { provider: "openai", model: "tutor", protocol: "chat" },
  { provider: "images", model: "diagram", protocol: "images" },
]) {
  const diagrams: string[] = [], saved: string[] = [], asks: string[] = [];
  const checks: string[] = [], switches: string[] = [];
  let current: Provider = "openai";
  const probe = { delay: 0, error: "", failSwitch: false,
    models: ["first", "second", "third", "fourth", "fifth", "vision-image", "route/last"] };
  const app = await open("./App.tsx", {
    width: 1360, height: 880, clock: {},
    network: {
      ["POST " + endpoint + "status"]: { body: { session: "ui", demo: false, model: "tutor", ai_config: true,
        model_in_menu: !!profiles.find((v) => v.provider === "openai")?.checked_models?.includes("tutor") } },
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
        if (["models", "test", "test-image"].includes(req.op)) {
          checks.push(body!);
          return { delay: probe.delay, body: probe.error ? { error: probe.error } : req.op === "models" ?
            { models: probe.models, truncated: false, catalog_id: "discovery-1" } : { ok: true, elapsed_ms: 142 } };
        }
        if (req.op === "save") saved.push(body!);
        if (req.op === "switch") {
          switches.push(body!);
          if (probe.failSwitch) return { status: 409 };
        }
        const image = req.op === "image-get" || req.provider === "images";
        const provider = req.provider ?? (image ? "images" : current);
        const prior = profiles.find((v) => v.provider === provider);
        if (req.op === "save" || req.op === "switch") {
          if (!image) current = provider;
          profiles = [...profiles.filter((v) => v.provider !== provider), {
            provider, model: req.model, base_url: req.base_url, protocol: req.protocol ?? "chat",
            checked_models: req.checked_models ?? (req.clear_key || req.api_key || req.base_url !== prior?.base_url
              ? undefined : prior?.checked_models),
          }];
        }
        return { body: { provider, profiles, model: req.model ?? prior?.model ?? "",
          protocol: req.protocol ?? prior?.protocol ?? (image ? "images" : "chat"), base_url: req.base_url ?? prior?.base_url ?? "",
          has_key: !image || imagesReady || req.op === "save", key_source: !image || imagesReady || req.op === "save" ? "credential" : "none",
          endpoint: image ? imageBase : (prior?.base_url || "https://api.openai.com/v1") + "/chat/completions" } };
      },
      ["POST " + endpoint + "preview"]: ({ body }) => ({ body: { provider: current,
        model: profiles.find((v) => v.provider === current)?.model ?? "tutor", request: "chat-id",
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
  return { app, diagrams, saved, asks, checks, probe, switches };
}

test("fetch, search and test a draft model using an unsaved key without sending workspace data", async () => {
  const { app, checks, saved, diagrams, asks } = await launch();
  await app.press("label:工作空间设置");
  await app.waitFor("当前实际请求地址：https://api.openai.com/v1/chat/completions");
  await app.press("Responses");
  await app.type("id:ai-baseurl-input", "https://gateway.example/v1");
  await app.clear("id:ai-model-input");
  await app.type("id:ai-key-input", "test-fixture");
  const key = app.value("id:ai-key-input");
  expect(checks).toHaveLength(0);
  await app.press("获取模型");
  await app.waitFor("已获取 7 个模型");
  const params = { provider: "openai", protocol: "responses", api_key: "test-fixture", base_url: "https://gateway.example/v1" };
  expect(JSON.parse(checks[0])).toEqual({ ...params, op: "models", model: "" });
  expect(app.value("id:ai-model-input")).toBe("");
  await app.press("label:下一页模型");
  await app.waitFor("route/last");
  await app.type("id:ai-model-search", "NONE");
  await app.waitFor("没有匹配的模型");
  await app.clear("id:ai-model-search");
  await app.type("id:ai-model-search", "LAST");
  await app.press("label:勾选模型 route/last");
  expect(app.value("id:ai-model-input")).toBe("route/last");
  expect(app.value("id:ai-key-input")).toBe(key);
  expect(app.value("id:ai-model-search")).toBe("LAST");
  await app.press("测试连接");
  await app.waitFor("连接成功，模型已回复 · 142 ms");
  expect(JSON.parse(checks[1])).toEqual({ ...params, op: "test", model: "route/last" });
  expect(app.texts().join("").includes("test-fixture")).toBe(false);
  expect(app.value("id:ai-key-input")).toBe(key);
  await app.press("label:展开模型列表");
  await app.press("label:勾选模型 first");
  await app.press("label:使用模型 first");
  expect(app.count("测试通过")).toBe(0);
  expect(checks).toHaveLength(2);
  expect(saved).toHaveLength(0);
  expect(asks).toHaveLength(0);
  expect(diagrams).toHaveLength(0);
  await app.press("保存模型配置");
  await app.waitFor("模型配置已保存，立即生效");
  expect(JSON.parse(saved[0])).toEqual({ ...params, op: "save", model: "first", clear_key: false,
    catalog_id: "discovery-1", checked_models: ["route/last", "first"] });
  expect(app.value("id:ai-key-input")).toBe("");
});

test("saved discovery can be switched from either composer without losing the question or sending it", async () => {
  const { app, checks, switches, saved, asks, diagrams, probe } = await launch();
  await app.press("label:工作空间设置");
  await app.waitFor("当前实际请求地址：https://api.openai.com/v1/chat/completions");
  await app.press("获取模型");
  await app.waitFor("已获取 7 个模型");
  await app.waitFor("已选 0");
  await app.press("label:勾选模型 first");
  await app.press("label:勾选模型 second");
  await app.press("label:勾选模型 third");
  await app.press("label:勾选模型 fourth");
  await app.press("label:下一页模型");
  await app.press("label:勾选模型 route/last");
  await app.waitFor("已选 5");
  await app.press("label:只看已选模型");
  await app.waitFor("label:勾选模型 first");
  expect(app.count("label:勾选模型 vision-image")).toBe(0);
  await app.press("label:勾选模型 fourth");
  await app.waitFor("已选 4");
  expect(app.count("label:勾选模型 fourth")).toBe(0);
  await app.press("保存模型配置");
  await app.waitFor("已保存 4 个");
  expect(JSON.parse(saved[0]).checked_models).toEqual(["first", "second", "third", "route/last"]);
  await app.press("label:关闭工作空间设置");
  await app.waitFor("first");
  await app.type("id:workspace-question", "用实例解释光的折射");
  await app.press("label:切换对话模型");
  await app.waitFor("label:切换至 OpenAI / 兼容 · second");
  expect(app.count("id:quick-model-search")).toBe(0);
  expect(app.count("label:切换至 OpenAI / 兼容 · fourth")).toBe(0);
  expect(app.count("label:切换至 OpenAI / 兼容 · fifth")).toBe(0);
  expect(app.count("label:切换至 OpenAI / 兼容 · vision-image")).toBe(0);
  await app.press("label:切换至 OpenAI / 兼容 · route/last");
  await app.waitFor("id:composer-model");
  expect(app.count("id:quick-model-search")).toBe(0);
  expect(app.value("id:workspace-question")).toBe("用实例解释光的折射");
  expect(JSON.parse(switches[0])).toEqual({ op: "switch", provider: "openai", protocol: "chat",
    base_url: "", model: "route/last" });
  await app.press("label:侧栏对话");
  await app.waitFor("id:side-question");
  await app.waitFor("route/last");
  await app.press("label:切换对话模型");
  await app.waitFor("label:切换至 OpenAI / 兼容 · second");
  probe.failSwitch = true;
  await app.press("label:切换至 OpenAI / 兼容 · second");
  await app.waitFor("切换失败，请重新打开列表，或在模型设置中检查密钥和模型。");
  await app.keyboard.press("escape");
  expect(app.count("id:quick-model-search")).toBe(0);
  expect(app.texts()).toContain("route/last");
  probe.failSwitch = false;
  await app.press("label:切换对话模型");
  await app.waitFor("label:切换至 OpenAI / 兼容 · third");
  await app.press("label:切换至 OpenAI / 兼容 · third");
  expect(app.value("id:side-question")).toBe("用实例解释光的折射");
  await app.press("id:composer-send");
  await app.waitFor("确认发送至 third");
  expect(checks).toHaveLength(1);
  expect(saved).toHaveLength(1);
  expect(asks).toHaveLength(0);
  expect(diagrams).toHaveLength(0);
});

test("the menu distinguishes identical IDs by service, excludes image profiles and keeps manual aliases", async () => {
  const { app, checks, switches } = await launch(true, [
    { provider: "openai", model: "tutor", protocol: "responses", checked_models: ["tutor", "alias", "a", "b"] },
    { provider: "glm", model: "tutor", protocol: "chat", checked_models: ["tutor", "glm-extra"] },
    { provider: "images", model: "private-image", checked_models: ["picture"] },
  ]);
  await app.press("label:切换对话模型");
  await app.waitFor("label:切换至 智谱 GLM · tutor");
  expect(app.count("label:切换至 OpenAI / 兼容 · tutor")).toBe(1);
  expect(app.count("private-image")).toBe(0);
  expect(app.count("picture")).toBe(0);
  await app.press("label:切换至 OpenAI / 兼容 · tutor");
  expect(switches).toHaveLength(0);
  await app.press("label:切换对话模型");
  await app.waitFor("label:下一页对话模型");
  await app.press("label:下一页对话模型");
  await app.waitFor("label:切换至 智谱 GLM · glm-extra");
  expect(app.count("picture")).toBe(0);
  await app.type("id:quick-model-search", "智谱");
  await app.waitFor("label:切换至 智谱 GLM · tutor");
  expect(app.count("alias")).toBe(0);
  await app.press("label:切换至 智谱 GLM · tutor");
  expect(JSON.parse(switches[0])).toEqual({ op: "switch", provider: "glm", protocol: "chat", model: "tutor" });
  await app.press("label:切换对话模型");
  await app.press("模型设置");
  await app.waitFor("Chat Completions");
  expect(app.value("id:ai-model-input")).toBe("tutor");
  expect(checks).toHaveLength(0);
});

test("legacy lists stay out of the menu until explicitly curated and can be cleared offline", async () => {
  const { app, checks, saved } = await launch(true, [
    { provider: "openai", model: "tutor", catalog: { models: ["tutor", "legacy", "hidden"], truncated: false } },
  ]);
  await app.waitFor("对话模型");
  expect(app.texts().includes("tutor")).toBe(false);
  await app.press("label:切换对话模型");
  await app.waitFor("在模型设置里勾选并保存常用模型。");
  expect(app.count("label:切换至 OpenAI / 兼容 · tutor")).toBe(0);
  await app.press("模型设置");
  await app.waitFor("选择常用模型");
  await app.press("label:展开模型列表");
  await app.waitFor("已选 0");
  await app.press("label:勾选模型 legacy");
  await app.press("保存模型配置");
  await app.waitFor("已保存 1 个");
  expect(JSON.parse(saved[0]).checked_models).toEqual(["legacy"]);
  await app.press("label:展开模型列表");
  await app.waitFor("已选 1");
  expect(app.count("label:勾选模型 hidden")).toBe(0);
  await app.press("label:勾选模型 legacy");
  await app.press("保存模型配置");
  await app.waitFor("模型配置已保存，立即生效");
  expect(JSON.parse(saved[1]).checked_models).toEqual([]);
  await app.press("label:关闭工作空间设置");
  await app.waitFor("对话模型");
  expect(app.texts().includes("legacy")).toBe(false);
  await app.press("label:切换对话模型");
  await app.waitFor("在模型设置里勾选并保存常用模型。");
  expect(checks).toHaveLength(0);
});

test("refreshing a large catalog retains only checked IDs and does not mount off-page rows", async () => {
  const { app, probe, saved } = await launch();
  probe.models = Array.from({ length: 4096 }, (_, n) => "model-" + n);
  await app.press("label:工作空间设置");
  await app.waitFor("获取模型");
  await app.press("获取模型");
  await app.waitFor("已获取 4096 个模型");
  expect(app.count("label:勾选模型 model-5")).toBe(0);
  await app.press("label:勾选模型 model-1");
  await app.type("id:ai-model-search", "4095");
  await app.press("label:勾选模型 model-4095");
  await app.press("获取模型");
  await app.waitFor("已选 2");
  await app.press("label:勾选模型 model-1");
  expect(app.value("id:ai-model-input")).toBe("model-4095");
  await app.press("保存模型配置");
  await app.waitFor("已保存 1 个");
  expect(JSON.parse(saved[0]).checked_models).toEqual(["model-4095"]);
});

test("a manual model without discovery is opt-in and editing its ID resets the check", async () => {
  const { app, saved, checks } = await launch();
  await app.press("label:工作空间设置");
  await app.waitFor("label:添加到对话模型菜单");
  await app.press("label:添加到对话模型菜单");
  await app.clear("id:ai-model-input");
  await app.type("id:ai-model-input", "my-alias");
  await app.press("label:添加到对话模型菜单");
  await app.press("保存模型配置");
  await app.waitFor("已保存 1 个");
  expect(JSON.parse(saved[0]).checked_models).toEqual(["my-alias"]);
  expect(checks).toHaveLength(0);
});

test("a failed refresh keeps the saved picker and editing the gateway drops the pending catalog", async () => {
  const { app, probe, saved } = await launch(true, [
    { provider: "openai", model: "tutor", checked_models: ["tutor", "fallback"] },
  ]);
  await app.press("label:工作空间设置");
  await app.waitFor("已保存 2 个");
  probe.error = "authentication";
  await app.press("获取模型");
  await app.waitFor("认证失败，请检查 API Key 和访问权限。");
  await app.press("label:展开模型列表");
  await app.waitFor("已保存 2 个模型");
  await app.press("label:使用模型 fallback");
  probe.error = "";
  await app.press("获取模型");
  await app.waitFor("已获取 7 个模型");
  await app.type("id:ai-baseurl-input","https://other.example/v1");
  expect(app.count("label:展开模型列表")).toBe(0);
  await app.press("保存模型配置");
  await app.waitFor("模型配置已保存，立即生效");
  expect(JSON.parse(saved[0]).catalog_id).toBe(undefined);
  expect(JSON.parse(saved[0]).checked_models).toBe(undefined);
});

test("a long gateway ID leaves room for send and model switching in the narrow sidebar", async () => {
  const long = "router/" + "long-model-name-".repeat(12);
  const { app, switches } = await launch(true, [
    { provider: "openai", model: "tutor", protocol: "chat", checked_models: ["tutor", long] },
  ]);
  await app.press("label:侧栏对话");
  await app.waitFor("id:side-question");
  await app.press("label:切换左栏");
  await app.setViewport(780, 760);
  await app.press("label:切换对话模型");
  await app.waitFor("label:切换至 OpenAI / 兼容 · " + long);
  await app.press("label:切换至 OpenAI / 兼容 · " + long);
  expect(JSON.parse(switches[0]).model).toBe(long);
  const trigger = app.layout("id:composer-model")!, send = app.layout("id:composer-send")!;
  expect(trigger.x + trigger.width).toBeLessThanOrEqual(send.x);
  expect(send.x + send.width).toBeLessThanOrEqual(780);
  expect(send.clipped).toBe(false);
  await app.press("label:切换对话模型");
  await app.waitFor("label:切换至 OpenAI / 兼容 · tutor");
  await app.press("label:切换至 OpenAI / 兼容 · tutor");
  await app.waitFor("tutor");
  expect(switches).toHaveLength(2);
});

test("model diagnostics report failures, discard stale results and allow manual entry", async () => {
  const { app, checks, probe, saved } = await launch();
  await app.press("label:工作空间设置");
  await app.waitFor("当前实际请求地址：https://api.openai.com/v1/chat/completions");
  probe.error = "authentication";
  await app.press("测试连接");
  await app.waitFor("认证失败，请检查 API Key 和访问权限。");
  expect(JSON.parse(checks[0]).api_key).toBe(undefined);
  await app.type("id:ai-key-input", "draft");
  expect(app.count("认证失败，请检查 API Key 和访问权限。")).toBe(0);
  probe.error = "rejected";
  await app.press("获取模型");
  await app.waitFor("服务未提供模型列表，可手动填写模型 ID 后测试。");
  probe.error = "";
  probe.models = [];
  await app.press("获取模型");
  await app.waitFor("服务未返回可选模型，可手动填写模型 ID。");
  expect(app.value("id:ai-model-input")).toBe("tutor");
  await app.type("id:ai-baseurl-input", "https://new.example/v1");
  expect(app.value("id:ai-key-input")).toBe("");
  probe.delay = 1500;
  probe.models = ["stale-model"];
  await app.press("获取模型");
  await app.waitFor("取消获取");
  await app.press("Claude");
  await app.clock!.runFor(2000);
  expect(app.count("stale-model")).toBe(0);
  expect(app.count("id:ai-model-search")).toBe(0);
  await app.press("测试连接");
  await app.waitFor("正在测试连接…");
  await app.press("取消测试");
  await app.clock!.runFor(2000);
  expect(app.count("测试通过")).toBe(0);
  expect(saved).toHaveLength(0);
});

test("image discovery is separate from a confirmed fixed-prompt image test", async () => {
  const { app, checks, diagrams, saved } = await launch(false, []);
  await app.press("label:工作空间设置");
  await app.waitFor("当前实际请求地址：https://api.openai.com/v1/chat/completions");
  await app.press("讲解图模型");
  await app.waitFor("OpenAI Images · 生图");
  await app.type("id:ai-key-input", "image-fixture");
  await app.press("获取模型");
  await app.waitFor("已获取 7 个模型");
  await app.press("label:勾选模型 vision-image");
  await app.press("测试连接");
  await app.waitFor("确认生成测试图");
  await app.press("取消测试");
  expect(checks).toHaveLength(1);
  expect(JSON.parse(checks[0]).provider).toBe("images");
  await app.press("测试连接");
  await app.press("确认生成测试图");
  await app.waitFor("连接成功，已收到测试图片 · 142 ms");
  expect(JSON.parse(checks[1])).toEqual({ op: "test-image", provider: "images", protocol: "images",
    model: "vision-image", base_url: "", api_key: "image-fixture", allow_cloud: true });
  expect(saved).toHaveLength(0);
  expect(diagrams).toHaveLength(0);
});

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
  await app.press("label:添加到对话模型菜单");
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
  const { app, diagrams, saved } = await launch(false, [
    { provider: "openai", model: "tutor", protocol: "chat", checked_models: ["tutor"] },
    { provider: "images", model: "diagram", protocol: "images" },
  ]);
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
