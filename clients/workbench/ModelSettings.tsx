import { batch, cleanup, signal, Text, View } from "nsh";
import { Checkbox, Input, Toggle, ToggleGroup } from "nsh/base";
import { Icon } from "./Art";
import { ModelPicker } from "./ModelPicker";
import { providers, protocols } from "./modelProfiles";
import { CheckMark, Modes, rail, Tool, toolFocus } from "./ReaderControls";
import { api, type AiConfig, type ModelCatalog, type ModelProfile, type Protocol, type Provider } from "./sdk";
import { tokens as t, ui } from "./theme";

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

type Check = "models" | "test" | "testImage";
function checkError(code: string, listing: boolean) {
  switch (code) {
    case "missing_key": return "请先填写 API Key，直接测试即可，无需保存。";
    case "invalid_key": return "API Key 格式有误，请检查空格和换行。";
    case "invalid_model": return "请填写有效的模型 ID，或从列表中选择。";
    case "invalid_config": return "请核对接口类型、模型 ID 和地址。远程地址须使用 HTTPS。";
    case "gateway_changed": return "接口地址已变更，请重新填写 API Key。";
    case "credential": return "无法读取已存密钥，请重新填写 API Key。";
    case "authentication": return "认证失败，请检查 API Key 和访问权限。";
    case "billing": return "服务商拒绝计费，请检查账户余额和额度。";
    case "rate_limited": return "请求受限，请检查额度或稍后重试。";
    case "timeout": return "请求超时，请检查网络和接口地址后重试。";
    case "unreachable": return "无法连接服务，请检查网络、接口地址和本地服务状态。";
    case "budget": return "请求超过本机设定的大小限制。";
    case "invalid_image": return "未收到有效的 PNG，请核对图片模型和接口格式。";
    case "rejected": return listing ? "服务未提供模型列表，可手动填写模型 ID 后测试。" :
      "请求被拒绝，请检查模型 ID、接口类型和使用权限。";
    default: return listing ? "未收到有效的模型列表，可手动填写模型 ID。" :
      "未收到完整的模型回复，请核对模型和接口类型。";
  }
}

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
  const checking = signal<Check | "">(""), confirmImage = signal(false), passed = signal("");
  const catalog = signal<ModelCatalog | undefined>(undefined), picking = signal(false), listError = signal("");
  const checked = signal<string[]>([]), legacy = signal(false);
  const image = () => provider() === "images";
  const disabled = () => saving() || loading();
  const suggested = () => defaultModel(provider(), protocol());
  const current = () => active()?.provider === provider() ? active() : undefined;
  const endpoint = () => destination(provider(), protocol(), model(), base());
  const unchanged = () => !!current()?.endpoint && current()?.endpoint === endpoint();
  const custom = () => ["deepseek", "openai", "images"].includes(provider());
  const choices = (): Protocol[] => provider() === "openai" ? ["chat", "responses", "anthropic", "gemini"]
    : provider() === "gemini" ? ["gemini", "chat"] : [protocol()];
  let disposed = false, pending: AbortController | undefined;
  cleanup(() => { disposed = true; pending?.abort(); secret.set(""); });
  function resetCheck(dropCatalog = true, keepPicker = false) {
    pending?.abort(); pending = undefined;
    checking.set(""); confirmImage.set(false); passed.set("");
    notice.set(""); error.set(""); listError.set("");
    if (!keepPicker) picking.set(false);
    if (dropCatalog) { catalog.set(undefined); checked.set([]); legacy.set(false); }
  }
  function editModel(value: string, keepPicker = false) {
    batch(() => {
      resetCheck(false, keepPicker);
      if (!catalog() && model().trim() !== value.trim()) checked.set([]);
      if (protocol() === "gemini" && value !== model()) {
        base.set(base().trim().replace(/\/models\/[^/]+:generateContent\/?$/, ""));
      }
      model.set(value);
    });
  }
  function displayCatalog(list?: ModelCatalog) {
    const favored = (id: string) => id === model().trim() ? 2 :
      Number(image() && /image|dall-e|flux|绘图/i.test(id));
    catalog.set(list?.models.length ? { ...list, models: [...list.models].sort((a, b) => favored(b) - favored(a)) } : undefined);
  }
  function restoreChoices(id: Provider) {
    const profile = active()?.profiles?.find((v) => v.provider === id);
    const saved = profile?.checked_models ?? [];
    checked.set(saved);
    // Old versions persisted the entire response, without any user selection.
    legacy.set(!saved.length && !!profile?.catalog);
    displayCatalog(saved.length ? { models: saved, truncated: false } : profile?.catalog);
  }
  function toggle(id: string, on: boolean) {
    if (disabled()) return;
    const next = on ? [...checked(), id] : checked().filter((v) => v !== id);
    batch(() => {
      if (next.length && !next.includes(model().trim())) editModel(next[0], true);
      checked.set(next);
      notice.set(""); error.set("");
    });
  }
  function select(id: Provider, saved?: ModelProfile) {
    const mode = initial(id, saved);
    batch(() => {
      resetCheck(); secret.set("");
      provider.set(id);
      protocol.set(mode);
      base.set(saved?.base_url || "");
      model.set(saved?.model?.trim() || defaultModel(id, mode));
      restoreChoices(id);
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
      protocol.set(next); resetCheck(); secret.set("");
      if (base().trim()) base.set(base().trim().replace(/\/(chat\/completions|responses|messages|models\/[^/]+:generateContent)\/?$/, ""));
    });
  }
  async function load(images: boolean) {
    loading.set(true);
    resetCheck(); secret.set("");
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
  function draft(clear = false) {
    const key = secret().trim();
    return {
      provider: provider(), model: model().trim(), base_url: base().trim(),
      ...(protocol() !== "chat" ? { protocol: protocol() } : {}),
      ...(key && !clear ? { api_key: key } : {}),
    };
  }
  async function check(action: Check) {
    if (disabled() || !endpoint() || checking()) return;
    const listing = action === "models";
    if (!listing && !model().trim()) return;
    if (action === "testImage" && !confirmImage()) return;
    resetCheck(false);
    if (action === "test" && image()) {
      confirmImage.set(true);
      return;
    }
    const request = new AbortController();
    pending = request; checking.set(action);
    const problem = listing ? listError : error;
    try {
      const result = await api.aiConfig[action](draft(), request.signal);
      if (disposed || pending !== request) return;
      if ("error" in result) {
        problem.set(checkError(result.error, listing));
      } else if ("models" in result) {
        if (!result.models.length) {
          listError.set("服务未返回可选模型，可手动填写模型 ID。");
          return;
        }
        const available = new Set(result.models);
        const kept = checked().filter((id) => available.has(id));
        if (kept.length < checked().length) {
          listError.set("部分已选模型已不在服务商列表中，请核对后再保存。");
        }
        checked.set(kept);
        legacy.set(false);
        displayCatalog(result);
        picking.set(true);
      } else if (result.ok) {
        passed.set((image() ? "连接成功，已收到测试图片" : "连接成功，模型已回复") + " · " + result.elapsed_ms + " ms");
      } else {
        problem.set(checkError("upstream", listing));
      }
    } catch (e) {
      if (!disposed && pending === request) problem.set(e instanceof Error ? e.message : "检查失败，请重试。");
    } finally {
      if (!disposed && pending === request) { pending = undefined; checking.set(""); }
    }
  }
  async function save(clear = false) {
    if (disabled() || checking() || !endpoint()) return;
    saving.set(true); p.onBusy(true); resetCheck(false);
    try {
      const status = await api.aiConfig.save({ ...draft(clear), clear_key: clear,
        ...(!clear && (catalog() || checked().length) ? { checked_models: checked() } : {}),
        catalog_id: clear ? undefined : catalog()?.catalog_id });
      if (disposed) return;
      active.set(status); secret.set("");
      restoreChoices(status.provider);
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
    if (passed()) return "测试通过";
    if (secret().trim()) return "密钥待保存";
    if (!s || base().trim() !== s.base_url) return "尚未测试";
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
        <View style={{ ...rail, flexWrap: "wrap", minHeight: 32 }}>
          <Text style={{ ...caption(), flex: 1, minWidth: 55 }}>模型名称</Text>
          <If when={!!suggested() && model() !== suggested()}>
            <Tool label="恢复默认" compact disabled={disabled()} tip={"使用 " + suggested()}
              onPress={() => editModel(suggested())} />
          </If>
          <If when={!!catalog() && !picking()}>
            <Tool name="展开模型列表" label={legacy() && !checked().length ? "选择常用模型" :
              (catalog()?.catalog_id || legacy() || checked().length !== catalog()?.models.length ? "已选 " : "已保存 ") + checked().length + " 个"} icon="chevron-down"
              compact disabled={disabled() || !!checking()} onPress={() => picking.set(true)} />
          </If>
          <Tool icon={checking() === "models" ? "x" : "list"} kind="subtle" compact
            label={checking() === "models" ? "取消获取" : "获取模型"}
            disabled={disabled() || !endpoint() || (!!checking() && checking() !== "models")}
            tip="使用当前密钥获取服务商的模型列表，无需先保存"
            onPress={() => checking() === "models" ? resetCheck(false) : void check("models")} />
        </View>
        <Input testID="ai-model-input" style={field()} value={model()} readonly={disabled()} focusStyle={toolFocus()}
          onChange={(e) => editModel(e.value)}
          placeholder={image() ? "填写图片模型 ID" : "填写 " + providers[provider()] + " 的模型 ID"} />
        <If when={picking() && !!catalog()}>
          <ModelPicker catalog={catalog()!} current={model().trim()} checked={checked()} image={image()} legacy={legacy()}
            toggle={toggle} use={(id) => editModel(id, true)} close={() => picking.set(false)} />
        </If>
        <If when={!image() && !catalog() && !!model().trim()}>
          <Checkbox checked={checked().includes(model().trim())} disabled={disabled()} accessibilityLabel="添加到对话模型菜单"
            style={{ ...rail, alignSelf: "flex-start", gap: 7, height: 28, borderRadius: 6, paddingHorizontal: 3 }}
            focusVisibleStyle={toolFocus()} onChange={(e) => toggle(model().trim(), e.checked)}>
            <CheckMark on={checked().includes(model().trim())} />
            <Text style={ui.caption}>添加到对话模型菜单</Text>
          </Checkbox>
        </If>
        <If when={!!listError()}>
          <Text style={{ ...ui.caption, color: t.dangerText }}>{listError()}</Text>
        </If>
      </View>
      <View style={{ gap: 5 }}>
        <If when={custom()}>
          <Text style={caption()}>接口地址 · Base URL</Text>
          <Input testID="ai-baseurl-input" style={field()} value={base()} readonly={disabled()} focusStyle={toolFocus()}
            onChange={(e) => {
              if (e.value === base()) return;
              resetCheck(); base.set(e.value);
              if (secret()) { secret.set(""); notice.set("地址已修改，请重新填写 API Key。"); }
            }}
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
          onChange={(e) => { resetCheck(); secret.set(e.value); }}
          placeholder={current()?.key_source === "credential" && current()?.base_url === base().trim() ?
            "留空使用已存密钥" : "输入此服务的 API Key"} />
        <Text style={ui.caption}>Windows 使用系统凭据管理器。切换地址请重新填写密钥。</Text>
        <Text style={ui.caption}>{image() ? "测试生图前会再次确认，服务商可能收费。" :
          "测试仅发送「Reply only with OK.」，可能消耗少量额度。无需先保存。"}</Text>
      </View>
      <If when={confirmImage()}>
        <View style={{ gap: 6, padding: 12, backgroundColor: t.creamSoft, borderRadius: 10 }}>
          <Text style={{ ...ui.section, color: t.creamText }}>确认测试生图</Text>
          <Text style={ui.text}>{"将使用 " + model().trim() + " 生成 1 张 1024 × 1024 测试图，可能收费。图片仅用于验证，不会保存。"}</Text>
          <Text style={ui.text}>测试提示词为「白底蓝色圆形，无文字。」</Text>
          <Text style={ui.caption}>{endpoint()}</Text>
          <View style={{ ...rail, flexWrap: "wrap" }}>
            <Tool label="确认生成测试图" kind="brand" icon="image" onPress={() => void check("testImage")} />
            <Tool label="取消测试" onPress={() => confirmImage.set(false)} />
          </View>
        </View>
      </If>
      <If when={!!passed()}>
        <View style={{ ...rail, gap: 6 }}>
          <Icon name="circle-check" size={16} color={t.emeraldText} />
          <Text style={{ ...ui.caption, flex: 1, color: t.emeraldText, fontWeight: 600 }}>{passed()}</Text>
        </View>
      </If>
      <View style={{ ...rail, flexWrap: "wrap", gap: 7 }}>
        <Tool icon="save" kind="brand" label={saving() ? "保存中…" : image() ? "保存讲解图配置" : "保存模型配置"}
          disabled={disabled() || !!checking() || !endpoint() || ((image() || protocol() === "gemini") && !model().trim())}
          onPress={() => void save()} />
        <If when={checking() === "test" || checking() === "testImage"} else={
          <Tool icon="cloud-check" label="测试连接" kind="subtle"
            disabled={disabled() || !!checking() || confirmImage() || !endpoint() || !model().trim()}
            onPress={() => void check("test")} />
        }>
          <Text style={ui.caption}>{image() ? "正在测试生图…" : "正在测试连接…"}</Text>
          <Tool icon="x" label="取消测试" onPress={() => resetCheck(false)} />
        </If>
        <If when={current()?.key_source === "credential"}>
          <Tool icon="x" label="清除已存密钥" disabled={disabled() || !!checking()} onPress={() => void save(true)} />
        </If>
      </View>
      <If when={!!notice() || !!error()}>
        <Text style={{ ...ui.caption, color: error() ? t.dangerText : t.mistBlueText }}>{error() || notice()}</Text>
      </If>
    </View>
  );
}
