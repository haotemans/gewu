//! In-process cloud chat client. The optional server adapter owns authentication and SSE.
mod budget;
mod diagnostics;
pub use diagnostics::ModelCatalog;
mod native;
pub use native::image_request;
mod profiles;
pub use budget::{CheckedRequest, MAX_REQUEST_BYTES};
pub use profiles::{Protocol, Vendor, endpoint_for, normalize_endpoint};
#[cfg(any(windows, test))]
mod credentials;
#[cfg(any(windows, test))]
pub use credentials::DesktopKeys;
use std::{collections::HashMap, env, time::Duration};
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
    providers: HashMap<Vendor, Provider>,
    #[cfg(any(windows, test))]
    desktop_keys: Option<DesktopKeys>,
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
        Self::new(|vendor| {
            env::var(vendor.key_env())
                .ok()
                .filter(|v| !v.trim().is_empty())
        })
    }

    /// Desktop requests consult only the selected Windows credential on each call.
    #[cfg(any(windows, test))]
    pub fn from_desktop_keys(keys: DesktopKeys) -> Result<Self, reqwest::Error> {
        let mut client = Self::new(|_| None)?;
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
        Ok(Self {
            #[cfg(any(windows, test))]
            desktop_keys: None,
            http,
            providers: HashMap::from([(vendor, Provider::new(&normalized, effective_key))]),
        })
    }

    fn new(key: impl Fn(Vendor) -> Option<String>) -> Result<Self, reqwest::Error> {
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
            providers: Vendor::ALL
                .into_iter()
                .filter(|v| *v != Vendor::Images)
                .map(|v| (v, Provider::new(v.endpoint(), key(v))))
                .collect(),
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
        let provider = self
            .providers
            .get(&input.provider)
            .ok_or(ChatError::NotConfigured)?;
        let request = input.checked_request_for(&provider.url)?;
        self.chat_stream(
            input.provider,
            Protocol::for_endpoint(&provider.url),
            request,
        )
        .await
    }

    async fn chat_stream(
        &self,
        vendor: Vendor,
        protocol: Protocol,
        request: CheckedRequest,
    ) -> Result<impl Stream<Item = ChatEvent> + use<>, ChatError> {
        let response = self.send(vendor, request).await?;
        let native = protocol != Protocol::Chat;
        // Pull upstream only while the downstream client is consuming its response.
        Ok(async_stream::stream! {
            if native {
                match native::read_json(response, 8 * 1024 * 1024).await
                    .and_then(|value| native::visible_text(protocol, &value))
                {
                    Ok(text) => {
                        yield ChatEvent::Delta(text);
                        yield ChatEvent::Done("stop".into());
                    }
                    Err(_) => yield ChatEvent::Incomplete,
                }
                return;
            }
            let mut upstream = response.bytes_stream().eventsource();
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
