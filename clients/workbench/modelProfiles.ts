import type { ModelChoices, ModelSelection, Protocol, Provider } from "./sdk";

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

// Only explicit choices belong here. Older profiles held an entire unfiltered
// catalog, and an active model may have been manually entered for testing.
export function chatOptions(status: ModelChoices): ChatOption[] {
  const result: ChatOption[] = [];
  for (const { provider, protocol, base_url, checked_models } of status.profiles ?? []) {
    if (provider === "images" || protocol === "images") continue;
    for (const model of checked_models ?? []) {
      const active = provider === status.provider && model === status.model;
      const option = { provider, protocol, base_url, model, active };
      if (active) result.unshift(option);
      else result.push(option);
    }
  }
  return result;
}
