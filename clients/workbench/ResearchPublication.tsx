import { token, cleanup, effect, Scroll, signal, Text, View } from "nsh";
import { Icon } from "./Art";
import { researchPublication, SessionChanged, type PublishedResearchSources, type ResearchCursor,
  type ResearchPreview, type ResearchReceipt, type ResearchSourcePin, type ReviewedChat } from "./sdk";
import { tokens } from "./theme";

const subdued = () => ({ fontSize: 12, color: tokens.secondary });
const row = { flexDirection: "row", alignItems: "center", gap: 8 } as const;

function Action(p: { label: string; icon: string; primary?: boolean; disabled?: boolean; action: () => void }) {
  return <View role="button" disabled={!!p.disabled} disabledStyle={{ opacity: 0.45 }}
    onPress={p.action} style={{ ...row, alignSelf: "flex-start",
    height: 34, borderRadius: 999, paddingHorizontal: 12,
    backgroundColor: p.primary ? tokens.mistBlue : tokens.mistBlueSoft,
    backgroundImage: p.primary ? tokens.brandGradient : undefined,
    borderWidth: p.primary ? 0 : 1,
    borderColor: tokens.mistBlueBorder }}
    hoverStyle={{ opacity: 0.88 }}>
    <Icon name={p.icon} size={15} color={p.primary ? token("brand-on") : tokens.mistBlueText} />
    <Text style={{ fontSize: 13, fontWeight: 550, color: p.primary ? token("brand-on") : tokens.mistBlueText }}>{p.label}</Text>
  </View>;
}

export function ResearchSources(p: {
  note: ResearchReceipt;
  canOpen: () => boolean;
  isCurrent: (pin: ResearchSourcePin) => boolean;
}) {
  const { id, book, rev } = p.note;
  const pins = signal<ResearchSourcePin[]>([]), opened = signal(false), pending = signal(false), error = signal("");
  const sources = signal<NonNullable<PublishedResearchSources["sources"]>>([]);
  const currentlyScoped = () => pins().length > 0 && pins().every(p.isCurrent);
  const stale = "原送审资料已变化或不可用，未用其他资料替换。";
  let closed = false, wasScoped = false, generation = 0;
  cleanup(() => { closed = true; });
  // Discovery reads pins, not excerpts. Live snapshots may remove a pin or
  // advance its revision while a previously checked response is in transit.
  void researchPublication.sources(book, id, rev, false).then((result) => {
    if (!closed && result.published && result.pins?.length) pins.set(result.pins);
  }, () => {});
  effect(() => {
    const scoped = currentlyScoped();
    if (wasScoped && !scoped) {
      generation++;
      sources.set([]);
      pending.set(false);
      error.set(stale);
    }
    wasScoped = scoped;
  });
  function toggleSources() {
    if (pending() || closed || !pins().length) return;
    if (opened()) {
      opened.set(false);
      sources.set([]);
      return;
    }
    if (!p.canOpen()) return;
    opened.set(true);
    if (!currentlyScoped()) {
      error.set(stale);
      return;
    }
    pending.set(true);
    error.set("");
    const request = ++generation;
    const inScope = () => !closed && request === generation && currentlyScoped();
    void researchPublication.sources(book, id, rev, true).then((result) => {
      if (!inScope()) return;
      if (!result.published || !result.sources?.length) throw Error("missing approved evidence");
      sources.set(result.sources);
    }).catch((e) => {
      if (inScope()) error.set(e instanceof SessionChanged ? e.message : stale);
    }).finally(() => {
      if (!closed && request === generation) pending.set(false);
    });
  }
  return <If when={pins().length > 0}>
    <View style={{ gap: 7 }}>
      <Action label={opened() ? "收起送审资料" : "送审资料"} icon="layers"
        disabled={pending()} action={toggleSources} />
      <If when={opened()}>
        <If when={pending()}><Text style={subdued()}>核对送审资料…</Text></If>
        <If when={!!error()}><Text style={{ ...subdued(), color: tokens.dangerText }}>{error()}</Text></If>
        <If when={currentlyScoped() && sources().length > 0}>
          <Text style={subdued()}>送审摘录 · 未定位到原页</Text>
          <Scroll style={{ maxHeight: 190 }}>
            <View style={{ gap: 9 }}>
              <Each of={sources()} key="index">{(source) =>
                <View style={{ gap: 3, paddingLeft: 9, borderLeftWidth: 2, borderColor: tokens.mistBlueSoft }}>
                  <Text style={subdued()}>{source().title + " · v" + source().rev + " · 片段 " + source().part}</Text>
                  <Text style={{ fontSize: 13, lineHeight: 19, color: tokens.ink }}>
                    {source().text + (source().truncated ? "…（仅显示开头）" : "")}
                  </Text>
                </View>
              }</Each>
            </View>
          </Scroll>
        </If>
      </If>
    </View>
  </If>;
}

export function ResearchPublication(p: {
  book: string;
  startChat?: string;
  onSaved: () => void;
  onOpen: (receipt: ResearchReceipt) => Promise<void>;
}) {
  const book = p.book;
  const entries = signal<ReviewedChat[]>([]);
  const next = signal<ResearchCursor | null>(null), continued = signal(false);
  const preview = signal<ResearchPreview | undefined>(undefined);
  const busy = signal(false), message = signal(""), saved = signal<ResearchReceipt | undefined>(undefined);
  let closed = false;
  const discard = (token: string) => void researchPublication.discard(token).catch(() => undefined);
  cleanup(() => {
    closed = true;
    const token = preview()?.token;
    if (token) discard(token);
  });
  async function load(after?: ResearchCursor) {
    const page = await researchPublication.list(book, after);
    if (closed) return;
    entries.set(page.items);
    next.set(page.next);
    continued.set(!!after);
  }
  function more() {
    const cursor = next();
    if (cursor) perform(() => load(cursor), "未能读取下一页");
  }
  function perform(fn: () => Promise<void>, failure: string) {
    if (closed || busy() || p.book !== book) return;
    busy.set(true);
    message.set("");
    void fn().catch(() => {
      if (!closed) message.set(failure);
    }).finally(() => {
      if (!closed) busy.set(false);
    });
  }
  if (p.startChat) select(p.startChat);
  else perform(load, "无法读取审阅稿");
  function select(chat: string) {
    perform(async () => {
      const draft = await researchPublication.preview(book, chat, "研究笔记");
      if (closed || p.book !== book) return discard(draft.token);
      preview.set(draft);
    }, "原文或审阅稿已变化，无法预览");
  }
  function back() {
    const draft = preview();
    if (!draft || busy()) return;
    preview.set(undefined);
    discard(draft.token);
  }
  function save() {
    const draft = preview();
    if (!draft || busy() || closed || p.book !== book) return;
    // Remove the confirm action before the request; an uncertain outcome
    // must be checked in the notebook rather than automatically retried.
    preview.set(undefined);
    perform(async () => {
      const receipt = await researchPublication.confirm(draft.token);
      if (closed || p.book !== book) return;
      if (receipt.id !== draft.note.id || receipt.book !== book ||
        !Number.isSafeInteger(receipt.rev) || receipt.rev <= 0) throw Error("确认回执不匹配");
      saved.set(receipt);
      p.onSaved();
    }, "未能确认保存。请先检查笔记本，再重新预览。");
  }
  return <View style={{ gap: 12 }}>
    <If when={busy()}><Text style={subdued()}>处理中…</Text></If>
    <If when={!!message()}><Text style={{ fontSize: 13, color: tokens.dangerText }}>{message()}</Text></If>
    <If when={saved()}>
      <View style={row}>
        <Icon name="circle-check" size={17} color={tokens.emeraldText} />
        <Text style={{ color: tokens.ink, fontSize: 15 }}>已保存到当前笔记本</Text>
      </View>
      <View style={row}>
        <Action label="打开已保存笔记" icon="file-text" primary disabled={busy()} action={() => {
          const receipt = saved();
          if (receipt) perform(() => p.onOpen(receipt), "未能打开已保存笔记");
        }} />
        <Action label="查看其他审阅稿" icon="layers" disabled={busy()} action={() => perform(async () => {
          await load();
          if (!closed) saved.set(undefined);
        }, "无法读取审阅稿")} />
      </View>
    </If>
    <If when={!!preview()}>
      <Text style={{ fontSize: 17, fontWeight: 650, color: tokens.ink }}>{preview()?.note.title}</Text>
      <View style={{ padding: 14, borderRadius: 12, borderCurve: "continuous", backgroundColor: tokens.paperSubtle, borderWidth: 1, borderColor: tokens.borderSubtle }}>
        {/* Raw approval content: never use TextView Markdown/HTML rendering or remote media. */}
        <Text testID="research-markdown" style={{ fontSize: 14, lineHeight: 21, color: tokens.ink }}>
          {preview()?.note.markdown ?? ""}
        </Text>
      </View>
      <Text style={subdued()}>{"原文 · " + (preview()?.note.sources.length ?? 0)}</Text>
      <Each of={preview()?.note.sources ?? []} key="index">
        {(source) => <View style={{ gap: 4, paddingLeft: 9, borderLeftWidth: 2, borderColor: tokens.mistBlueSoft }}>
          <Text style={subdued()}>{source().title + "  ·  v" + source().rev + "  ·  片段 " + source().part}</Text>
          <Text style={{ fontSize: 13, lineHeight: 19, color: tokens.ink }}>{source().text}</Text>
        </View>}
      </Each>
      <View style={row}>
        <Action label="取消预览" icon="x" action={back} />
        <Action label="确认保存" icon="check" primary action={save} />
      </View>
    </If>
    <If when={!saved() && !preview() && !busy()}>
      <If when={entries().length === 0 && !message()}>
        <Text style={subdued()}>{next() || continued() ? "本页暂无可保存审阅稿" : "没有可预览的审阅稿"}</Text>
      </If>
      <Each of={entries()} key={(item) => item.chat}>
        {(item) => <Action label={"预览 · " + (item().prompt.trim() || "研究笔记")}
          icon="file-text" action={() => select(item().chat)} />}
      </Each>
      <View style={row}>
        <If when={continued()}>
          <Action label="回到第一页" icon="rotate-ccw" action={() => perform(load, "未能读取第一页")} />
        </If>
        <If when={!!next()}>
          <Action label="更多审阅稿" icon="layers" action={more} />
        </If>
      </View>
    </If>
  </View>;
}
