//! In-process cloud chat client. The optional server adapter owns authentication and SSE.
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
use serde_json::{Value, json};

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
    #[cfg(any(windows, test))]
    desktop_keys: Option<DesktopKeys>,
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Vendor {
    Openai,
    Deepseek,
}

impl Vendor {
    /// The public destination used by both the local approval preview and the transport.
    pub fn endpoint(self) -> &'static str {
        match self {
            Self::Openai => "https://api.openai.com/v1/chat/completions",
            Self::Deepseek => "https://api.deepseek.com/chat/completions",
        }
    }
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
}

#[derive(Debug, PartialEq, Eq)]
pub enum ChatError {
    InvalidChat,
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

impl Chat {
    /// The exact JSON body, without authentication headers.
    pub fn body(&self) -> Value {
        json!({"model":self.model,"messages":self.messages,"stream":true})
    }
}

impl ChatClient {
    /// Only provider credentials are read here. No listener or local API token is needed.
    pub fn from_env() -> Result<Self, reqwest::Error> {
        let key = |name: &str| env::var(name).ok().filter(|v| !v.trim().is_empty());
        Self::new(key("OPENAI_API_KEY"), key("DEEPSEEK_API_KEY"))
    }

    /// Desktop requests consult only the selected Windows credential on each call.
    #[cfg(any(windows, test))]
    pub fn from_desktop_keys(keys: DesktopKeys) -> Result<Self, reqwest::Error> {
        let mut client = Self::new(None, None)?;
        client.desktop_keys = Some(keys);
        Ok(client)
    }

    fn new(openai: Option<String>, deepseek: Option<String>) -> Result<Self, reqwest::Error> {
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
        if input.model.trim().is_empty()
            || input.messages.is_empty()
            || input.messages.iter().any(|m| m.content.trim().is_empty())
        {
            return Err(ChatError::InvalidChat);
        }

        // Never accept a destination URL or credentials from the client.
        let provider = match input.provider {
            Vendor::Openai => &self.openai,
            Vendor::Deepseek => &self.deepseek,
        };
        let key = self.resolve_key(input.provider, provider).await?;
        let response = self
            .http
            .post(provider.url.as_str())
            .bearer_auth(key)
            .json(&input.body())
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

#[cfg(test)]
mod tests;
