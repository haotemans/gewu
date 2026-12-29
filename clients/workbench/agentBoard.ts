import type { GuidePoint, ReadingSource } from "./sdk";

export const diagramGoal = "请把选文整理为 2 至 6 个便于复习的要点，用中文解释。";
export const diagramFormat = "\n\n用一行 # 总标题 开始，每项依次写 ## 短标题、一段解释和一行 > 原文摘录。摘录必须逐字出自一段选文，保留数字与单位，不加引号、省略号或来源编号。引用编号放在解释里。";

type AnchoredPoint = GuidePoint & { source: number };

// Parse a restricted Markdown outline. Never use an identifier, URL,
// numeric citation or instruction in model output to choose a document.
// A point needs a unique verbatim hit in the explicitly approved evidence.
function resolve(quote: string, sources: ReadingSource[]) {
  let match: number | undefined;
  for (let i=0; i<sources.length; i++) {
    const text=sources[i].quote;
    const at=text.indexOf(quote);
    if (at<0) continue;
    if (match !== undefined || text.indexOf(quote,at+1)>=0) return;
    match=i;
  }
  return match;
}

export function agentBoard(response: string, sources: ReadingSource[]) {
  if (response.length > 128*1024 || !sources.length || sources.length>16) return;
  const points: AnchoredPoint[]=[];
  let title="",label="",quote="",detail: string[]=[],ambiguous=false,seen=0;
  let fence="";
  function finish() {
    const body=detail.join("\n").trim();
    if (points.length>=6 || ambiguous || !label || label.length>60 || !body || body.length>1200 ||
        !quote || quote.length>600 || points.some((p)=>p.label===label || p.quote===quote)) return;
    const source=resolve(quote,sources);
    if (source !== undefined) points.push({label,detail:body,quote,source});
  }
  for (const raw of response.split(/\r?\n/)) {
    const line=raw.trim();
    if (fence) {
      if (line.startsWith(fence)) fence="";
      continue;
    }
    if (line.startsWith("```") || line.startsWith("~~~")) {
      fence=line.slice(0,3);
      continue;
    }
    if (line.startsWith("# ") && !label && !title) title=line.slice(2).trim();
    else if (/^#{2,3}\s/.test(line)) {
      finish();
      if (++seen>24) return;
      label=line.replace(/^#+\s+/,"").trim().replace(/^\*\*(.+)\*\*$/,"$1");
      quote="";
      detail=[];
      ambiguous=false;
    } else if (label) {
      if (line.startsWith(">")) {
        if (quote) ambiguous=true;
        quote=line.slice(1).trim();
      } else detail.push(raw);
    }
  }
  finish();
  if (points.length < 2) return;
  return {title:title && title.length<=64 ? title : "研读要点",points,partial:points.length!==seen};
}

export type AgentReference = { text: string; focus?: string; checks?: string };

// Only the labels of matched points can be inserted via the explicit
// checklist action. Keep the model's syntax out of Markdown in this path.
export function agentChecks(points: GuidePoint[], checked: number[]) {
  const safe = (value: string) => value.replace(/\s+/g," ").trim()
    .replace(/[\\\x60*_\[\]<>{}#!|$~]/g,"\\$&");
  return points.map((point,i) => "- [" + (checked.includes(i) ? "x" : " ") + "] " + safe(point.label)).join("\n");
}
