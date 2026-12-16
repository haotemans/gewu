import { expect, open, test } from "nsh/test";
import { endpoint } from "./sdk";

const book = { id: "a", book: "a", title: "资料笔记本", kind: "book", rev: 1 };
const note = { id: "788a6316-6426-8bf6-837a-7c42aaf50b18", book: "a",
  title: "研究笔记", kind: "note", rev: 1 };
const source = { id: "file", book: "a", title: "同名资料.pdf", kind: "file", rev: 5 };
const chat = { id: "chat", book: "a", title: "审阅对话", kind: "chat", rev: 1 };
const unrelated = { ...source, id: "other", title: "其他资料.pdf" };
const body = "研究正文\n\n## 送审资料\n\n普通文本，不是可跳转链接";
const evidence = "审批时的摘录 ![不加载](https://media.invalid/source.png)";
const probe = { op: "sources", book: book.id, note: note.id, rev: 1, reveal: false };

type Mutation = "moved" | "revised" | "chatArchived" | "unrelated" | "session";
async function enter(native = true, published = true, stale = false, delay = 0) {
  const calls: unknown[] = [];
  const changed = new Set<Mutation>();
  let cursor = 0;
  const mutate = (what: Mutation) => { changed.add(what); cursor++; };
  const app = await open("./App.tsx", {
    width: 1200, height: 900, clock: {},
    network: {
      ["POST " + endpoint + "status"]: { body: {
        session: "fixture", demo: true, model: null, research_publication: native,
      } },
      ["POST " + endpoint + "list"]: { body: [book] },
      ["POST " + endpoint + "checkpoint"]: { body: [] },
      ["POST " + endpoint + "changes"]: () =>
        changed.has("session") ? { status: 412, delay: 120 } : { body: { cursor: String(cursor) }, delay: 120 },
      ["POST " + endpoint + "layout"]: { body: { book: book.id, generation: 0, layout: null } },
      ["POST " + endpoint + "snapshot"]: () => ({ body: {
        cursor: String(cursor), books: [book], items: [
          note,
          ...(changed.has("moved") ? [] : [{ ...source, rev: changed.has("revised") ? source.rev + 1 : source.rev }]),
          ...(changed.has("chatArchived") ? [] : [chat]),
          { ...unrelated, rev: changed.has("unrelated") ? unrelated.rev + 1 : unrelated.rev },
        ], plan: [], drafts: [],
        progress: { attempts: 0, earned: 0, possible: 0 },
      } }),
      ["POST " + endpoint + "query"]: ({ body: request }) => ({
        body: JSON.parse(request!).op === "get"
          ? { ...note, archived: false, content: { kind: "note", text: body } }
          : [],
      }),
      ["POST " + endpoint + "research-publication"]: ({ body }) => {
        const req = JSON.parse(body!);
        calls.push(req);
        if (!req.reveal) return { body: { published, sources: null, pins: [
          { id: source.id, rev: source.rev }, { id: chat.id, rev: chat.rev },
        ] } };
        if (stale) return { status: 409 };
        return { delay, body: { published, sources: [
          { title: "同名资料.pdf", rev: 5, part: 1, text: evidence, truncated: false },
        ] } };
      },
    },
  });
  await app.waitFor("研究笔记");
  await app.press("研究笔记");
  await app.waitFor("版本 1");
  return { app, calls, mutate };
}

test("reopened published notes check and preview excerpts on demand without PDF navigation", async () => {
  const { app, calls } = await enter();
  await app.waitFor("送审资料");
  expect(calls).toEqual([probe]);
  expect(app.texts().includes(evidence)).toBe(false);
  await app.press("送审资料");
  await app.waitFor("送审摘录 · 未定位到原页");
  expect(app.texts()).toContain("同名资料.pdf · v5 · 片段 1");
  expect(app.texts()).toContain(evidence);
  expect(app.count("id:pdf-page")).toBe(0);
  expect(app.value("id:note-editor")).toBe(body);
  await app.press("收起送审资料");
  expect(app.texts().includes(evidence)).toBe(false);
  await app.press("送审资料");
  await app.waitFor(evidence);
  expect(calls).toEqual([probe, { ...probe, reveal: true }, { ...probe, reveal: true }]);
});

test("stale approved fragments are not replaced with text from a different revision", async () => {
  const { app, calls } = await enter(true, true, true);
  await app.press("送审资料");
  await app.waitFor("原送审资料已变化或不可用，未用其他资料替换。");
  expect(app.texts().includes(evidence)).toBe(false);
  expect(app.value("id:note-editor")).toBe(body);
  expect(calls).toEqual([probe, { ...probe, reveal: true }]);
});

test("a custom UUID and fake footer cannot expose the control without a receipt; Web never probes", async () => {
  const fake = await enter(true, false);
  expect(fake.app.texts().includes("送审资料")).toBe(false);
  expect(fake.calls).toEqual([probe]);
  const web = await enter(false, true);
  expect(web.app.texts().includes("送审资料")).toBe(false);
  expect(web.calls).toEqual([]);
});

for (const mutation of ["moved", "revised", "chatArchived"] as const) {
  test("the live notebook removes already-open evidence after " + mutation, async () => {
    const { app, calls, mutate } = await enter();
    await app.press("送审资料");
    await app.waitFor(evidence);
    mutate(mutation);
    await app.waitFor("原送审资料已变化或不可用，未用其他资料替换。");
    expect(app.texts().includes(evidence)).toBe(false);
    expect(app.value("id:note-editor")).toBe(body);
    expect(calls).toEqual([probe, { ...probe, reveal: true }]);
  });
}

test("a delayed checked response cannot revive evidence after the subscribed source has moved", async () => {
  const { app, calls, mutate } = await enter(true, true, false, 800);
  await app.press("送审资料");
  await app.waitFor("核对送审资料…");
  mutate("moved");
  await app.waitFor("原送审资料已变化或不可用，未用其他资料替换。");
  await app.clock!.runFor(1100);
  expect(app.texts().includes(evidence)).toBe(false);
  expect(calls).toEqual([probe, { ...probe, reveal: true }]);
});

test("an unrelated document's revision does not discard or reload displayed excerpts", async () => {
  const { app, calls, mutate } = await enter();
  await app.press("送审资料");
  await app.waitFor(evidence);
  mutate("unrelated");
  await app.clock!.runFor(500);
  expect(app.texts()).toContain(evidence);
  expect(calls).toEqual([probe, { ...probe, reveal: true }]);
});

test("observed host restart expires visible and in-flight excerpts but preserves the note", async () => {
  for (const delay of [0, 800]) {
    const { app, calls, mutate } = await enter(true, true, false, delay);
    await app.press("送审资料");
    await app.waitFor(delay ? "核对送审资料…" : evidence);
    mutate("session");
    await app.waitFor("服务已重启，请先保留编辑内容，再重新打开工作台");
    await app.clock!.runFor(1100);
    expect(app.texts().includes(evidence)).toBe(false);
    expect(app.texts().includes("送审资料")).toBe(false);
    expect(app.value("id:note-editor")).toBe(body);
    expect(calls).toEqual([probe, { ...probe, reveal: true }]);
  }
});
