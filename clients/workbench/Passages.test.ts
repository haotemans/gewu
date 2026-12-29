import { expect, test } from "nsh/test";
import { chartColumns, exactExcerpt, partLabel, pdfLocation, quantities, quotedRange, sheetData, sheetSeries, wordParagraph } from "./passages";
import { toggleMarkdownTask } from "./MarkdownTools";
import type { Page } from "./sdk";

test("selected PDF words resolve to the literal indexed line breaks without truncation or guessing", () => {
  const long = "原文".repeat(110);
  const index = "页眉  📗  " + long + "\n    另一行   页脚";
  expect(exactExcerpt(index, "📗" + long + " 另一行")).toBe("📗  " + long + "\n    另一行");
  expect(exactExcerpt(index, "")).toBe(index);
  expect(quotedRange("第一节 第一节", "第一节")).toBe(undefined);
  expect(quotedRange(index, "没有的段落")).toBe(undefined);
  const page: Page = {
    index: 3, x: 10, y: 20, width: 600, height: 800, rotation: 0, src: "", pages: 8, token: "p",
    words: ["页眉", "📗", "原文", "页脚"].map((text, i) => ({
      left: 20 * i, right: 20 * i + 20, top: 50, bottom: 80, line: 1, text,
    })),
  };
  expect(pdfLocation(page, "📗 原文")).toEqual({
    page_index: 3, quote: "📗 原文",
    rects: [{ left: 30, right: 50, top: 770, bottom: 740 }, { left: 50, right: 70, top: 770, bottom: 740 }],
  });
  expect(pdfLocation({ ...page, rotation: 90 }, "原文")).toBe(undefined);
  expect(pdfLocation({ ...page, words: [...page.words, ...page.words] }, "原文")).toBe(undefined);
});

test("comparisons use like units in exact quotes only", () => {
  const points = (a: string, b: string) => [a, b].map((quote, i) => ({ label: String(i), detail: "夸大到 995 分", quote }));
  expect(quantities(points("一模：68分", "二模：82.5 分")).map((r) => r.value)).toEqual([68, 82.5]);
  expect(quantities(points("甲 76％", "乙 91%")).map((r) => r.display)).toEqual(["76%", "91%"]);
  for (const bad of ["2026年 81分", "18元", "8.5", "少了-10分", "98至99分", "6分钟", "100分之5"]) {
    expect(quantities(points("甲 60分", bad))).toEqual([]);
  }
});

test("Excel cells keep their real coordinates and fall back on ambiguous or oversized rows", () => {
  const part = { part: 2, label: "Sheet 5", text: "B3=三月\tD3=7\tAA3=8\t\nD4=26\t\n" };
  expect(partLabel("季度.xlsx", part.part, part.label)).toBe("工作表 5");
  const sheet = sheetData(part)!;
  expect(sheet.keys).toEqual(["B", "D", "AA"]);
  expect(sheet.rows[0]).toEqual({ index: "3", B: "三月", D: "7", AA: "8" });
  expect(sheet.quotes[1]).toBe("D4=26");
  for (const text of ["A1=行\t第二个片段", "A1=1\tA1=2", "A3=1\tB4=2", "A1=a\nB1=b", "A1=a\t\n".repeat(5001)]) {
    expect(sheetData({ ...part, text })).toBe(undefined);
  }
});

test("sheet plots use cells with headers, consistent units and unique category names", () => {
  const sheet = sheetData({ part: 0, label: "Sheet 1", text:
    "A1=月份\tB1=通过率\tC1=次数\tD1=编码\tE1=缺失\tF1=混合\tG1=日期\n" +
    "A3=一月\tB3=78.5%\tC3=3\tD3=0001\tE3=5\tF3=4人\tG3=12-01\n" +
    "A5=二月\tB5=90％\tC5=6\tD5=0002\tF5=5元\tG5=12-02\n" })!;
  expect(chartColumns(sheet)).toEqual(["B", "C"]);
  expect(sheetSeries(sheet, "B", 1, 6)).toEqual([
    { label: "一月", value: 78.5, display: "78.5%" }, { label: "二月", value: 90, display: "90％" }]);
  sheet.rows[1].A = "二月";
  expect(sheetSeries(sheet, "C", 1, 6).map((d) => d.label)).toEqual(["第 3 行", "第 5 行"]);
});

test("Word flow styles use UTF-8 byte boundaries while preserving Chinese text, emoji and literal markup", () => {
  const part = { part: 0, label: "Paragraph 1", text: "中🙂<x>",
    metadata: { layout: "docx.flow.v1", runs: [{ start: 3, end: 7, bold: true, italic: false }] } };
  const paragraph = wordParagraph(part).blocks[0];
  expect(paragraph.type === "paragraph" && paragraph.content).toEqual([
    { type: "text", text: "中" }, { type: "strong", content: [{ type: "text", text: "🙂" }] },
    { type: "text", text: "<x>" },
  ]);
  part.metadata.runs[0].start = 4;
  expect(wordParagraph(part).blocks[0]).toEqual({ type: "paragraph", content: [{ type: "text", text: part.text }] });
});

test("preview checklist edits preserve Markdown source and skip fenced examples", () => {
  const fence = String.fromCharCode(96).repeat(3);
  const prefix = fence + "\n- [ ] example\n" + fence + "\n\n";
  const original = prefix + "- [ ] 📕 复习\n- [x] 完成";
  const updated = toggleMarkdownTask(original, 0, true);
  expect(updated).toBe(prefix + "- [x] 📕 复习\n- [x] 完成");
  expect(toggleMarkdownTask(updated!, 0, false)).toBe(original);
  expect(toggleMarkdownTask(original, 1, true)).toBe(undefined);
});
