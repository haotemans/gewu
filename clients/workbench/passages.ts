import type { ParagraphStyle, WordRun } from "./office";
import type { TextViewDocument, TextViewInline } from "nsh/base";
import type { GuidePoint, Location, Page, Part } from "./sdk";

export const excerptLimit = 8000;
export function partLabel(title: string, part: number, label?: string) {
  const n = part + 1;
  if (/\.pptx$/i.test(title) && label?.startsWith("幻灯片 ")) return label;
  if (/\.xlsx$/i.test(title) && label?.startsWith("工作表 · ")) return label;
  if (/\.pdf$/i.test(title)) return "第 " + n + " 页";
  if (/\.pptx$/i.test(title)) return "幻灯片 " + (label?.match(/^Slide (\d+)$/)?.[1] ?? n);
  if (/\.docx$/i.test(title)) return "第 " + n + " 段";
  if (/\.xlsx$/i.test(title)) return "工作表 " + (label?.match(/^Sheet (\d+)$/)?.[1] ?? n);
  return label && label !== title ? label : "正文";
}

// A PDF's word boxes and its -layout index differ in spacing. Resolve back
// to the literal indexed substring, retaining Unicode and line breaks. Never
// silently expand an unresolvable selection to the page or another part.
function uniqueStart(text: string, target: string) {
  const first = text.indexOf(target);
  return first >= 0 && text.indexOf(target, first + 1) < 0 ? first : -1;
}

export function quotedRange(text: string, quote: string) {
  const wanted = quote.trim();
  if (!wanted) return;
  const start = uniqueStart(text, wanted);
  if (start >= 0) return { start, end: start + wanted.length };
  const compact = wanted.replace(/\s+/g, "");
  const offset = uniqueStart(text.replace(/\s+/g, ""), compact);
  if (offset < 0) return;
  let from = -1, pos = 0;
  for (let i = 0; i < text.length; i++) {
    if (/\s/.test(text[i])) continue;
    if (pos === offset) from = i;
    if (++pos === offset + compact.length) return { start: from, end: i + 1 };
  }
}

export function exactExcerpt(text: string, selection: string) {
  const wanted = selection.trim();
  if (!wanted) return text.trim();
  if (text.includes(wanted)) return wanted;
  const found = quotedRange(text, wanted);
  if (!found) throw Error("无法在当前原文中唯一定位选文，请缩小选区或在原文模式下重选。");
  return text.slice(found.start, found.end);
}

export function pdfLocation(page: Page, quote: string): Location | undefined {
  if (page.rotation || !quote.trim()) return;
  const words = page.words.map((w) => w.text.replace(/\s+/g, ""));
  const target = quote.replace(/\s+/g, "");
  const start = uniqueStart(words.join(""), target);
  if (start < 0) return;
  let pos = 0;
  const rects = [];
  for (let i = 0; i < words.length && pos < start + target.length; i++) {
    pos += words[i].length;
    if (pos <= start) continue;
    const w = page.words[i];
    rects.push({
      left: page.x + w.left, right: page.x + w.right,
      top: page.height + page.y - w.top, bottom: page.height + page.y - w.bottom,
    });
  }
  return { page_index: page.index, quote, rects };
}

export type Quantity = { label: string; value: number; display: string };
// Chart only unambiguous, like-for-like quantities in verified quotations.
// Decline dates, unlabelled values, mixed units, ranges and multi-value lines.
export function quantities(points: GuidePoint[]): Quantity[] {
  const rows: Quantity[] = [];
  let unit = "";
  for (const { quote, label } of points) {
    const matches = quote.match(/\d+(?:\.\d+)?/g);
    const amount = /(?:^|[^\d.,，/+−\-±~约至])(\d+(?:\.\d+)?)\s*(%|％|分|人|次|个|万元|元|万|千克|公斤|小时|分钟|天|页|题|米|公里)(?![\d\/分秒钟元米])/.exec(quote);
    if (matches?.length !== 1 || !amount || amount[1] !== matches[0]) return [];
    const suffix = amount[2].replace("％", "%");
    const value = Number(amount[1]);
    if ((unit && unit !== suffix) || value > 1e12 || !Number.isFinite(value)) return [];
    unit = suffix;
    rows.push({ label, value, display: amount[1] + unit });
  }
  return rows.length >= 2 && rows.some((r) => r.value > 0) ? rows : [];
}

type SheetRow = Record<string, string>;
export type Sheet = { keys: string[]; rows: SheetRow[]; quotes: string[] };
// The existing index stores Excel rows as tab-separated A1=value pairs.
// Fall back to the complete text on ambiguous, oversized or irregular data.
export function sheetData(part: Part): Sheet | undefined {
  if (part.text.length > 1_000_000) return;
  const keys = new Set<string>(), rows: SheetRow[] = [], quotes: string[] = [];
  for (const line of part.text.split("\n")) {
    if (!line.trim()) continue;
    if (rows.length === 5000) return;
    const row: SheetRow = {};
    for (const cell of line.replace(/\t$/, "").split("\t")) {
      const match = /^([A-Z]{1,3})([1-9]\d*)=(.*)$/.exec(cell);
      if (!match) return;
      const [, key, num, value] = match;
      if (key in row || (row.index && row.index !== num)) return;
      row.index = num;
      row[key] = value;
      keys.add(key);
      if (keys.size > 64) return;
    }
    if (Number(row.index) > 1048576 || (rows.length && Number(row.index) <= Number(rows[rows.length - 1].index))) return;
    rows.push(row);
    quotes.push(line.trim());
  }
  if (!rows.length) return;
  return { keys: Array.from(keys).sort((a, b) => a.length - b.length || a.localeCompare(b)), rows, quotes };
}

// Keep cell addresses out of numeric comparisons. A missing value, date,
// formula, identifier with leading zeroes or a change of unit excludes
// the entire column. Never infer zero from a blank cell.
const numericCell = /^(0|[1-9]\d{0,12})(?:\.\d+)?\s*(%|％|分|人|次|个|万元|元|万|千克|公斤|小时|分钟|天|页|题|米|公里)?$/;
export function chartColumns(sheet: Sheet) {
  const [header, ...rows] = sheet.rows;
  if (rows.length < 2) return [];
  return sheet.keys.filter((key) => {
    const title = header[key]?.trim();
    if (!title || !/[a-zA-Z\u3400-\u9fff]/.test(title) || numericCell.test(title)) return false;
    let unit: string | undefined, positive = false;
    for (const row of rows) {
      const cell = row[key]?.trim();
      const amount = cell && numericCell.exec(cell);
      if (!amount || cell.length > 20 || Number.parseFloat(cell) > 1e12) return false;
      const current = (amount[2] ?? "").replace("％", "%");
      if (unit !== undefined && current !== unit) return false;
      unit = current;
      positive ||= Number.parseFloat(cell) > 0;
    }
    return positive;
  });
}

export function sheetSeries(sheet: Sheet, key: string, start: number, count: number): Quantity[] {
  const rows = sheet.rows.slice(start, start + count);
  const category = sheet.keys[0];
  const labels = rows.map((r) => r[category]?.trim());
  const named = key !== category && labels.every((s) => s && s.length <= 18) && new Set(labels).size === rows.length;
  return rows.map((row, i) => ({
    label: named ? labels[i] : "第 " + row.index + " 行",
    value: Number.parseFloat(row[key]),
    display: row[key].trim(),
  }));
}

// Offer only complete equations from the active excerpt. Never turn the
// surrounding document text into editable Markdown without an explicit paste.
export function wordEquations(part: Part | undefined, quote: string) {
  if (!part || !quote || part.metadata?.layout !== "docx.flow.v1") return;
  const math = part.metadata.runs?.filter((r) => r.math);
  if (!math?.length) return;
  const bytes = new TextEncoder().encode(part.text);
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const result: string[] = [];
  let last = 0;
  try {
    for (const {start,end} of math) {
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < last || end <= start || end > bytes.length) return;
      const value = decoder.decode(bytes.subarray(start,end));
      if (!/^\$[^$\n]+\$$/.test(value)) return;
      if (quote.includes(value)) result.push(value);
      last = end;
    }
  } catch { return; }
  return result.length ? result.join("\n\n") : undefined;
}

// docx.flow.v1 offsets are UTF-8 bytes. Reject invalid cuts and show the
// intact paragraph instead of slicing inside CJK text or emoji.
// TextView search matches belong to one document revision. A late Office
// response can replace the runs after a backlink has already been revealed.
// Attach the citation to the rendered runs so it survives both projections.
export function wordParagraph(part: Part, face?: ParagraphStyle, focus = ""): TextViewDocument {
  const doc = wordContent(part, face);
  const block = doc.blocks[0];
  const hit = focus && quotedRange(part.text, focus);
  if (!hit || block.type !== "paragraph") return doc;
  const { start: from, end: to } = hit;
  let offset = 0;
  function mark(span: TextViewInline): TextViewInline[] {
    if ("content" in span && span.content) return [{ ...span, content: span.content.flatMap(mark) }];
    if (span.type === "math") {
      // The indexed text keeps the two TeX delimiters. Never split a formula.
      offset += span.tex.length + 2;
      return [span];
    }
    if (span.type !== "text") return [span];
    const start = Math.max(0, from - offset);
    const end = Math.min(span.text.length, to - offset);
    offset += span.text.length;
    if (end <= start) return [span];
    const fragments: TextViewInline[] = [];
    if (start) fragments.push({ type: "text", text: span.text.slice(0, start) });
    fragments.push({ type: "highlight", content: [{ type: "text", text: span.text.slice(start, end) }] });
    if (end < span.text.length) fragments.push({ type: "text", text: span.text.slice(end) });
    return fragments;
  }
  return { blocks: [{ ...block, content: block.content.flatMap(mark) }] };
}

function wordContent(part: Part, face?: ParagraphStyle): TextViewDocument {
  const { text, metadata } = part;
  const literal: TextViewDocument = { blocks: [{ type: "paragraph", content: [{ type: "text", text }] }] };
  if (!face && (metadata?.layout !== "docx.flow.v1" || !metadata.runs)) return literal;
  const align = face?.align ?? (metadata?.align === "justify" ? "left" : metadata?.align);
  const content: TextViewInline[] = [];
  const bytes = new TextEncoder().encode(text);
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const chunk = (a: number, b: number): TextViewInline =>
    ({ type: "text", text: decoder.decode(bytes.subarray(a, b)) });
  let at = 0;
  try {
    const runs: WordRun[] = face?.runs ?? metadata?.runs ?? [];
    const math = metadata?.runs?.some((r) => r.math)
      ? new Map(metadata.runs.filter((r) => r.math).map((r) => [r.start, r.end])) : undefined;
    for (const run of runs) {
      const { start, end } = run;
      if (!(Number.isInteger(start) && Number.isInteger(end) && start >= at && end > start && end <= bytes.length))
        return literal;
      if (start > at) content.push(chunk(at, start));
      let span = chunk(start, end);
      if (run.math) {
        // Trust math only at the exact indexed byte range. Old databases
        // can still have pre-equation, flattened paragraphs.
        const known = math?.get(start) === end;
        if (!known || span.type !== "text" || !span.text.startsWith("$") || !span.text.endsWith("$")) return literal;
        span = { type: "math", tex: span.text.slice(1,-1) };
      }
      if (run.bold) span = { type: "strong", content: [span] };
      if (run.italic) span = { type: "emphasis", content: [span] };
      if (run.strike) span = { type: "strikethrough", content: [span] };
      if (run.underline) span = { type: "underline", content: [span] };
      if (run.vertical) span = { type: run.vertical, content: [span] };
      if (run.color) span = { type: "textStyle", color: run.color, content: [span] };
      if (run.highlight) span = { type: "highlight", color: run.highlight, content: [span] };
      content.push(span);
      at = end;
    }
    if (at < bytes.length) content.push(chunk(at, bytes.length));
    if (content.length === 1 && content[0].type === "math")
      return { blocks: [{ type: "math",tex:content[0].tex }] };
    return { blocks: [{ type: "paragraph", align, content }] };
  } catch {
    return literal;
  }
}
