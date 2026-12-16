use super::*;
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State},
    http::{HeaderMap, StatusCode, header::AUTHORIZATION},
    response::{Sse, sse::Event},
    routing::post,
};
use serde_json::json;
use std::convert::Infallible;

#[derive(Clone)]
struct App {
    token: String,
    client: ChatClient,
}

type Failure = (StatusCode, &'static str);
fn failure(error: ChatError) -> Failure {
    match error {
        ChatError::InvalidKey | ChatError::CredentialStore => {
            (StatusCode::INTERNAL_SERVER_ERROR, "credential_error")
        }
        ChatError::InvalidBudget => (StatusCode::SERVICE_UNAVAILABLE, "invalid_request_budget"),
        ChatError::RequestTooLarge => (StatusCode::PAYLOAD_TOO_LARGE, "request_budget_exceeded"),
        ChatError::InvalidChat => (StatusCode::BAD_REQUEST, "invalid_chat"),
        ChatError::NotConfigured => (StatusCode::SERVICE_UNAVAILABLE, "provider_not_configured"),
        ChatError::Timeout => (StatusCode::GATEWAY_TIMEOUT, "provider_timeout"),
        ChatError::Unreachable => (StatusCode::BAD_GATEWAY, "provider_unreachable"),
        ChatError::Authentication => (StatusCode::BAD_GATEWAY, "provider_auth_failed"),
        ChatError::Billing => (StatusCode::BAD_GATEWAY, "provider_billing_error"),
        ChatError::RateLimited => (StatusCode::TOO_MANY_REQUESTS, "provider_rate_limited"),
        ChatError::Rejected => (StatusCode::BAD_REQUEST, "provider_rejected_request"),
        ChatError::Upstream => (StatusCode::BAD_GATEWAY, "provider_error"),
    }
}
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

    let events = app.client.chat(input).await.map_err(failure)?;
    Ok(Sse::new(events.map(|event| {
        Ok(match event {
            ChatEvent::Delta(text) => Event::default()
                .event("delta")
                .data(json!({"text":text}).to_string()),
            ChatEvent::Done(reason) => Event::default().event("done").data(reason),
            ChatEvent::Incomplete => Event::default().event("error").data("incomplete_stream"),
        })
    })))
}

pub(crate) fn router(client: ChatClient, token: String) -> Router {
    Router::new()
        .route("/api/chat", post(chat))
        .layer(DefaultBodyLimit::max(1024 * 1024))
        .with_state(App { client, token })
}

pub async fn run() -> Result<(), Box<dyn std::error::Error>> {
    let token = env::var("GEWU_API_TOKEN").unwrap_or_default();
    if token.len() < 32 || !token.bytes().all(|b| b.is_ascii_graphic()) {
        return Err("Set GEWU_API_TOKEN to a random token of at least 32 ASCII characters".into());
    }
    let listener = tokio::net::TcpListener::bind("127.0.0.1:8787").await?;
    eprintln!("Gewu API listening on {}", listener.local_addr()?);
    axum::serve(listener, router(ChatClient::from_env()?, token)).await?;
    Ok(())
}
