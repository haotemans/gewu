//! In-process cloud chat client. The optional server adapter owns authentication and SSE.
mod budget;
pub use budget::{CheckedRequest, MAX_REQUEST_BYTES};
#[cfg(any(windows, test))]
mod credentials;
#[cfg(any(windows, test))]
pub use credentials::DesktopKeys;
use std::{env, time::Duration};
#[cfg(feature = "server")]
pub mod server;
use eventsource_stream::Eventsource;
use futures_util::{Stream, StreamExt};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone)]
struct Provider {
    url: String,
    key: Option<String>,
}

impl Provider {
    fn new(url: &str, key: Option<String>) -> Self {
        Self {
            url: url.into(),
            key,
        }
    }
}

#[derive(Clone)]
pub struct ChatClient {
    http: Client,
    openai: Provider,
    deepseek: Provider,
    gemini: Provider,
    sensenova: Provider,
    #[cfg(any(windows, test))]
    desktop_keys: Option<DesktopKeys>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Vendor {
    Openai,
    Deepseek,
    Gemini,
    Sensenova,
}

impl Vendor {
    /// The public destination used by both the local approval preview and the transport.
    pub fn endpoint(self) -> &'static str {
        match self {
            Self::Openai => "https://api.openai.com/v1/chat/completions",
            Self::Deepseek => "https://api.deepseek.com/chat/completions",
            Self::Sensenova => "https://token.sensenova.cn/v1/chat/completions",
            Self::Gemini => {
                "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions"
            }
        }
    }
}

pub fn is_loopback_http(endpoint: &str) -> bool {
    let Ok(url) = reqwest::Url::parse(endpoint) else {
        return false;
    };
    if url.scheme() != "http" {
        return false;
    }
    matches!(
        url.host_str(),
        Some("127.0.0.1" | "localhost" | "[::1]" | "::1")
    )
}

/// Normalize an optional user-supplied base URL or full chat-completions URL.
/// Remote endpoints must use HTTPS; plain HTTP is allowed only for explicit loopback hosts.
pub fn normalize_endpoint(vendor: Vendor, base_url: Option<&str>) -> Result<String, ChatError> {
    let Some(raw) = base_url.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(vendor.endpoint().to_owned());
    };
    let mut url = reqwest::Url::parse(raw).map_err(|_| ChatError::InvalidChat)?;
    if !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(ChatError::InvalidChat);
    }
    let scheme = url.scheme();
    let allowed = scheme == "https"
        || (scheme == "http"
            && matches!(
                url.host_str(),
                Some("127.0.0.1" | "localhost" | "[::1]" | "::1")
            ));
    if !allowed || url.host_str().is_none() {
        return Err(ChatError::InvalidChat);
    }
    let path = url.path().trim_end_matches('/').to_owned();
    if !path.ends_with("/chat/completions") {
        let next_path = if path.is_empty() {
            "/chat/completions".to_owned()
        } else {
            format!("{path}/chat/completions")
        };
        url.set_path(&next_path);
    } else if url.path().ends_with('/') {
        url.set_path(&path);
    }
    // Dedicated provider profiles pin the endpoint as well as the key.
    // Custom gateways are configured separately under OpenAI-compatible.
    if matches!(vendor, Vendor::Gemini | Vendor::Sensenova) && url.as_str() != vendor.endpoint() {
        return Err(ChatError::InvalidChat);
    }
    Ok(url.to_string())
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    System,
    User,
    Assistant,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Message {
    pub role: Role,
    pub content: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Chat {
    pub provider: Vendor,
    pub model: String,
    pub messages: Vec<Message>,
    // Host-created only. The public chat bridge does not accept caller
    // schemas, arbitrary provider parameters or a second request budget.
    #[serde(skip)]
    pub response_format: Option<ResponseFormat>,
}

#[derive(Serialize)]
pub struct ResponseFormat {
    #[serde(rename = "type")]
    kind: &'static str,
    json_schema: JsonSchema,
}

#[derive(Serialize)]
struct JsonSchema {
    name: &'static str,
    strict: bool,
    schema: Value,
}

impl ResponseFormat {
    pub fn strict(name: &'static str, schema: Value) -> Self {
        Self {
            kind: "json_schema",
            json_schema: JsonSchema {
                name,
                strict: true,
                schema,
            },
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum ChatError {
    InvalidChat,
    InvalidBudget,
    RequestTooLarge,
    InvalidKey,
    CredentialStore,
    NotConfigured,
    Timeout,
    Unreachable,
    Authentication,
    Billing,
    RateLimited,
    Rejected,
    Upstream,
}

#[derive(Debug, PartialEq, Eq)]
pub enum ChatEvent {
    Delta(String),
    Done(String),
    Incomplete,
}

impl ChatClient {
    /// Only provider credentials are read here. No listener or local API token is needed.
    pub fn from_env() -> Result<Self, reqwest::Error> {
        let key = |name: &str| env::var(name).ok().filter(|v| !v.trim().is_empty());
        Self::new(
            key("OPENAI_API_KEY"),
            key("DEEPSEEK_API_KEY"),
            key("GEMINI_API_KEY"),
            key("SENSENOVA_API_KEY"),
        )
    }

    /// Desktop requests consult only the selected Windows credential on each call.
    #[cfg(any(windows, test))]
    pub fn from_desktop_keys(keys: DesktopKeys) -> Result<Self, reqwest::Error> {
        let mut client = Self::new(None, None, None, None)?;
        client.desktop_keys = Some(keys);
        Ok(client)
    }

    /// Build a client pinned to one validated endpoint and key (supports custom OpenAI-compatible URLs).
    pub fn from_endpoint_and_key(
        vendor: Vendor,
        endpoint: String,
        key: Option<String>,
    ) -> Result<Self, ChatError> {
        let normalized = normalize_endpoint(vendor, Some(&endpoint))?;
        let http = Client::builder()
            .https_only(!is_loopback_http(&normalized))
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(10))
            .read_timeout(Duration::from_secs(120))
            .timeout(Duration::from_secs(600))
            .build()
            .map_err(|_| ChatError::Unreachable)?;
        let effective_key = key
            .filter(|v| !v.trim().is_empty())
            .or_else(|| is_loopback_http(&normalized).then(|| "local".to_owned()));
        let mut openai = Provider::new(Vendor::Openai.endpoint(), None);
        let mut deepseek = Provider::new(Vendor::Deepseek.endpoint(), None);
        let mut gemini = Provider::new(Vendor::Gemini.endpoint(), None);
        let mut sensenova = Provider::new(Vendor::Sensenova.endpoint(), None);
        match vendor {
            Vendor::Openai => openai = Provider::new(&normalized, effective_key),
            Vendor::Deepseek => deepseek = Provider::new(&normalized, effective_key),
            Vendor::Gemini => gemini = Provider::new(&normalized, effective_key),
            Vendor::Sensenova => sensenova = Provider::new(&normalized, effective_key),
        }
        Ok(Self {
            #[cfg(any(windows, test))]
            desktop_keys: None,
            http,
            openai,
            deepseek,
            gemini,
            sensenova,
        })
    }

    fn new(
        openai: Option<String>,
        deepseek: Option<String>,
        gemini: Option<String>,
        sensenova: Option<String>,
    ) -> Result<Self, reqwest::Error> {
        Ok(Self {
            #[cfg(any(windows, test))]
            desktop_keys: None,
            http: Client::builder()
                .https_only(true)
                .redirect(reqwest::redirect::Policy::none())
                .connect_timeout(Duration::from_secs(10))
                .read_timeout(Duration::from_secs(120))
                .timeout(Duration::from_secs(600))
                .build()?,
            openai: Provider::new(Vendor::Openai.endpoint(), openai),
            deepseek: Provider::new(Vendor::Deepseek.endpoint(), deepseek),
            gemini: Provider::new(Vendor::Gemini.endpoint(), gemini),
            sensenova: Provider::new(Vendor::Sensenova.endpoint(), sensenova),
        })
    }

    async fn resolve_key(&self, _vendor: Vendor, provider: &Provider) -> Result<String, ChatError> {
        #[cfg(any(windows, test))]
        if let Some(keys) = &self.desktop_keys {
            return keys.read(_vendor).await;
        }
        provider.key.clone().ok_or(ChatError::NotConfigured)
    }

    /// Drop the returned stream to stop forwarding the response.
    pub async fn chat(
        &self,
        input: Chat,
    ) -> Result<impl Stream<Item = ChatEvent> + use<>, ChatError> {
        let request = input.checked_request()?;

        // Never accept a destination URL or credentials from the client.
        let provider = match input.provider {
            Vendor::Openai => &self.openai,
            Vendor::Deepseek => &self.deepseek,
            Vendor::Gemini => &self.gemini,
            Vendor::Sensenova => &self.sensenova,
        };
        let key = self.resolve_key(input.provider, provider).await?;
        let response = self
            .http
            .post(provider.url.as_str())
            .bearer_auth(key)
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .body(request.bytes)
            .send()
            .await
            .map_err(|e| {
                if e.is_timeout() {
                    ChatError::Timeout
                } else {
                    ChatError::Unreachable
                }
            })?;
        let status = response.status();
        if !status.is_success() {
            return Err(match status.as_u16() {
                401 | 403 => ChatError::Authentication,
                402 => ChatError::Billing,
                429 => ChatError::RateLimited,
                400 | 404 | 422 => ChatError::Rejected,
                _ => ChatError::Upstream,
            });
        }

        // Pull upstream only while the downstream client is consuming its response.
        let mut upstream = response.bytes_stream().eventsource();
        Ok(async_stream::stream! {
            let mut finish = None;
            let mut refused = false;
            while let Some(Ok(frame)) = upstream.next().await {
                if frame.data.trim() == "[DONE]" {
                    if let Some(reason) = finish {
                        yield ChatEvent::Done(if refused { "refusal".to_owned() } else { reason });
                        return;
                    }
                    break;
                }
                let Ok(chunk) = serde_json::from_str::<Value>(&frame.data) else { break };
                if chunk.get("error").is_some() { break; }
                // A usage-only frame may follow the final choice. A second choice
                // after the end of the response must not override the finish reason.
                if finish.is_some() && chunk["choices"].as_array().is_some_and(|c|!c.is_empty()){
                    break;
                }
                let choice = &chunk["choices"][0];
                if let Some(reason) = choice["finish_reason"].as_str() {
                    finish = Some(reason.to_owned());
                }
                // Only emit user-visible text. Do not forward provider-specific reasoning fields.
                let delta = &choice["delta"];
                let refusal=delta["refusal"].as_str().filter(|s|!s.is_empty());
                refused |= refusal.is_some();
                if let Some(text) = refusal.or_else(||delta["content"].as_str())
                    .filter(|s| !s.is_empty()) {
                    yield ChatEvent::Delta(text.to_owned());
                }
            }
            yield ChatEvent::Incomplete;
        })
    }
}

pub mod revocable;

#[cfg(test)]
mod tests;
