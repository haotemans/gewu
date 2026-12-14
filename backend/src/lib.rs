//! In-process cloud chat client. The optional server adapter owns authentication and SSE.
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
    fn new(url: &str, variable: &str) -> Self {
        Self {
            url: url.into(),
            key: env::var(variable).ok().filter(|v| !v.trim().is_empty()),
        }
    }
}

#[derive(Clone)]
pub struct ChatClient {
    http: Client,
    openai: Provider,
    deepseek: Provider,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Vendor {
    Openai,
    Deepseek,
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
        Ok(Self {
            http: Client::builder()
                .https_only(true)
                .redirect(reqwest::redirect::Policy::none())
                .connect_timeout(Duration::from_secs(10))
                .read_timeout(Duration::from_secs(120))
                .timeout(Duration::from_secs(600))
                .build()?,
            openai: Provider::new(
                "https://api.openai.com/v1/chat/completions",
                "OPENAI_API_KEY",
            ),
            deepseek: Provider::new(
                "https://api.deepseek.com/chat/completions",
                "DEEPSEEK_API_KEY",
            ),
        })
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
        let key = provider.key.as_deref().ok_or(ChatError::NotConfigured)?;
        let response = self
            .http
            .post(provider.url.as_str())
            .bearer_auth(key)
            .json(&json!({"model":input.model,"messages":input.messages,"stream":true}))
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
            while let Some(Ok(frame)) = upstream.next().await {
                if frame.data.trim() == "[DONE]" {
                    if let Some(reason) = finish {
                        yield ChatEvent::Done(reason);
                        return;
                    }
                    break;
                }
                let Ok(chunk) = serde_json::from_str::<Value>(&frame.data) else { break };
                if chunk.get("error").is_some() { break; }
                let choice = &chunk["choices"][0];
                if let Some(reason) = choice["finish_reason"].as_str() {
                    finish = Some(reason.to_owned());
                }
                // Only emit user-visible text. Do not forward provider-specific reasoning fields.
                let delta = &choice["delta"];
                if let Some(text) = delta["content"].as_str().or_else(||delta["refusal"].as_str())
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
