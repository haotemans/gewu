import { expect, open, test } from "nsh/test";
import { endpoint, type Word } from "./sdk";
import { markedWords, pdfLines } from "./PdfText";

const words: Word[] = ["同一句","同一句","错题数","最多的题型"].map((text,i) => ({
  text, line: Math.min(2,i), top: 30+Math.min(2,i)*40, bottom: 52+Math.min(2,i)*40,
  left: i===3 ? 103 : 10, right: i===3 ? 230 : 96,
}));

test("reflow keeps source order and identifies the second occurrence after a PDF round trip", () => {
  const many = Array.from({length:20000},(_,i) => ({...words[0],left:i}));
  const rows = pdfLines(many);
  expect(rows.length).toBe(625);
  expect(rows[624].first).toBe(19968);
  expect(rows[624].words[31]).toEqual(many[19999]);
  expect(pdfLines(words).map((line) => line.first)).toEqual([0,1,2]);
  expect([...markedWords(words,[{...words[1],top:words[1].top-1e-9},words[2]])]).toEqual([1,2]);
  expect([...markedWords(words,[{...words[1],top:600}])]).toEqual([]);
});

async function launch(fontWarning = true) {
  const book = { id: "a", book: "a", title: "英语", kind: "book", rev: 1 };
  const file = { id: "f", book: "a", title: "复盘.pdf", kind: "file", rev: 1 };
  const note = { id: "n", book: "a", title: "读书记录", kind: "note", rev: 1 };
  const calls: { first: number; last: number; token: string }[] = [];
  const pages: number[] = [];
  const app = await open("./App.tsx", {
    width: 1440, height: 900, clock: {},
    network: {
      ["POST " + endpoint + "status"]: { body: { demo: true, model: null } },
      ["POST " + endpoint + "list"]: { body: [book] },
      ["POST " + endpoint + "snapshot"]: ({body}) => ({
        body: { cursor: "0", books: [book], items: [file,note], drafts: [], plan: [],
          document: JSON.parse(body!).opened === note.id ? { ...note, content: { kind:"note",text:"正文" } } : undefined,
          links: [], progress: { attempts: 0, earned: 0, possible: 0 } },
      }),
      ["POST " + endpoint + "query"]: ({body}) => {
        const q = JSON.parse(body!);
        if (q.op === "resolve") return { body:{page_index:0, quote:"同一句\n错题数 最多的题型",
          rects:words.slice(1).map((w) => ({ ...w,top:792-w.top,bottom:792-w.bottom }))} };
        const doc = q.id === "f" ? file : note;
        return { body: q.op === "links" ? [] : q.op === "parts" ? [{part:0,text:"同一句\n同一句\n错题数 最多的题型"}] :
          { ...doc, content: { kind: doc.kind, text: "正文" } } };
      },
      ["POST " + endpoint + "checkpoint"]: { body: [] },
      ["POST " + endpoint + "page"]: ({body}) => {
        const {index} = JSON.parse(body!);
        pages.push(index);
        return { body: {index, pages:3, width:612, height:792, rotation:0, x:0, y:0, token:"key"+index, src:"",
          font_warning:fontWarning, words:index===1 ? [] : words} };
      },
      ["POST " + endpoint + "cite"]: ({body}) => {
        calls.push(JSON.parse(body!));
        return {body:{rev:++note.rev}};
      },
    }
  });
  await app.waitFor("复盘.pdf");
  await app.press("复盘.pdf");
  await app.waitFor("并排写作");
  return {app,calls,pages};
}

test("missing glyphs open readable text, preserving exact selection and page token in the paired editor", async () => {
  const {app,calls,pages}=await launch();
  await app.waitFor("原页字体缺失，已使用文字版。请对照原件核实内容。");
  await app.waitFor("id:pdf-word-3");
  await app.press("label:增大文字字号");
  await app.waitFor("18 号");
  await app.press("label:还原文字字号");
  await app.waitFor("17 号");
  await app.press("读书记录");
  await app.waitFor("结束分屏");
  await app.press("id:pdf-word-3");
  await app.press("id:pdf-word-1");
  await app.press("label:查看原页");
  await app.waitFor("id:pdf-page");
  await app.press("label:切换到文字版");
  await app.waitFor("id:pdf-word-1");
  await app.press("引用到笔记");
  await app.waitFor("版本 2");
  await app.waitFor("label:取消文字标记");
  expect(calls.length).toBe(1);
  expect([calls[0].first,calls[0].last,calls[0].token]).toEqual([1,3,"key0"]);
  expect(pages).toEqual([0]);
});

test("a normal page defaults to the image and a page without selectable text always keeps the image", async () => {
  const {app,pages}=await launch(false);
  await app.waitFor("id:pdf-page");
  await app.press("label:切换到文字版");
  await app.waitFor("id:pdf-text");
  await app.press("id:pdf-word-1");
  await app.press("label:取消文字标记");
  expect(app.count("label:取消文字标记")).toBe(0);
  await app.press("下一页");
  await app.waitFor("2 / 3");
  expect(app.count("id:pdf-page")).toBe(1);
  expect(app.count("id:pdf-text")).toBe(0);
  expect(app.count("label:切换到文字版")).toBe(0);
  await app.press("下一页");
  await app.waitFor("3 / 3");
  await app.waitFor("id:pdf-word-2");
  expect(pages).toEqual([0,1,2]);
});
