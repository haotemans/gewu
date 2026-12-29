import { cleanup, effect, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { Icon } from "./Art";
import { FileBadge } from "./LibraryControls";
import { hint, rail, Tool, toolFocus } from "./ReaderControls";
import { partLabel } from "./passages";
import { api, type Doc, type ReadingLink } from "./sdk";
import { tokens as t, ui } from "./theme";

// Never infer provenance from a Markdown fragment. The host matches the
// note's saved revision to its receipts. A late result belongs to that tab.
export function noteSources(current: () => Doc | undefined) {
  const rows = signal<ReadingLink[]>([]), status = signal<"loading" | "failed" | "ready">("ready");
  let generation = 0;
  cleanup(() => { generation++; });
  function reload() {
    const d = current(), ticket = ++generation;
    rows.set([]);
    status.set(d ? "loading" : "ready");
    if (!d) return;
    void api.readingNoteLinks(d).then((links) => {
      if (ticket !== generation) return;
      if (!Array.isArray(links)) { status.set("failed"); return; }
      rows.set(links);
      status.set("ready");
    }, () => { if (ticket === generation) status.set("failed"); });
  }
  effect(reload);
  return { rows, status, reload };
}

function location(d: Doc, link: ReadingLink) {
  if (d.kind === "note") return "正文";
  // The part key may not be the ordinal in a reordered workbook or deck.
  if (/\.xlsx$/i.test(d.title)) return "工作表";
  if (/\.pptx$/i.test(d.title)) return "幻灯片";
  return partLabel(d.title, link.part);
}

export function NoteSources(p: {
  index: ReturnType<typeof noteSources>; docs: Doc[]; open: (request: string) => void;
}) {
  const count = signal(6);
  effect(() => { p.index.rows(); count.set(6); });
  return (
    <>
      <If when={p.index.status() === "loading"}>
        <Text style={{ color: t.secondary, fontSize: 13 }}>正在核对笔记来源…</Text>
      </If>
      <If when={p.index.status() === "failed"}>
        <Text style={{ color: t.secondary, fontSize: 13 }}>暂时无法核对笔记来源，可在预览中查看原文链接。</Text>
        <Tool label="重新核对" icon="rotate-cw" onPress={p.index.reload} />
      </If>
      <Each of={p.index.rows().slice(0, count())} key={(r) => r.request}>
        {(row, i) => {
          const doc = () => p.docs.find((d) => d.id === row().id);
          const ok = () => doc()?.rev === row().rev;
          const title = () => doc()?.title ?? "来源已移动或归档";
          const detail = () => (ok() ? location(doc()!, row()) : "原始版本不可用") + " · 版本 " + row().rev;
          return (
            <Button disabled={!ok()} onPress={() => p.open(row().request)} tooltip={hint(title() + " · " + detail())}
              accessibilityLabel={"来源 " + (i()+1) + " · " + title() + " · " + detail()}
              style={{ ...rail, gap: 10, borderWidth: 1, borderColor: t.hairline, borderRadius: ui.radius,
                padding: 11, backgroundColor: t.paper }}
              focusVisibleStyle={toolFocus()} hoverStyle={{ backgroundColor: t.mistBlueSoft, borderColor: t.mistBlueBorder }}>
              <If when={!!doc()} else={<Icon name="file-text" color={t.tertiary} size={18} />}>
                <FileBadge doc={doc()!} />
              </If>
              <View style={{ flex: 1, gap: 3 }}>
                <Text style={{ color: t.ink, fontSize: 13.5, fontWeight: 600, numberOfLines: 2 }}>{title()}</Text>
                <Text style={{ color: ok() ? t.secondary : t.dangerText, fontSize: 12 }}>{detail()}</Text>
              </View>
              <If when={ok()}><Icon name="corner-up-left" color={t.mistBlueText} size={15} /></If>
            </Button>
          );
        }}
      </Each>
      <If when={count() < p.index.rows().length}>
        <Tool label="显示更多引用" icon="chevron-down" onPress={() => count.set(count()+6)} />
      </If>
    </>
  );
}
