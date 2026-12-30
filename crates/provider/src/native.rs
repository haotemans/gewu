//! Native provider requests never expose authentication or non-visible model output to the UI.
use crate::{ChatClient, ChatError, CheckedRequest, Protocol, Vendor};
use futures_util::StreamExt;
use reqwest::{RequestBuilder, Response, header::HeaderValue};
use serde_json::{Value, json};

impl ChatClient {
    pub(super) async fn send(
        &self,
        vendor: Vendor,
        request: CheckedRequest,
    ) -> Result<Response, ChatError> {
        let provider = self
            .providers
            .get(&vendor)
            .ok_or(ChatError::NotConfigured)?;
        let key = self.resolve_key(vendor, provider).await?;
        let post = self
            .http
            .post(provider.url.as_str())
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .body(request.bytes);
        send_authenticated(post, Protocol::for_endpoint(&provider.url), &key).await
    }

    /// Only invoke with an approved image request. Never follow image URLs from an upstream response.
    pub async fn image(&self, model: &str, prompt: &str) -> Result<String, ChatError> {
        let request = image_request(model, prompt)?;
        let response = self.send(Vendor::Images, request).await?;
        let mut result = read_json(response, 20 * 1024 * 1024).await?;
        if result["data"]
            .as_array()
            .is_some_and(|items| items.len() == 1)
            && let Some(Value::String(data)) =
                result.pointer_mut("/data/0/b64_json").map(Value::take)
            && !data.is_empty()
        {
            return Ok(data);
        }
        Err(ChatError::Upstream)
    }
}

/// Both discovery and inference use the same credential, headers and error policy.
/// Never include the upstream body or request URL in an error returned to the host.
pub(super) async fn send_authenticated(
    request: RequestBuilder,
    protocol: Protocol,
    key: &str,
) -> Result<Response, ChatError> {
    let request = match protocol {
        Protocol::Anthropic | Protocol::Gemini => {
            let mut value = HeaderValue::from_str(key).map_err(|_| ChatError::InvalidKey)?;
            value.set_sensitive(true);
            if protocol == Protocol::Anthropic {
                request
                    .header("x-api-key", value)
                    .header("anthropic-version", "2023-06-01")
            } else {
                request.header("x-goog-api-key", value)
            }
        }
        _ => request.bearer_auth(key),
    };
    let response = request.send().await.map_err(transport_error)?;
    let status = response.status();
    if !status.is_success() {
        return Err(match status.as_u16() {
            401 | 403 => ChatError::Authentication,
            402 => ChatError::Billing,
            429 => ChatError::RateLimited,
            400 | 404 | 405 | 422 => ChatError::Rejected,
            _ => ChatError::Upstream,
        });
    }
    Ok(response)
}

pub fn image_request(model: &str, prompt: &str) -> Result<CheckedRequest, ChatError> {
    if model.trim().is_empty()
        || model.len() > 256
        || prompt.trim().is_empty()
        || prompt.chars().count() > 4000
    {
        return Err(ChatError::InvalidChat);
    }
    CheckedRequest::json(&json!({"model":model,"prompt":prompt,"n":1,"size":"1024x1024"}))
}

fn transport_error(err: reqwest::Error) -> ChatError {
    if err.is_timeout() {
        ChatError::Timeout
    } else {
        ChatError::Unreachable
    }
}

pub(super) async fn read_json(response: Response, max: usize) -> Result<Value, ChatError> {
    let mut body = Vec::new();
    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(transport_error)?;
        if chunk.len() > max - body.len() {
            return Err(ChatError::Upstream);
        }
        body.extend_from_slice(&chunk);
    }
    let value: Value = serde_json::from_slice(&body).map_err(|_| ChatError::Upstream)?;
    if !value["error"].is_null() {
        return Err(ChatError::Upstream);
    }
    Ok(value)
}

pub(super) fn visible_text(protocol: Protocol, value: &Value) -> Result<String, ChatError> {
    let mut text = String::new();
    fn blocks(v: &Value) -> Result<&Vec<Value>, ChatError> {
        v.as_array().ok_or(ChatError::Upstream)
    }
    match protocol {
        Protocol::Responses if value["status"] == "completed" => {
            for item in blocks(&value["output"])? {
                if item["type"] != "message" || item["role"] != "assistant" {
                    continue;
                }
                if item["status"].as_str().is_some_and(|s| s != "completed") {
                    return Err(ChatError::Upstream);
                }
                for part in blocks(&item["content"])? {
                    if part["type"] == "refusal" {
                        return Err(ChatError::Rejected);
                    }
                    if part["type"] == "output_text" {
                        text.push_str(part["text"].as_str().ok_or(ChatError::Upstream)?);
                    }
                }
            }
        }
        Protocol::Anthropic if value["stop_reason"] == "end_turn" => {
            for item in blocks(&value["content"])? {
                if item["type"] == "text" {
                    text.push_str(item["text"].as_str().ok_or(ChatError::Upstream)?);
                }
            }
        }
        Protocol::Gemini if value["candidates"][0]["finishReason"] == "STOP" => {
            for part in blocks(&value["candidates"][0]["content"]["parts"])? {
                if part["thought"] != true
                    && let Some(line) = part["text"].as_str()
                {
                    text.push_str(line);
                }
            }
        }
        _ => return Err(ChatError::Upstream),
    }
    if text.trim().is_empty() {
        return Err(ChatError::Upstream);
    }
    Ok(text)
}
