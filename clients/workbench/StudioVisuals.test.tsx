import { expect, open, test } from "nsh/test";
import { endpoint } from "./sdk";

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
  expect(app.texts()).toContain("格物");
  expect(app.texts()).toContain("探究万物，知其所以然");

  // Toggle progress capsule popover
  await app.press("label:查看学习进度");
  await app.waitFor("学习进度概览");
  expect(app.texts()).toContain("交互图解已理解");
  await app.press("关闭");

  // Switch Studio filter to 交互图解 and interact with visual experiments
  await app.press("交互图解");
  await app.waitFor("直观感受：为什么必须除以 √d_k？");
  expect(app.texts()).toContain("梯度饱和警告");
  await app.press("开启 ÷ √d_k");
  await app.waitFor("已除以 √d_k ✓");
  expect(app.texts()).toContain("梯度健康");

  // Switch Multi-Head Attention flow node
  await app.press("Concat × W_O");
  await app.waitFor("拼接与输出投影 W_O");

  // Mark understood and open/close lightbox modal
  await app.press("标记已理解 >> nth=0");
  await app.waitFor("已理解 ✓");
  await app.press("label:放大查看：直观感受：为什么必须除以 √d_k？");
  await app.waitFor("拖动参数或点击节点，直观理解底层机制");
  await app.press("label:关闭交互图解大图");
  expect(app.count("拖动参数或点击节点，直观理解底层机制")).toBe(0);

  // Switch right panel between 对话 and Studio
  await app.press("对话 >> nth=1");
  await app.waitFor("当前为本地优先模式，输入关键词即可在已选资料中快速检索；配置模型后可开启流式问答。");
  await app.press("Studio");
  await app.waitFor("交互式学习 Studio");

  // Verify all three columns remain visible inside a 1280px window without pushing Studio off-screen
  await app.setViewport(1280, 800);
  const studioBox = app.layout("交互式学习 Studio")!;
  expect(studioBox.clipped).toBe(false);
  expect(studioBox.x + studioBox.width).toBeLessThanOrEqual(1280);
});
