import { Clipboard, Image, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { Icon } from "./Art";
import { FileBadge } from "./LibraryControls";
import { ReadingText } from "./ReadingText";
import { hint, rail, Tool, toolFocus } from "./ReaderControls";
import type { Doc } from "./sdk";
import type { Diagram } from "./TeachingDiagram";
import { tokens as t, ui } from "./theme";

export type ChatTurn = { id: string; question: string; answer: string; hits?: Doc[]; diagram?: Diagram };
export type Review = { request: string; selection: string; practice: boolean;
  question: string; text: string; model: string };

function AnswerActions(p: { answer: string; diagram?: () => void }) {
  const status = signal("");
  async function copy() {
    const result = await Clipboard.writeText(p.answer).catch(() => "failed");
    status.set(result === "written" ? "已复制" : result === "requested" ? "已请求复制" : "复制失败，请手动选择文字");
  }
  return (
    <View style={{ ...rail, flexWrap: "wrap" }}>
      <Tool name="复制回答" icon="copy" onPress={() => void copy()} />
      <If when={!!p.diagram}>
        <Tool icon="image" label="生成讲解图" onPress={() => p.diagram?.()} />
      </If>
      <If when={!!status()}><Text style={ui.caption}>{status()}</Text></If>
    </View>
  );
}

function Question(p: { text: string }) {
  return (
    <View style={{ alignSelf: "flex-end", maxWidth: "88%", borderRadius: 16,
      paddingHorizontal: 13, paddingVertical: 9, backgroundColor: t.track }} selectable>
      <Text style={{ color: t.ink, fontSize: 14, lineHeight: 22 }}>{p.text}</Text>
    </View>
  );
}

export function ChatTranscript(p: {
  turns: ChatTurn[]; review?: Review; busy: boolean; side?: boolean;
  open: (d: Doc) => void; confirm: () => void; cancel: () => void; diagram?: (turn: ChatTurn) => void;
  reveal: (y: number) => void;
}) {
  return (
    <View style={{ gap: 20 }}>
      <Each of={p.turns} key={(turn) => turn.id}>
        {(turn) => (
          <View style={{ gap: 12 }} onLayout={(e) => {
            if (!p.review && turn().id === p.turns.at(-1)?.id) p.reveal(e.bounds.origin.y);
          }}>
            <Question text={turn().question} />
            <If when={!!turn().hits} else={
              <View style={{ gap: 4 }}>
                <If when={!!turn().answer}>
                  <ReadingText text={turn().answer} compact={p.side} />
                  <AnswerActions answer={turn().answer} diagram={p.diagram && !turn().diagram ? () => p.diagram?.(turn()) : undefined} />
                </If>
                <If when={!!turn().diagram}>
                  <Button accessibilityLabel="查看讲解图" onPress={() => p.diagram?.(turn())}
                    style={{ gap: 6, padding: 7, borderRadius: 12, backgroundColor: t.paperSubtle }}
                    hoverStyle={{ backgroundColor: t.hover }} focusVisibleStyle={toolFocus()}>
                    <Image src={turn().diagram?.image ?? ""} fadeDuration={0}
                      style={{ width: "100%", height: p.side ? 220 : 310, objectFit: "contain", pointerEvents: "none" }} />
                    <Text style={ui.caption}>{turn().diagram?.style + " · 查看大图与复制"}</Text>
                  </Button>
                </If>
              </View>
            }>
              <Text style={ui.section}>{"“" + turn().question + "”  ·  " + (turn().hits?.length ?? 0) + " 条结果"}</Text>
              <If when={!turn().hits?.length}>
                <Text style={{ ...ui.text, color: t.secondary }}>没有匹配的资料。试试更短的关键词，或更换检索范围。</Text>
              </If>
              <Each of={turn().hits ?? []} key={(d) => d.id}>
                {(d) => (
                  <Button style={{ ...rail, gap: 8, padding: 6, borderRadius: 8 }} onPress={() => p.open(d())}
                    tooltip={hint(d().title)} hoverStyle={{ backgroundColor: t.hover }} focusVisibleStyle={toolFocus()}>
                    <FileBadge doc={d()} small />
                    <Text style={{ ...ui.text, flex: 1, numberOfLines: 2, color: t.mistBlueText }}>{d().title}</Text>
                    <Icon name="arrow-up-right" color={t.mistBlueText} size={14} />
                  </Button>
                )}
              </Each>
            </If>
          </View>
        )}
      </Each>
      <If when={!!p.review}>
        <View style={{ gap: 12 }} onLayout={(e) => p.reveal(e.bounds.origin.y)}>
          <Question text={p.review?.question ?? ""} />
          <Text style={ui.section}>核对要发送的内容</Text>
          <View selectable><Text style={{ ...ui.text, lineHeight: 22 }}>{p.review?.text}</Text></View>
          <View style={{ ...rail, flexWrap: "wrap" }}>
            <Tool icon="pencil-line" label="返回修改" disabled={p.busy} onPress={p.cancel} />
            <Tool kind="brand" icon="arrow-up" label={"确认发送至 " + p.review?.model} disabled={p.busy} onPress={p.confirm} />
          </View>
        </View>
      </If>
    </View>
  );
}
