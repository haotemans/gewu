import type { Sheet } from "./passages";
import { api, query, SessionChanged, type Doc, type Part } from "./sdk";

export type OfficeTab = { part: number; label: string };
// Manifest positions are for display only. Source anchors always carry the
// original index, including when a user has reordered the deck or workbook.
export async function officeOrder(doc: Doc): Promise<OfficeTab[]> {
  if (!/\.(pptx|xlsx)$/i.test(doc.title)) return [];
  try { return await api.officeOrder(doc); }
  catch (e) {
    if (e instanceof SessionChanged) throw e;
    return []; // Legacy index and text-only fallback.
  }
}

export function tabLabel(title: string, tab: OfficeTab) {
  return /\.xlsx$/i.test(title) ? "工作表 · " + tab.label : tab.label;
}

export async function filePassages(doc: Doc, offset?: number) {
  const tabs = await officeOrder(doc);
  const fetchPage = (from: number) => query<Part[]>("parts", { id: doc.id, offset: from });
  if (offset !== undefined && !tabs.length) return fetchPage(offset);
  const items: Part[] = [];
  if (offset !== undefined) {
    // Only read batches intersecting these 25 visible entries. A slide's
    // position on screen does not imply its position in the search index.
    const visible = tabs.slice(offset,offset + 25);
    const pages = new Set(visible.map((t) => t.part - t.part % 25));
    for (const from of pages) items.push(...await fetchPage(from));
    return orderByManifest(doc.title,items,visible,true);
  }
  for (;;) {
    const batch = await fetchPage(items.length ? items[items.length-1].part+1 : 0);
    items.push(...batch);
    if (batch.length < 25) break;
  }
  return orderByManifest(doc.title,items,tabs);
}

export function orderByManifest(title: string, items: Part[], tabs: OfficeTab[], subset = false) {
  if (!tabs.length && !subset) return items;
  const lookup = new Map(items.map((p) => [p.part,p]));
  const ordered: Part[] = [];
  for (const tab of tabs) {
    const p = lookup.get(tab.part);
    if (p) {
      ordered.push({ ...p, label: tabLabel(title,tab) });
      lookup.delete(tab.part);
    }
  }
  if (!subset) for (const p of lookup.values()) ordered.push(p);
  return ordered;
}

type ViewBase = { part: number; assets: string[]; omitted: number; tabs?: OfficeTab[] };
export type WordRun = { math?: boolean; start: number; end: number; bold?: boolean; italic?: boolean; underline?: boolean;
  strike?: boolean; color?: string; highlight?: string; vertical?: "subscript" | "superscript" };
export type ParagraphStyle = {
  part: number; level?: number; size?: number; color?: string; fill?: string; before?: number; after?: number;
  bold: boolean; italic: boolean; align: "left" | "center" | "right"; indent?: number; marker: string;
  depth: number; cellFill?: string; columns: number[]; merge?: "start" | "continue"; runs: WordRun[];
  pictures: { asset: number; width?: number; height?: number; alt: string }[];
};
export type WordView = ViewBase & { kind: "word"; paragraphs: ParagraphStyle[]; outline: { part: number; level: number }[] };
export type Shape = {
  x: number; y: number; w: number; h: number; kind: "rect" | "rounded" | "ellipse" | "line" |
    "triangle" | "diamond" | "rightArrow" | "leftArrow" | "upArrow" | "downArrow";
  flipX?: boolean; flipY?: boolean; startArrow?: boolean; endArrow?: boolean;
  asset?: number; fill?: string; stroke?: string; lineWidth?: number; rotation?: number;
  left?: number; right?: number; top?: number; bottom?: number; anchor: "top" | "bottom" | "center";
  lines: { text: string; size: number; color?: string; align: "left" | "center" | "right";
    bold: boolean; italic: boolean; marker?: string }[];
};
export type SlideView = ViewBase & { kind: "slide"; width: number; height: number; fill: string; shapes: Shape[] };
type Format = { kind: "percent" | "number" | "date" | "time" | "datetime"; digits?: number; group?: boolean };
type ExcelStyle = { fill?: string; color?: string; bold: boolean; align?: "left" | "center" | "right"; format?: Format };
export type SheetView = ViewBase & { kind: "sheet"; date1904: boolean; styles: ExcelStyle[];
  cells: Record<string, { style: number; formula: boolean; kind: "number" | "bool" | "text" }>; merged: string[];
  widths: { first: number; last: number; width: number }[] };
export type OfficeView = WordView | SlideView | SheetView;

export type Entry = { index: number; part: Part; style?: ParagraphStyle };
export type TableCell = { column: number; span: number; entries: Entry[]; weight: number; continued: boolean };
type TableRow = { number: number; cells: TableCell[] };
export type Block = { key: number; entry?: Entry; rows?: TableRow[]; columns?: number };

// Bound each layout request. Keep short tables together, and keep cell
// paragraphs in a row together when a large table has to span several views.
export function wordWindows(parts: Part[]) {
  const pages: number[] = [];
  for (let start = 0; start < parts.length;) {
    pages.push(start);
    let end = Math.min(start + 28, parts.length);
    const cell = parts[end - 1].metadata?.cell;
    if (cell && parts[end]?.metadata?.cell?.table === cell.table) {
      while (parts[end]?.metadata?.cell?.table === cell.table && end - start < 64) end++;
      if (parts[end]?.metadata?.cell?.row === parts[end - 1].metadata?.cell?.row &&
        parts[end]?.metadata?.cell?.table === cell.table) {
        const limit = end;
        while (end > start && parts[end - 1].metadata?.cell?.row === parts[limit].metadata?.cell?.row &&
               parts[end - 1].metadata?.cell?.table === cell.table) end--;
        if (end === start) end = limit;
      }
    }
    start = end;
  }
  return pages;
}

export function blocks(parts: Part[], start: number, end: number, view?: WordView, plain = false) {
  const byPart = new Map(view?.paragraphs.map((p) => [p.part,p]));
  const result: Block[] = [];
  let table: Block | undefined, last = -1;
  for (let index = start; index < end; index++) {
    const part = parts[index];
    if (!part || part.metadata?.hidden) continue;
    if (plain) {
      result.push({ key: index, entry: { index, part: { ...part, metadata: null } } });
      continue;
    }
    const entry: Entry = { index, part, style: byPart.get(part.part) };
    const cell = part.metadata?.cell;
    if (!cell || cell.span < 1 || cell.column + cell.span > 64) {
      result.push({ key: index, entry });
      table = undefined;
      continue;
    }
    if (!table || last !== cell.table) {
      table = { key: index, rows: [], columns: 1 };
      result.push(table);
      last = cell.table;
    }
    const rows = table.rows!;
    let row = rows[rows.length-1];
    if (!row || row.number !== cell.row) {
      row = { number: cell.row, cells: [] };
      rows.push(row);
    }
    table.columns = Math.max(table.columns!,cell.column + cell.span);
    const previous = row.cells[row.cells.length-1];
    if (previous?.column === cell.column) {
      previous.entries.push(entry);
    } else {
      const sizes = entry.style?.columns ?? [];
      const weight = sizes.length >= cell.column + cell.span
        ? sizes.slice(cell.column,cell.column + cell.span).reduce((a,b) => a+b,0) : cell.span;
      if (entry.style?.merge === "continue") {
        const prev = rows[rows.length - 2]?.cells.find((c) => c.column === cell.column);
        if (prev) prev.continued = true;
      }
      row.cells.push({ column: cell.column, span: cell.span, entries: [entry], weight, continued: false });
    }
  }
  return result;
}

// Shared headers are poor menu labels. Prefer the first distinctive line
// on each slide without changing the document text used for citations.
export function slideHeadings(parts: Part[]) {
  const lines = parts.map((part) => part.text.slice(0,600).split("\n")
    .map((line) => line.trim().replace(/\s+/g," ")).filter((line) => line && !/^\d+(?:\s*\/\s*\d+)?$/.test(line)).slice(0,6));
  const counts = new Map<string,number>();
  for (const rows of lines) {
    for (const line of new Set(rows)) counts.set(line,(counts.get(line) ?? 0)+1);
  }
  return lines.map((rows) => (rows.find((line) => counts.get(line) === 1) ?? rows[0] ?? "").slice(0,40));
}

export type SheetLocation = { row: number; column?: number };
export function sheetLocation(sheet: Sheet, quote: string): SheetLocation | undefined {
  const text = quote.trim();
  if (!text) return;
  const ref = /^([A-Z]{1,3})([1-9]\d*)=/.exec(text);
  if (ref) {
    const row = sheet.rows.findIndex((r) => r.index === ref[2]);
    const column = sheet.keys.indexOf(ref[1]);
    if (row >= 0 && column >= 0 && sheet.rows[row][ref[1]] !== undefined &&
        (ref[0]+sheet.rows[row][ref[1]]).trim() === text) return { row, column: column+1 };
  }
  const row = sheet.quotes.indexOf(text);
  if (row >= 0) return { row };
}

export function colNumber(key: string) {
  return Array.from(key).reduce((n,c) => n * 26 + c.charCodeAt(0) - 64,0);
}

export function columnWidth(view: SheetView | undefined, key: string) {
  const n = colNumber(key);
  return view?.widths.find((w) => n >= w.first && n <= w.last)?.width ?? 118;
}

function excelDate(value: number, alternate: boolean, kind: string) {
  if (value < 0 || value > 2958465) return;
  const days = Math.floor(value);
  const time = Math.round((value - days) * 86400) % 86400;
  const origin = alternate ? Date.UTC(1904,0,1) : Date.UTC(1899,11,31);
  const day = days === 60 && !alternate ? "1900-02-29" : // Excel's historic leap year convention.
    new Date(origin + (days - (!alternate && days > 60 ? 1 : 0)) * 86400000).toISOString().slice(0,10);
  const clock = new Date(time * 1000).toISOString().slice(11,19);
  return kind === "date" ? day : kind === "time" ? clock : day + " " + clock;
}

// Display formatting must not change the searchable quote or its address.
export function displayCell(view: SheetView | undefined, address: string, raw: string) {
  const record = view?.cells[address];
  const style = record && view?.styles[record.style];
  const format = style?.format;
  const number = Number(raw);
  let text = raw;
  if (record?.formula && !raw.trim()) text = "未缓存";
  else if (record?.kind === "bool" && (raw === "0" || raw === "1")) text = raw === "1" ? "TRUE" : "FALSE";
  else if (record?.kind === "number" && raw.trim() && Number.isFinite(number) && format) {
    if (format.kind === "number" || format.kind === "percent") {
      const percent = format.kind === "percent";
      if (Math.abs(number) < 1e18) {
        const fixed = (number * (percent ? 100 : 1)).toFixed(format.digits ?? 0);
        const [integer, fraction] = fixed.split(".");
        text = (format.group ? integer.replace(/\B(?=(\d{3})+(?!\d))/g,",") : integer) +
          (fraction ? "." + fraction : "") + (percent ? "%" : "");
      }
    } else text = excelDate(number, !!view?.date1904, format.kind) ?? raw;
  }
  return { text, style, formula: !!record?.formula };
}

// Never treat a converted PDF page as a permanent Office address. Resolve
// only one unambiguous substring in exactly one original indexed part.
export function printedMatch(parts: Part[], words: { text: string }[]) {
  if (!words.length || words.length > 1024) return;
  const compact = words.map((w) => w.text).join("").replace(/\s+/g,"");
  if (!compact || compact.length > 8000) return;
  let result: { index: number; quote: string } | undefined;
  for (let index=0; index<parts.length; index++) {
    const text=parts[index].text, body=text.replace(/\s+/g,"");
    const start=body.indexOf(compact);
    if (start < 0) continue;
    if (result || body.indexOf(compact,start+1) >= 0) return;
    let at=0, from=0;
    for (let i=0; i<text.length; i++) {
      if (/\s/.test(text[i])) continue;
      if (at === start) from=i;
      if (++at === start + compact.length) {
        result={ index,quote:text.slice(from,i+1) };
        break;
      }
    }
  }
  return result;
}
