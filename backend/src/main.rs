use std::{convert::Infallible, env, time::Duration};

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State},
    http::{HeaderMap, StatusCode, header::AUTHORIZATION},
    response::{Sse, sse::Event},
    routing::post,
};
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
struct App {
    http: Client,
    token: String,
    openai: Provider,
    deepseek: Provider,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Vendor {
    Openai,
    Deepseek,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Role {
    System,
    User,
    Assistant,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Message {
    role: Role,
    content: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Chat {
    provider: Vendor,
    model: String,
    messages: Vec<Message>,
}

type Failure = (StatusCode, &'static str);

async fn chat(
    State(app): State<App>,
    headers: HeaderMap,
    Json(input): Json<Chat>,
) -> Result<Sse<impl Stream<Item = Result<Event, Infallible>>>, Failure> {
    let token = headers
        .get(AUTHORIZATION)
        .and_then(|h| h.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "));
    if token != Some(app.token.as_str()) {
        return Err((StatusCode::UNAUTHORIZED, "unauthorized"));
    }
    if input.model.trim().is_empty()
        || input.messages.is_empty()
        || input.messages.iter().any(|m| m.content.trim().is_empty())
    {
        return Err((StatusCode::BAD_REQUEST, "invalid_chat"));
    }

    // Never accept a destination URL or credentials from the client.
    let provider = match input.provider {
        Vendor::Openai => app.openai,
        Vendor::Deepseek => app.deepseek,
    };
    let key = provider
        .key
        .ok_or((StatusCode::SERVICE_UNAVAILABLE, "provider_not_configured"))?;
    let response = app
        .http
        .post(provider.url)
        .bearer_auth(key)
        .json(&json!({"model":input.model,"messages":input.messages,"stream":true}))
        .send()
        .await
        .map_err(|e| {
            if e.is_timeout() {
                (StatusCode::GATEWAY_TIMEOUT, "provider_timeout")
            } else {
                (StatusCode::BAD_GATEWAY, "provider_unreachable")
            }
        })?;
    let status = response.status();
    if !status.is_success() {
        return Err(match status.as_u16() {
            401 | 403 => (StatusCode::BAD_GATEWAY, "provider_auth_failed"),
            402 => (StatusCode::BAD_GATEWAY, "provider_billing_error"),
            429 => (StatusCode::TOO_MANY_REQUESTS, "provider_rate_limited"),
            400 | 404 | 422 => (StatusCode::BAD_REQUEST, "provider_rejected_request"),
            _ => (StatusCode::BAD_GATEWAY, "provider_error"),
        });
    }

    // Pull upstream only while the downstream client is consuming its response.
    let mut upstream = response.bytes_stream().eventsource();
    Ok(Sse::new(async_stream::stream! {
        let mut finish = None;
        while let Some(Ok(frame)) = upstream.next().await {
            if frame.data.trim() == "[DONE]" {
                if let Some(reason) = finish {
                    yield Ok(Event::default().event("done").data(reason));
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
                yield Ok(Event::default().event("delta").data(json!({"text":text}).to_string()));
            }
        }
        yield Ok(Event::default().event("error").data("incomplete_stream"));
    }))
}

fn router(app: App) -> Router {
    Router::new()
        .route("/api/chat", post(chat))
        .layer(DefaultBodyLimit::max(1024 * 1024))
        .with_state(app)
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let token = env::var("GEWU_API_TOKEN").unwrap_or_default();
    if token.len() < 32 || !token.bytes().all(|b| b.is_ascii_graphic()) {
        return Err("Set GEWU_API_TOKEN to a random token of at least 32 ASCII characters".into());
    }
    let app = App {
        token,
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
    };
    let listener = tokio::net::TcpListener::bind("127.0.0.1:8787").await?;
    eprintln!("Gewu API listening on {}", listener.local_addr()?);
    axum::serve(listener, router(app)).await?;
    Ok(())
}

#[cfg(test)]
mod tests;
