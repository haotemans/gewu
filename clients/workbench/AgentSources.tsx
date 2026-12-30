import { cleanup, signal, Text, View } from "nsh";
import { Button, Input, Toolbar } from "nsh/base";
import { documentName, filenameStyle } from "./LibraryControls";
import { Icon } from "./Art";
import { Tool, rail, toolFocus } from "./ReaderControls";
import { excerptLimit, partLabel } from "./passages";
import { filePassages, officeOrder, tabLabel } from "./office";
import { api, type Doc, type Part, type ReadingSource, type StudyPack, type StudySelection } from "./sdk";
import { tokens as t } from "./theme";

export type Clip = { doc: Doc; label: string; source: ReadingSource; selected?: boolean };
export type AgentSeed = {
  key: string; doc: Doc; clips: Clip[]; goal: string; diagram?: boolean; warning?: string;
  study?: boolean; pack?: StudyPack; selection?: StudySelection;
  origin?: { note: Doc; request: string };
};

// Preserve the server's source numbering. A display label never changes
// the original part key, including a reordered slide deck or workbook.
export async function sourceClips(docs: Doc[], sources: ReadingSource[]): Promise<Clip[]> {
  const labels = new Map<string,string>();
  const ids = new Set(sources.map((s) => s.id));
  for (const doc of docs.filter((d) => ids.has(d.id) && d.kind === "file")) {
    for (const tab of await officeOrder(doc)) labels.set(doc.id+"/"+tab.part, tabLabel(doc.title,tab));
  }
  return sources.map(({ id, rev, part, quote }) => {
    const doc = docs.find((d) => d.id === id && d.rev === rev);
    if (!doc) throw Error("部分资料已经更新，请重新选择。");
    const label = doc.kind === "note" ? "正文" : labels.get(id+"/"+part) ?? partLabel(doc.title,part);
    return { doc, label, source: { id, rev, part, quote } };
  });
}

const small = () => ({ color: t.secondary, fontSize: 12.5, lineHeight: 19 });
const title = () => ({ fontWeight: 600, color: t.ink, fontSize: 14 } as const);
const field = () => ({ borderRadius: 9, backgroundColor: t.paper, padding: 11, fontSize: 14, color: t.ink,
  borderWidth: 1, borderColor: t.borderStrong } as const);

export function excerpt(doc: Doc, passage: Part): Clip {
  return { doc, label: partLabel(doc.title, passage.part, passage.label),
    source: { id: doc.id, rev: doc.rev, part: passage.part, quote: passage.text.trim() } };
}

export async function passages(doc: Doc, offset = 0): Promise<Part[]> {
  if (doc.kind === "file") return filePassages(doc,offset);
  const note = await api.get(doc.id);
  if (note.archived || note.book !== doc.book || note.rev !== doc.rev || note.content.kind !== "note")
    throw Error("资料已更改，请重新打开。");
  return [{ part: 0, label: doc.title, text: note.content.text }];
}

export function clipId(clip: Clip) {
  return [clip.doc.id, clip.doc.rev, clip.source.part, clip.source.quote].join("/");
}

export function AgentSources(p: {
  book: string; docs: Doc[]; clips: Clip[]; onChange: (items: Clip[]) => void;
  capture: () => Promise<Clip>; disabled: boolean; study?: boolean;
}) {
  const limit = () => p.study ? 64 : 16;
  const visible = signal(3);
  const filter = signal(""), notice = signal(""), picking = signal(false);
  const doc = signal<Doc | undefined>(undefined), parts = signal<Part[]>([]), offset = signal(0);
  const edit = signal<Clip | undefined>(undefined), quote = signal(""), working = signal(false);
  const available = () => p.docs.filter((d) => d.book === p.book && ["file", "note"].includes(d.kind) &&
    documentName(d).toLowerCase().includes(filter().trim().toLowerCase()));
  let closed = false;
  cleanup(() => { closed = true; });
  function reset() {
    picking.set(false);
    edit.set(undefined);
    doc.set(undefined);
    filter.set("");
    parts.set([]);
    notice.set("");
  }
  async function act(fn: () => Promise<void>) {
    if (working() || p.disabled) return;
    working.set(true);
    notice.set("");
    try { await fn(); } catch (e) {
      if (!closed) notice.set(String(e));
    } finally { if (!closed) working.set(false); }
  }
  function add(item: Clip) {
    if (closed) return;
    if (p.clips.some((old) => clipId(old) === clipId(item))) return notice.set("已添加这段原文。");
    if (p.clips.length >= limit()) return notice.set("一次最多选择 " + limit() + " 段。");
    if (!item.source.quote || Array.from(item.source.quote).length > excerptLimit)
      return notice.set("请选择 1 至 8000 字的连续原文。");
    p.onChange([...p.clips, item]);
    reset();
  }
  function choose(d: Doc, first: number) {
    void act(async () => {
      const batch = await passages(d, first);
      if (closed) return;
      doc.set(d);
      parts.set(batch);
      offset.set(first);
    });
  }
  function begin(clip: Clip) {
    edit.set(clip);
    quote.set(Array.from(clip.source.quote).slice(0, excerptLimit).join(""));
    notice.set("");
  }
  const valid = () => !!quote().trim() && edit()?.source.quote.includes(quote().trim()) &&
    Array.from(quote().trim()).length <= excerptLimit;
  const more = () => parts().length >= 25;
  return (
    <View style={{ gap: 9 }}>
      <View style={{ ...rail, flexWrap: "wrap" }}>
        <Text style={{ ...title(), flexGrow: 1 }}>{"引用原文  " + p.clips.length + " / " + limit()}</Text>
        <Toolbar accessibilityLabel="添加原文" style={rail}>
          <Tool icon="quote" label="加入当前选文" onPress={() => void act(async () => add(await p.capture()))}
            disabled={working() || p.disabled || picking()} tip="在左侧划选文字或选中段落后添加" />
          <Tool icon={picking() ? "x" : "plus"} label={picking() ? "收起" : "选资料"} kind="subtle"
            disabled={working() || p.disabled} onPress={() => { const show = !picking(); reset(); picking.set(show); }} />
        </Toolbar>
      </View>
      <If when={picking()}>
        <View style={{ backgroundColor: t.paperSubtle, borderRadius: 12, padding: 10, gap: 8 }}>
          <If when={!doc()}>
            <Input value={filter()} onChange={(e) => filter.set(e.value)} style={field()} placeholder="在本册中找资料" />
            <Each of={available()} key={(d) => d.id}>
              {(d) => (
                <Button accessibilityLabel={"选择资料 " + d().title} disabled={working()} onPress={() => choose(d(),0)}
                  style={{ ...rail, padding: 7, borderRadius: 7 }} hoverStyle={{ backgroundColor: t.mistBlueSoft }}
                  focusVisibleStyle={toolFocus()}>
                  <Text style={{ ...title(), ...filenameStyle, flex: 1 }}>{documentName(d())}</Text>
                  <Icon name="chevron-right" size={14} />
                </Button>
              )}
            </Each>
            <If when={!available().length}><Text style={small()}>本册中没有匹配的资料。</Text></If>
          </If>
          <If when={!!doc()}>
            <View style={rail}>
              <Tool icon="chevron-left" name="返回上一级" disabled={working()} onPress={() => {
                if (edit()) edit.set(undefined); else doc.set(undefined);
                notice.set("");
              }} />
              <Text style={{ ...title(), ...filenameStyle, flex: 1 }}>{documentName(doc())}</Text>
              <If when={!edit() && (offset() > 0 || more())}>
                <Tool label="前 25 段" disabled={!offset() || working()} onPress={() => choose(doc()!,Math.max(0,offset()-25))} />
                <Tool label="后 25 段" disabled={!more() || working()}
                  onPress={() => choose(doc()!,offset()+25)} />
              </If>
            </View>
            <If when={!!edit()} else={
              <>
                <Each of={parts().filter((v) => v.text.trim())} key={(v) => v.part}>
                  {(v) => (
                    <Button onPress={() => begin(excerpt(doc()!,v()))} disabled={working()}
                      style={{ padding: 9, backgroundColor: t.paper, borderRadius: 8, gap: 3 }}
                      focusVisibleStyle={toolFocus()} hoverStyle={{ backgroundColor: t.mistBlueSoft }}>
                      <Text style={{ ...small(), color: t.mistBlueText }}>{partLabel(doc()?.title ?? "", v().part, v().label)}</Text>
                      <Text style={{ ...small(), color: t.ink, numberOfLines: 2 }}>{v().text}</Text>
                    </Button>
                  )}
                </Each>
                <If when={!parts().some((v) => v.text.trim())}><Text style={small()}>这里没有索引文字。</Text></If>
              </>
            }>
              <Text style={small()}>保留一段连续原文，可删除首尾。长段默认取前 8000 字。</Text>
              <Input multiline value={quote()} onChange={(e) => quote.set(e.value)}
                style={{ ...field(), height: 136, lineHeight: 22 }} />
              <Tool label={valid() ? "添加这段原文" : "请保留连续原文"} kind="subtle" disabled={!valid()}
                onPress={() => { const clip = edit()!; add({ ...clip, source: { ...clip.source, quote: quote().trim() } }); }} />
            </If>
          </If>
        </View>
      </If>
      <If when={!!notice()}><Text style={{ ...small(), color: t.creamText }}>{notice()}</Text></If>
      <Each of={p.clips.slice(0,visible())} key={clipId}>
        {(item, i) => (
          <View style={{ ...rail, padding: 10, gap: 10, borderRadius: 10, backgroundColor: t.paperSubtle }}>
            <View style={{ borderRadius: 7, backgroundColor: t.mistBlueSoft, width: 26, height: 26, justifyContent: "center", alignItems: "center" }}>
              <Text style={{ ...title(), fontSize: 12.5, color: t.mistBlueText }}>{i()+1}</Text>
            </View>
            <View style={{ flex: 1, gap: 3 }}>
              <Text style={{ ...title(), numberOfLines: 1 }}>{documentName(item().doc) + " · " + item().label}</Text>
              <Text style={{ ...small(), numberOfLines: 2 }}>{item().source.quote}</Text>
            </View>
            <Tool name={"移除选文 " + (i()+1)} icon="x" disabled={p.disabled}
              onPress={() => p.onChange(p.clips.filter((_,n) => n !== i()))} />
          </View>
        )}
      </Each>
      <If when={p.clips.length > 3}>
        <View style={{...rail,flexWrap:"wrap"}}>
          <If when={visible() < p.clips.length}>
            <Tool icon="chevron-down" label={"更多选段 · 余 " + (p.clips.length - visible())}
              onPress={() => visible.set(visible()+8)} disabled={p.disabled} />
          </If>
          <If when={visible()>3}><Tool label="收起选段" onPress={() => visible.set(3)} /></If>
          <Tool label="清空选段" disabled={p.disabled} onPress={() => { p.onChange([]); reset(); visible.set(3); }} />
        </View>
      </If>
    </View>
  );
}
