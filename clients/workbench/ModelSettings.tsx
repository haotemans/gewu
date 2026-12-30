import { batch, cleanup, signal, Text, View } from "nsh";
import { Input, Toggle, ToggleGroup } from "nsh/base";
import { Icon } from "./Art";
import { Modes, rail, Tool, toolFocus } from "./ReaderControls";
import { api, type AiConfig, type ModelProfile, type Protocol, type Provider } from "./sdk";
import { tokens as t, ui } from "./theme";

const providers: Record<Provider, string> = {
  openai: "OpenAI / 兼容", claude: "Claude", gemini: "Gemini", grok: "Grok",
  deepseek: "DeepSeek", qwen: "通义千问", kimi: "Kimi", glm: "智谱 GLM",
  sensenova: "商汤日日新", images: "OpenAI Images",
};
const domestic: Provider[] = ["deepseek", "qwen", "kimi", "glm"];
const global: Provider[] = ["openai", "claude", "gemini", "grok"];
// Suggestions are local to the form. Opening settings must not enable a model.
const defaults: Record<Exclude<Provider, "sensenova">, string> = {
  deepseek: "deepseek-flash", qwen: "qwen-plus", kimi: "kimi-k3.2-flash", glm: "glm-4.7-flash",
  openai: "gpt-5.4-mini", claude: "claude-haiku-5-5", gemini: "gemini-helium", grok: "grok-4.7",
  images: "gpt-image-2.6-flare",
};

function defaultModel(id: Provider, protocol: Protocol) {
  if (id === "sensenova") return "";
  if (id === "openai" && protocol === "anthropic") return defaults.claude;
  if (id === "openai" && protocol === "gemini") return defaults.gemini;
  return defaults[id];
}

const protocols: Record<Protocol, string> = {
  chat: "Chat Completions", responses: "Responses", anthropic: "Anthropic Messages",
  gemini: "Gemini 原生", images: "OpenAI Images · 生图",
};
const bases: Record<Provider, string> = {
  openai: "https://api.openai.com/v1", images: "https://api.openai.com/v1",
  claude: "https://api.anthropic.com/v1", gemini: "https://generativelanguage.googleapis.com/v1beta",
  grok: "https://api.x.ai/v1", deepseek: "https://api.deepseek.com",
  qwen: "https://dashscope.aliyuncs.com/compatible-mode/v1", kimi: "https://api.moonshot.cn/v1",
  glm: "https://open.bigmodel.cn/api/paas/v4", sensenova: "https://token.sensenova.cn/v1",
};

function initial(id: Provider, saved?: ModelProfile): Protocol {
  if (saved?.protocol) return saved.protocol;
  if (id === "images") return "images";
  if (id === "claude") return "anthropic";
  if (id === "gemini" && !saved) return "gemini";
  return "chat";
}

export function destination(id: Provider, protocol: Protocol, model: string, custom: string) {
  const suffix = protocol === "responses" ? "/responses" : protocol === "images" ? "/images/generations"
    : protocol === "anthropic" ? "/messages" : protocol === "gemini"
      ? "/models/" + (model.trim().replace(/^models\//, "") || "{模型 ID}") + ":generateContent" : "/chat/completions";
  if (id === "openai" && (protocol === "anthropic" || protocol === "gemini") && !custom.trim()) return "";
  const base = custom.trim().replace(/\/+$/, "") || bases[id] + (id === "gemini" && protocol === "chat" ? "/openai" : "");
  return base.endsWith(suffix) ? base : base + suffix;
}

const field = () => ({
  height: 38, fontSize: 13.5, color: t.ink, backgroundColor: t.paper, borderWidth: 1,
  borderColor: t.hairline, borderRadius: 9, paddingHorizontal: 11,
});
const caption = () => ({ ...ui.caption, fontWeight: 600 } as const);

function Options(p: {
  label: string; values: string[]; active: string; disabled: boolean; choose: (name: string) => void;
}) {
  return (
    <ToggleGroup accessibilityLabel={p.label} disabled={p.disabled} style={{ ...rail, gap: 5, flexWrap: "wrap" }}>
      <Each of={p.values} key={(v) => v}>
        {(v) => (
          <Toggle pressed={v() === p.active} accessibilityLabel={v()} onChange={() => p.choose(v())}
            style={{ flexGrow: 1, minHeight: 34, paddingHorizontal: 9, justifyContent: "center", alignItems: "center",
              borderWidth: 1, borderColor: t.hairline, borderRadius: 9, backgroundColor: t.paper }}
            pressedStyle={{ backgroundColor: t.mistBlueSoft, borderColor: t.mistBlueBorder }}
            hoverStyle={{ backgroundColor: t.hover }} activeStyle={{ opacity: 0.75 }}
            focusVisibleStyle={toolFocus()} disabledStyle={{ opacity: 0.5 }}>
            <Text style={{ fontSize: 12.5, fontWeight: 600, color: v() === p.active ? t.mistBlueText : t.secondary }}>{v()}</Text>
          </Toggle>
        )}
      </Each>
    </ToggleGroup>
  );
}

export function ModelSettings(p: {
  imageOnly?: boolean; onSave: (status: AiConfig) => void; onBusy: (busy: boolean) => void;
}) {
  const provider = signal<Provider>(p.imageOnly ? "images" : "openai"), protocol = signal<Protocol>("chat");
  const model = signal(""), base = signal(""), secret = signal(""), notice = signal(""), error = signal("");
  const active = signal<AiConfig | undefined>(undefined), saving = signal(false), loading = signal(true);
  const image = () => provider() === "images";
  const disabled = () => saving() || loading();
  const suggested = () => defaultModel(provider(), protocol());
  const current = () => active()?.provider === provider() ? active() : undefined;
  const endpoint = () => destination(provider(), protocol(), model(), base());
  const unchanged = () => !!current()?.endpoint && current()?.endpoint === endpoint();
  const custom = () => ["deepseek", "openai", "images"].includes(provider());
  const choices = (): Protocol[] => provider() === "openai" ? ["chat", "responses", "anthropic", "gemini"]
    : provider() === "gemini" ? ["gemini", "chat"] : [protocol()];
  let disposed = false;
  cleanup(() => { disposed = true; secret.set(""); });
  function select(id: Provider, saved?: ModelProfile) {
    const mode = initial(id, saved);
    batch(() => {
      secret.set(""); notice.set(""); error.set("");
      provider.set(id);
      protocol.set(mode);
      base.set(saved?.base_url || "");
      model.set(saved?.model?.trim() || defaultModel(id, mode));
    });
  }
  function choose(name: string) {
    const id = (Object.keys(providers) as Provider[]).find((v) => providers[v] === name);
    if (!id || id === provider() || disabled()) return;
    select(id, id === active()?.provider ? active() : active()?.profiles?.find((v) => v.provider === id));
  }
  function chooseProtocol(name: string) {
    const next = choices().find((v) => protocols[v] === name);
    if (disabled() || !next || next === protocol()) return;
    batch(() => {
      if (!model().trim() || model().trim() === suggested()) model.set(defaultModel(provider(), next));
      protocol.set(next); notice.set(""); error.set(""); secret.set("");
      if (base().trim()) base.set(base().trim().replace(/\/(chat\/completions|responses|messages|models\/[^/]+:generateContent)\/?$/, ""));
    });
  }
  async function load(images: boolean) {
    loading.set(true);
    secret.set(""); notice.set(""); error.set("");
    try {
      const status = await (images ? api.aiConfig.image() : api.aiConfig.get());
      if (disposed) return;
      active.set(status); select(status.provider, status);
    } catch (e) {
      if (!disposed) error.set(e instanceof Error ? e.message : String(e));
    } finally {
      if (!disposed) loading.set(false);
    }
  }
  void load(!!p.imageOnly);
  async function save(clear = false) {
    if (disabled() || !endpoint()) return;
    saving.set(true); p.onBusy(true); notice.set(""); error.set("");
    try {
      const key = secret().trim();
      const status = await api.aiConfig.save({
        provider: provider(), model: model().trim(), base_url: base().trim(),
        ...(protocol() !== "chat" ? { protocol: protocol() } : {}),
        ...(key && !clear ? { api_key: key } : {}), clear_key: clear,
      });
      if (disposed) return;
      active.set(status); secret.set("");
      notice.set(clear ? "已清除保存的密钥" : image() ? "讲解图配置已保存" : "模型配置已保存，立即生效");
      p.onSave(status);
    } catch (e) {
      if (!disposed) error.set(e instanceof Error ? e.message : String(e));
    } finally {
      if (!disposed) saving.set(false);
      p.onBusy(false);
    }
  }
  function badge() {
    const s = current();
    if (loading()) return "读取中…";
    if (!s) return "保存后检查";
    if (s.key_source === "credential") return "已配置 · 凭据管理器";
    if (s.key_source === "env") return "已配置 · 环境变量";
    return s.has_key ? "本地回环 · 无需密钥" : "未配置";
  }
  return (
    <View style={{ gap: 12, padding: 15, borderRadius: 16, backgroundColor: t.paperSubtle, borderWidth: 1, borderColor: t.hairline }}>
      <View style={{ ...rail, gap: 8, justifyContent: "space-between", flexWrap: "wrap" }}>
        <View style={{ ...rail, gap: 7 }}>
          <Icon name={p.imageOnly ? "image" : "sparkles"} size={16} color={t.lavender} />
          <Text style={{ ...ui.section, fontSize: 15 }}>{p.imageOnly ? "配置讲解图模型" : "模型与 API 配置"}</Text>
        </View>
        <View style={{ borderRadius: 12, paddingHorizontal: 8, paddingVertical: 2, backgroundColor: current()?.has_key ? t.mistBlueSoft : t.track }}>
          <Text style={{ ...ui.caption, fontSize: 11, color: current()?.has_key ? t.mistBlueText : t.secondary }}>{badge()}</Text>
        </View>
      </View>
      <If when={!p.imageOnly}>
        <View style={rail}>
          <Modes options={["对话模型","讲解图模型"]} active={image() ? "讲解图模型" : "对话模型"} disabled={disabled()}
            onChange={(v) => { if ((v === "讲解图模型") !== image() && !disabled()) void load(v === "讲解图模型"); }} />
        </View>
      </If>
      <If when={!image()} else={
        <Text style={ui.caption}>用一张图解释原理、步骤或对比。图片模型、地址和密钥单独保存，每次生成前均可核对内容。</Text>
      }>
        <View style={{ gap: 6 }}>
          <Text style={caption()}>国内</Text>
          <Options label="国内供应商" values={domestic.map((v) => providers[v])} active={providers[provider()]} disabled={disabled()} choose={choose} />
          <Text style={caption()}>国外</Text>
          <Options label="国外供应商" values={global.map((v) => providers[v])} active={providers[provider()]} disabled={disabled()} choose={choose} />
        </View>
      </If>
      <View style={{ gap: 5 }}>
        <Text style={caption()}>接口类型</Text>
        <If when={choices().length > 1} else={<Text style={ui.text}>{protocols[protocol()]}</Text>}>
          <Options label="接口类型" values={choices().map((v) => protocols[v])} active={protocols[protocol()]} disabled={disabled()} choose={chooseProtocol} />
        </If>
        <If when={provider() === "sensenova"}><Text style={ui.caption}>当前使用商汤日日新</Text></If>
        <If when={provider() === "gemini"}><Text style={ui.caption}>{protocol() === "gemini" ? "Google Gemini · 原生接口" : "Google Gemini · 官方兼容接口"}</Text></If>
      </View>
      <View style={{ gap: 5 }}>
        <View style={{ ...rail, justifyContent: "space-between", minHeight: 32 }}>
          <Text style={caption()}>模型名称</Text>
          <If when={!!suggested() && model() !== suggested()}>
            <Tool label="恢复默认" compact disabled={disabled()} tip={"使用 " + suggested()}
              onPress={() => { model.set(suggested()); notice.set(""); error.set(""); }} />
          </If>
        </View>
        <Input testID="ai-model-input" style={field()} value={model()} readonly={disabled()} focusStyle={toolFocus()}
          onChange={(e) => { model.set(e.value); notice.set(""); }}
          placeholder={image() ? "填写图片模型 ID" : "填写 " + providers[provider()] + " 的模型 ID"} />
      </View>
      <View style={{ gap: 5 }}>
        <If when={custom()}>
          <Text style={caption()}>接口地址 · Base URL</Text>
          <Input testID="ai-baseurl-input" style={field()} value={base()} readonly={disabled()} focusStyle={toolFocus()}
            onChange={(e) => { base.set(e.value); notice.set(""); }}
            placeholder={endpoint() ? "留空使用官方地址，或填写兼容服务地址" : "填写支持该接口的网关地址"} />
        </If>
        <View selectable>
          <Text style={{ ...ui.caption, fontSize: 11.5 }}>
            {unchanged() && current()?.endpoint ? "当前实际请求地址：" + current()?.endpoint :
              endpoint() ? "请求地址：" + endpoint() : "请填写兼容网关地址，或选择对应的官方供应商。"}
          </Text>
        </View>
      </View>
      <View style={{ gap: 5 }}>
        <Text style={caption()}>API Key</Text>
        <Input testID="ai-key-input" masked style={field()} value={secret()} readonly={disabled()} focusStyle={toolFocus()}
          onChange={(e) => { secret.set(e.value); notice.set(""); }}
          placeholder={current()?.key_source === "credential" ? "留空保留已存密钥" : "输入此服务的 API Key"} />
        <Text style={ui.caption}>Windows 使用系统凭据管理器。远程地址须使用 HTTPS，切换地址请重新填写密钥。</Text>
      </View>
      <View style={{ ...rail, flexWrap: "wrap" }}>
        <Tool icon="save" kind="brand" label={saving() ? "保存中…" : image() ? "保存讲解图配置" : "保存模型配置"}
          disabled={disabled() || !endpoint() || ((image() || protocol() === "gemini") && !model().trim())} onPress={() => void save()} />
        <If when={current()?.key_source === "credential"}>
          <Tool icon="x" label="清除已存密钥" disabled={disabled()} onPress={() => void save(true)} />
        </If>
      </View>
      <If when={!!notice() || !!error()}>
        <Text style={{ ...ui.caption, color: error() ? t.dangerText : t.mistBlueText }}>{error() || notice()}</Text>
      </If>
    </View>
  );
}
