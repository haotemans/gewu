import { expect, open, test } from "nsh/test";
import { endpoint } from "./sdk";
import { attentionWeights, responseAt } from "./StudioVisuals";

function launchWorkbench() {
  const book = { id: "b1", book: "b1", title: "Transformer 与注意力机制", kind: "book", rev: 1 };
  const note = { id: "n1", book: "b1", title: "自注意力推导笔记", kind: "note", rev: 1 };
  return open("./App.tsx", {
    width: 1440,
    height: 900,
    clock: {},
    network: {
      ["POST " + endpoint + "status"]: { body: { session: "ui", demo: true, model: null } },
      ["POST " + endpoint + "changes"]: { open: true },
      ["POST " + endpoint + "checkpoint"]: { body: [] },
      ["POST " + endpoint + "layout"]: { body: { book: null, generation: 0, layout: null } },
      ["POST " + endpoint + "list"]: { body: [book] },
      ["POST " + endpoint + "snapshot"]: ({ body }) => ({
        body: {
          cursor: "0",
          books: [book],
          items: JSON.parse(body!).book ? [note] : null,
          drafts: [],
          plan: [],
          progress: { attempts: 2, earned: 2, possible: 2 },
        },
      }),
    },
  });
}

test("top progress capsule popover and Studio interactive visual lab work with lightbox", async () => {
  const app = await launchWorkbench();
  await app.waitFor("Transformer 与注意力机制");
  expect(app.texts()).not.toContain("格物");
  expect(app.count("label:格物，返回全部笔记本")).toBe(1);
  expect(app.texts()).toContain("探究万物，知其所以然");
  expect(app.texts()).toContain("累计练习 2 次");
  expect(app.texts()).not.toContain("0 / 0");
  expect(app.count("label:本笔记本进度")).toBe(0);

  // Toggle progress capsule popover
  await app.press("label:查看学习进度");
  await app.waitFor("学习进度概览");
  expect(app.texts()).toContain("交互图解已理解");
  await app.press("关闭");

  // Switch Studio filter to 交互图解 and interact with visual experiments
  await app.press("交互图解");
  await app.waitFor("为什么将点积除以 √d_k？");
  expect(app.texts()).toContain("权重集中");
  await app.press("开启 ÷ √d_k");
  await app.waitFor("已除以 √d_k ✓");
  expect(app.texts()).toContain("权重较分散");

  await app.press("词元 2");
  await app.waitFor("词元 2 的权重为 " + attentionWeights(128,true)[1].toFixed(5) + "，会按这个比例混合它的值向量。");

  // The diagram itself is interactive, including the three example heads.
  await app.press("label:查看指代示例");
  await app.waitFor("头 2 · 指代示例");
  await app.press("label:图中投影");
  await app.waitFor("线性投影 Q / K / V");
  await app.press("Concat × W_O");
  await app.waitFor("拼接与输出投影 W_O");

  // Mark understood and open/close lightbox modal
  await app.press("标记已理解 >> nth=0");
  await app.waitFor("已理解");
  await app.press("label:放大查看为什么将点积除以 √d_k？");
  await app.waitFor("label:关闭交互图解大图");
  await app.press("label:关闭交互图解大图");
  expect(app.count("label:关闭交互图解大图")).toBe(0);
  await app.press("ζ = 1");
  await app.waitFor("临界阻尼");
  await app.waitFor("超调量 0%");
  await app.press("ζ = 1.5");
  await app.waitFor("过阻尼");

  // Switch right panel between 对话 and Studio
  await app.press("label:侧栏对话");
  await app.waitFor("id:side-question");
  expect(app.count("id:workspace-question")).toBe(0);
  expect(app.layout("id:side-composer")!.y).toBeGreaterThan(630);
  await app.press("Studio");
  await app.waitFor("id:studio-shelf");

  // Verify all three columns remain visible inside a 1280px window without pushing Studio off-screen
  await app.setViewport(1280, 800);
  const studioBox = app.layout("id:studio-shelf")!;
  expect(studioBox.clipped).toBe(false);
  expect(studioBox.x + studioBox.width).toBeLessThanOrEqual(1280);
});

test("graphical AI settings save provider, custom base URL and API key without exposing secret", async () => {
  const book = { id: "b1", book: "b1", title: "微积分", kind: "book", rev: 1 };
  const savedBodies: Record<string, unknown>[] = [];
  const state = {
    provider: "deepseek",
    model: "",
    base_url: "",
    endpoint: "https://api.deepseek.com/chat/completions",
    has_key: false,
    key_source: "none",
  };
  const app = await open("./App.tsx", {
    width: 1440,
    height: 900,
    clock: {},
    network: {
      ["POST " + endpoint + "status"]: { body: { session: "ui", demo: false, model: null, ai_config: true } },
      ["POST " + endpoint + "changes"]: { open: true },
      ["POST " + endpoint + "checkpoint"]: { body: [] },
      ["POST " + endpoint + "layout"]: { body: { book: null, generation: 0, layout: null } },
      ["POST " + endpoint + "snapshot"]: {
        body: {
          cursor: "0",
          books: [book],
          items: null,
          drafts: [],
          plan: [],
          progress: { attempts: 0, earned: 0, possible: 0 },
        },
      },
      ["POST " + endpoint + "ai-config"]: ({ body }) => {
        const req = JSON.parse(body!);
        if (req.op === "save") {
          savedBodies.push(req);
          state.provider = req.provider;
          state.model = req.model;
          state.base_url = req.base_url;
          state.endpoint = req.base_url
            ? req.base_url.replace(/\/$/, "") + "/chat/completions"
            : "https://api.openai.com/v1/chat/completions";
          if (req.clear_key) {
            state.has_key = false;
            state.key_source = "none";
          } else if (req.api_key) {
            state.has_key = true;
            state.key_source = "credential";
          }
        }
        return { body: { ...state } };
      },
    },
  });

  await app.waitFor("微积分");
  await app.press("label:工作空间设置");
  await app.waitFor("模型与 API 配置");
  await app.press("OpenAI / 兼容");
  expect(app.value("id:ai-model-input")).toBe("gpt-5.4-mini");
  await app.clear("id:ai-model-input");
  await app.type("id:ai-model-input", "gpt-4o-mini");
  await app.type("id:ai-baseurl-input", "https://proxy.example.com/v1");
  await app.type("id:ai-key-input", "sk-super-secret-value");
  await app.press("保存模型配置");
  await app.waitFor("模型配置已保存，立即生效");
  expect(savedBodies).toEqual([
    {
      op: "save",
      provider: "openai",
      model: "gpt-4o-mini",
      base_url: "https://proxy.example.com/v1",
      api_key: "sk-super-secret-value",
      clear_key: false,
    },
  ]);
  expect(app.texts()).toContain("已配置 · 凭据管理器");
  expect(app.texts().join("\n").includes("sk-super-secret-value")).toBe(false);
  expect(app.texts()).toContain("当前实际请求地址：https://proxy.example.com/v1/chat/completions");
  await app.press("清除已存密钥");
  await app.waitFor("已清除保存的密钥");
  expect(app.texts()).toContain("未配置");
});

test("the interactive plots normalize scores and distinguish critical damping from overshoot", () => {
  const raw = attentionWeights(128,false), scaled = attentionWeights(128,true);
  expect(raw[0]).toBeGreaterThan(scaled[0]);
  expect(Math.abs(scaled.reduce((a,b) => a+b)-1)).toBeLessThan(1e-9);
  expect(attentionWeights(4,true)).toEqual(scaled);
  for (const z of [0.1,0.95,1,1.05,1.6]) {
    expect(Math.abs(responseAt(z,0))).toBeLessThan(1e-9);
    expect(Math.abs(responseAt(z,240)-1)).toBeLessThan(1e-8);
  }
  expect(responseAt(0.35,3)).toBeGreaterThan(1);
  expect(responseAt(1,3)).toBeLessThan(1);
  expect(responseAt(1.5,3)).toBeLessThan(responseAt(1,3));
});

test("the diagram dialog has an Escape route in a short window", async () => {
  const app = await launchWorkbench();
  await app.press("交互图解");
  await app.press("label:放大查看多头注意力怎样汇合？");
  await app.waitFor("label:关闭交互图解大图");
  await app.setViewport(480,360);
  const close = app.layout("label:关闭交互图解大图")!;
  expect(close.y).toBeGreaterThanOrEqual(0);
  expect(close.y + close.height).toBeLessThanOrEqual(360);
  await app.keyboard.press("Escape");
  expect(app.count("label:关闭交互图解大图")).toBe(0);
});
