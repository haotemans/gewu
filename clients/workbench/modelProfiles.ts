import type { AiConfig, ModelProfile, ModelSelection, Protocol, Provider } from "./sdk";

export const providers: Record<Provider, string> = {
  openai: "OpenAI / 兼容", claude: "Claude", gemini: "Gemini", grok: "Grok",
  deepseek: "DeepSeek", qwen: "通义千问", kimi: "Kimi", glm: "智谱 GLM",
  sensenova: "商汤日日新", images: "OpenAI Images",
};
export const protocols: Record<Protocol, string> = {
  chat: "Chat Completions", responses: "Responses", anthropic: "Anthropic Messages",
  gemini: "Gemini 原生", images: "OpenAI Images · 生图",
};

export type ChatOption = ModelSelection & { active: boolean };

// Keep the last choice from each provider on top, even with a very large gateway.
// Model IDs are unique within a provider only. Match the provider as well as the ID.
export function chatOptions(status: AiConfig): ChatOption[] {
  const profiles = (status.profiles ?? []).filter((v) => v.provider !== "images" && v.protocol !== "images")
    .sort((a, b) => Number(b.provider === status.provider) - Number(a.provider === status.provider));
  const result: ChatOption[] = [];
  function add({ provider, protocol, base_url }: ModelProfile, model: string) {
    if (model) result.push({ provider, protocol, base_url, model,
      active: provider === status.provider && model === status.model });
  }
  for (const profile of profiles) add(profile, profile.model);
  for (const profile of profiles) {
    for (const model of profile.catalog?.models ?? []) {
      if (model !== profile.model) add(profile, model);
    }
  }
  return result;
}
