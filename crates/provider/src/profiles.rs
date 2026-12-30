//! Provider identity selects a credential. The protocol selects the wire format.
//! Old Gemini configurations used its Chat Completions compatibility endpoint.
use crate::{ChatError, is_loopback_http};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Ord, PartialOrd, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Vendor {
    Openai,
    Deepseek,
    Gemini,
    Sensenova,
    Claude,
    Grok,
    Qwen,
    Kimi,
    Glm,
    /// An independent configuration and credential. Never accepted as a chat provider.
    Images,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Protocol {
    Chat,
    Responses,
    Anthropic,
    Gemini,
    Images,
}

impl Vendor {
    pub const ALL: [Self; 10] = [
        Self::Openai,
        Self::Deepseek,
        Self::Gemini,
        Self::Sensenova,
        Self::Claude,
        Self::Grok,
        Self::Qwen,
        Self::Kimi,
        Self::Glm,
        Self::Images,
    ];

    pub fn key_env(self) -> &'static str {
        match self {
            Self::Openai => "OPENAI_API_KEY",
            Self::Deepseek => "DEEPSEEK_API_KEY",
            Self::Gemini => "GEMINI_API_KEY",
            Self::Sensenova => "SENSENOVA_API_KEY",
            Self::Claude => "ANTHROPIC_API_KEY",
            Self::Grok => "XAI_API_KEY",
            Self::Qwen => "DASHSCOPE_API_KEY",
            Self::Kimi => "MOONSHOT_API_KEY",
            Self::Glm => "ZHIPUAI_API_KEY",
            Self::Images => "OPENAI_IMAGE_API_KEY",
        }
    }

    pub fn endpoint(self) -> &'static str {
        match self {
            Self::Openai => "https://api.openai.com/v1/chat/completions",
            Self::Deepseek => "https://api.deepseek.com/chat/completions",
            Self::Sensenova => "https://token.sensenova.cn/v1/chat/completions",
            Self::Gemini => {
                "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions"
            }
            Self::Claude => "https://api.anthropic.com/v1/messages",
            Self::Grok => "https://api.x.ai/v1/chat/completions",
            Self::Qwen => "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions",
            Self::Kimi => "https://api.moonshot.cn/v1/chat/completions",
            Self::Glm => "https://open.bigmodel.cn/api/paas/v4/chat/completions",
            Self::Images => "https://api.openai.com/v1/images/generations",
        }
    }

    pub fn default_protocol(self) -> Protocol {
        Protocol::for_endpoint(self.endpoint())
    }
}

const GEMINI_BASE: &str = "https://generativelanguage.googleapis.com/v1beta";

impl Protocol {
    pub fn for_endpoint(endpoint: &str) -> Self {
        let endpoint = endpoint.trim_end_matches('/');
        if endpoint.ends_with("/responses") {
            Self::Responses
        } else if endpoint.ends_with("/messages") {
            Self::Anthropic
        } else if endpoint.ends_with(":generateContent") {
            Self::Gemini
        } else if endpoint.ends_with("/images/generations") {
            Self::Images
        } else {
            Self::Chat
        }
    }

    fn suffix(self, model: &str) -> Result<String, ChatError> {
        Ok(match self {
            Self::Chat => "/chat/completions".into(),
            Self::Responses => "/responses".into(),
            Self::Anthropic => "/messages".into(),
            Self::Images => "/images/generations".into(),
            Self::Gemini => {
                let id = model.strip_prefix("models/").unwrap_or(model);
                if id.is_empty()
                    || id.len() > 180
                    || matches!(id, "." | "..")
                    || !id
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || b"-._".contains(&c))
                {
                    return Err(ChatError::InvalidChat);
                }
                format!("/models/{id}:generateContent")
            }
        })
    }
}

/// Construct the same destination for settings, approval and the transport.
/// A custom gateway uses the compatible profile, never another provider's key.
pub fn endpoint_for(
    vendor: Vendor,
    protocol: Protocol,
    base_url: Option<&str>,
    model: &str,
) -> Result<String, ChatError> {
    let base = base_url.map(str::trim).filter(|s| !s.is_empty());
    let suffix = protocol.suffix(model)?;
    let official = match (vendor, protocol) {
        (Vendor::Openai, Protocol::Responses) => "https://api.openai.com/v1/responses".to_owned(),
        (Vendor::Gemini, Protocol::Gemini) => format!("{GEMINI_BASE}{suffix}"),
        (Vendor::Openai, Protocol::Anthropic | Protocol::Gemini) if base.is_some() => String::new(),
        _ if protocol == vendor.default_protocol() => vendor.endpoint().to_owned(),
        _ => return Err(ChatError::InvalidChat),
    };
    let Some(raw) = base else {
        return Ok(official);
    };
    let mut url = reqwest::Url::parse(raw).map_err(|_| ChatError::InvalidChat)?;
    if !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || url.host_str().is_none()
        || (url.scheme() != "https" && !is_loopback_http(raw))
    {
        return Err(ChatError::InvalidChat);
    }
    let path = url.path().trim_end_matches('/');
    let path = if path.ends_with(&suffix) {
        path.to_owned()
    } else {
        if path.ends_with("/chat/completions") || Protocol::for_endpoint(path) != Protocol::Chat {
            return Err(ChatError::InvalidChat);
        }
        format!("{path}{suffix}")
    };
    url.set_path(&path);
    if !matches!(vendor, Vendor::Openai | Vendor::Deepseek | Vendor::Images)
        && url.as_str() != official
    {
        return Err(ChatError::InvalidChat);
    }
    Ok(url.to_string())
}

pub fn normalize_endpoint(vendor: Vendor, base_url: Option<&str>) -> Result<String, ChatError> {
    let Some(raw) = base_url.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(vendor.endpoint().to_owned());
    };
    let raw = raw.trim_end_matches('/');
    let protocol = Protocol::for_endpoint(raw);
    let model = raw
        .strip_suffix(":generateContent")
        .and_then(|p| p.rsplit_once("/models/"))
        .map(|(_, id)| id)
        .unwrap_or("");
    let protocol = if protocol == Protocol::Chat && !raw.ends_with("/chat/completions") {
        vendor.default_protocol()
    } else {
        protocol
    };
    endpoint_for(vendor, protocol, Some(raw), model)
}
