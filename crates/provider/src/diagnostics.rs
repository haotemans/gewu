//! Explicit, bounded checks against a pinned model service. No caller-supplied prompt.
use super::{
    Chat, ChatClient, ChatError, ChatEvent, CheckedRequest, Message, Protocol, Role, Vendor, native,
};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashSet;

const MAX_PAGES: usize = 16;
const MAX_MODELS: usize = 4096;

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct ModelCatalog {
    pub models: Vec<String>,
    pub truncated: bool,
}

// Derive from the *normalized inference endpoint*. Never follow a next URL supplied by
// an upstream, strip an arbitrary path component, or fall back to a different gateway.
fn catalog_url(endpoint: &str, protocol: Protocol) -> Result<String, ChatError> {
    let base = match protocol {
        Protocol::Chat => endpoint.strip_suffix("/chat/completions"),
        Protocol::Responses => endpoint.strip_suffix("/responses"),
        Protocol::Anthropic => endpoint.strip_suffix("/messages"),
        Protocol::Gemini => endpoint.rsplit_once("/models/").map(|(base, _)| base),
        Protocol::Images => endpoint.strip_suffix("/images/generations"),
    }
    .ok_or(ChatError::InvalidChat)?;
    Ok(format!("{base}/models"))
}

fn next_page(page: &Value, protocol: Protocol) -> Option<(&'static str, String)> {
    if let Some(token) = page["nextPageToken"].as_str().filter(|s| !s.is_empty()) {
        return Some(("pageToken", token.to_owned()));
    }
    if page["has_more"] == true {
        let param = if protocol == Protocol::Anthropic {
            "after_id"
        } else {
            "after"
        };
        return Some((
            param,
            page["last_id"].as_str().unwrap_or_default().to_owned(),
        ));
    }
    None
}

fn model_id<'a>(item: &'a Value, protocol: Protocol, key: &str) -> Option<&'a str> {
    let id = item["id"]
        .as_str()
        .or_else(|| item["name"].as_str())
        .or_else(|| item.as_str())?
        .trim();
    let id = if protocol == Protocol::Gemini {
        if item["supportedGenerationMethods"]
            .as_array()
            .is_some_and(|methods| !methods.iter().any(|method| method == "generateContent"))
        {
            return None;
        }
        super::profiles::gemini_id(id)?
    } else {
        id
    };
    // A broken proxy can echo its request headers in an otherwise valid 200 body.
    if id.is_empty()
        || id.len() > 256
        || id.chars().any(char::is_control)
        || id == key
        || (key != "local" && id.contains(key))
    {
        return None;
    }
    Some(id)
}

impl ChatClient {
    pub async fn list_models(&self, vendor: Vendor) -> Result<ModelCatalog, ChatError> {
        let provider = self
            .providers
            .get(&vendor)
            .ok_or(ChatError::NotConfigured)?;
        let protocol = Protocol::for_endpoint(&provider.url);
        let url = catalog_url(&provider.url, protocol)?;
        let key = self.resolve_key(vendor, provider).await?;
        let mut catalog = ModelCatalog {
            models: Vec::new(),
            truncated: false,
        };
        let mut ids = HashSet::new();
        let mut cursors = HashSet::new();
        let mut request = self.http.get(&url);
        for _ in 0..MAX_PAGES {
            let response = native::send_authenticated(request, protocol, &key).await?;
            let page = native::read_json(response, 4 * 1024 * 1024).await?;
            let items = page["data"]
                .as_array()
                .or_else(|| page["models"].as_array())
                .or_else(|| page.as_array())
                .ok_or(ChatError::Upstream)?;
            for item in items {
                if let Some(id) = model_id(item, protocol, &key)
                    && ids.insert(id.to_owned())
                {
                    if catalog.models.len() == MAX_MODELS {
                        catalog.truncated = true;
                        return Ok(catalog);
                    }
                    catalog.models.push(id.to_owned());
                }
            }
            let Some((param, token)) = next_page(&page, protocol) else {
                return Ok(catalog);
            };
            if token.is_empty()
                || token.len() > 2048
                || (key != "local" && token.contains(&key))
                || !cursors.insert(token.clone())
            {
                break;
            }
            request = self.http.get(&url).query(&[(param, token)]);
        }
        catalog.truncated = true;
        Ok(catalog)
    }

    /// Exercise the same wire format and completion parser that a real question uses.
    /// Discard all generated content, including reasoning and any refusal.
    pub async fn test_chat(&self, vendor: Vendor, model: &str) -> Result<(), ChatError> {
        if model.trim().is_empty() || model.len() > 256 || model.chars().any(char::is_control) {
            return Err(ChatError::InvalidChat);
        }
        let provider = self
            .providers
            .get(&vendor)
            .ok_or(ChatError::NotConfigured)?;
        let protocol = Protocol::for_endpoint(&provider.url);
        let chat = Chat {
            provider: vendor,
            model: model.into(),
            messages: vec![Message {
                role: Role::User,
                content: "Reply only with OK.".into(),
            }],
            response_format: None,
        };
        let mut body = if protocol == Protocol::Chat {
            chat.body()
        } else {
            chat.native_body(protocol)?
        };
        // Leave room for reasoning without allowing an unbounded completion.
        match protocol {
            Protocol::Chat if vendor == Vendor::Openai && provider.url == vendor.endpoint() => {
                body["max_completion_tokens"] = json!(512);
            }
            Protocol::Chat | Protocol::Anthropic => body["max_tokens"] = json!(512),
            Protocol::Responses => body["max_output_tokens"] = json!(512),
            Protocol::Gemini => body["generationConfig"] = json!({"maxOutputTokens":512}),
            Protocol::Images => return Err(ChatError::InvalidChat),
        }
        let stream = self
            .chat_stream(vendor, protocol, CheckedRequest::json(&body)?)
            .await?;
        futures_util::pin_mut!(stream);
        let mut visible = false;
        loop {
            match stream.next().await {
                Some(ChatEvent::Delta(s)) => visible |= !s.trim().is_empty(),
                Some(ChatEvent::Done(reason)) if visible && reason == "stop" => return Ok(()),
                _ => return Err(ChatError::Upstream),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::endpoint_for;

    #[test]
    fn derives_catalogs_from_all_official_routes_and_nested_gateways() {
        for (vendor, protocol, expected) in [
            (
                Vendor::Openai,
                Protocol::Chat,
                "https://api.openai.com/v1/models",
            ),
            (
                Vendor::Openai,
                Protocol::Responses,
                "https://api.openai.com/v1/models",
            ),
            (
                Vendor::Images,
                Protocol::Images,
                "https://api.openai.com/v1/models",
            ),
            (
                Vendor::Deepseek,
                Protocol::Chat,
                "https://api.deepseek.com/models",
            ),
            (
                Vendor::Qwen,
                Protocol::Chat,
                "https://dashscope.aliyuncs.com/compatible-mode/v1/models",
            ),
            (
                Vendor::Kimi,
                Protocol::Chat,
                "https://api.moonshot.cn/v1/models",
            ),
            (
                Vendor::Glm,
                Protocol::Chat,
                "https://open.bigmodel.cn/api/paas/v4/models",
            ),
            (
                Vendor::Claude,
                Protocol::Anthropic,
                "https://api.anthropic.com/v1/models",
            ),
            (Vendor::Grok, Protocol::Chat, "https://api.x.ai/v1/models"),
            (
                Vendor::Gemini,
                Protocol::Chat,
                "https://generativelanguage.googleapis.com/v1beta/openai/models",
            ),
            (
                Vendor::Gemini,
                Protocol::Gemini,
                "https://generativelanguage.googleapis.com/v1beta/models",
            ),
        ] {
            let endpoint = endpoint_for(vendor, protocol, None, "fixture").unwrap();
            assert_eq!(catalog_url(&endpoint, protocol).unwrap(), expected);
        }
        let nested = "https://example.org/models/team/v2/models/fixture:generateContent";
        assert_eq!(
            catalog_url(nested, Protocol::Gemini).unwrap(),
            "https://example.org/models/team/v2/models"
        );
    }
}
