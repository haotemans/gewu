use super::*;
use axum::{
    Json, Router,
    extract::Path,
    http::{HeaderMap, StatusCode, header::AUTHORIZATION},
    routing::post,
};
use serde_json::json;

async fn serve(routes: Router) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, routes).await.unwrap() });
    format!("http://{addr}")
}

async fn mock(
    Path(provider): Path<String>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> (StatusCode, String) {
    assert_eq!(headers[AUTHORIZATION], format!("Bearer key-{provider}"));
    assert_eq!(
        body,
        json!({"model":body["model"],"stream":true,"messages":[{"role":"user","content":"你好"}]})
    );
    match body["model"].as_str().unwrap() {
        "limit" => (StatusCode::TOO_MANY_REQUESTS, "secret error details".into()),
        "refusal" => (
            StatusCode::OK,
            format!(
                "data: {}\n\ndata: [DONE]\n\n",
                json!({"choices":[{"delta":{"content":"","refusal":"cannot comply"},"finish_reason":"stop"}]})
            ),
        ),
        "late" => (
            StatusCode::OK,
            format!(
                "data: {0}\n\ndata: {0}\n\ndata: [DONE]\n\n",
                json!({"choices":[{"delta":{"content":"late"},"finish_reason":"stop"}]})
            ),
        ),
        "broken" => (
            StatusCode::OK,
            "data: {\"choices\":[{\"delta\":{\"content\":\"partial\"}}]}\n\n".into(),
        ),
        model => {
            assert_eq!(model, provider);
            (StatusCode::OK,concat!(
                ": heartbeat\n\n",
                "data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"private\"}}]}\n\n",
                "data: {\"choices\":[{\"delta\":{\"content\":\"格\"}}]}\n\n",
                "data: {\"choices\":[{\"delta\":{\"content\":\"物\"},\"finish_reason\":\"stop\"}]}\n\n",
                "data: [DONE]\n\n"
            ).into())
        }
    }
}

async fn client(deepseek_enabled: bool) -> ChatClient {
    let url = serve(Router::new().route("/{provider}", post(mock))).await;
    ChatClient {
        desktop_keys: None,
        http: Client::builder().no_proxy().build().unwrap(),
        providers: Vendor::ALL
            .into_iter()
            .map(|v| {
                let name = serde_json::to_value(v).unwrap();
                let name = name.as_str().unwrap();
                (
                    v,
                    Provider {
                        url: format!("{url}/{name}"),
                        key: (v != Vendor::Deepseek || deepseek_enabled)
                            .then(|| format!("key-{name}")),
                    },
                )
            })
            .collect(),
    }
}

#[tokio::test]
async fn embedded_chat_without_server_token() {
    let client = client(true).await;
    for vendor in ["openai", "deepseek", "gemini", "sensenova"] {
        let request = serde_json::from_value(
            json!({"provider":vendor,"model":vendor,"messages":[{"role":"user","content":"你好"}]}),
        )
        .unwrap();
        let events = client
            .chat(request)
            .await
            .unwrap()
            .collect::<Vec<_>>()
            .await;
        assert_eq!(
            events,
            vec![
                ChatEvent::Delta("格".into()),
                ChatEvent::Delta("物".into()),
                ChatEvent::Done("stop".into())
            ]
        );
    }
}

#[cfg(feature = "server")]
mod http {
    use super::*;
    async fn setup(deepseek_enabled: bool) -> String {
        let routes = server::router(client(deepseek_enabled).await, "gewu-test".into());
        format!("{}/api/chat", serve(routes).await)
    }

    fn request(url: &str, provider: &str, model: &str) -> reqwest::RequestBuilder {
        Client::builder()
            .no_proxy()
            .build()
            .unwrap()
            .post(url)
            .json(&json!({
                "provider":provider,"model":model,"messages":[{"role":"user","content":"你好"}]
            }))
    }

    #[tokio::test]
    async fn routes_and_normalizes_all_providers() {
        let url = setup(true).await;
        for vendor in ["openai", "deepseek", "gemini", "sensenova"] {
            let response = request(&url, vendor, vendor)
                .bearer_auth("gewu-test")
                .send()
                .await
                .unwrap();
            assert_eq!(response.status(), 200);
            let mut events = response.bytes_stream().eventsource();
            for (event, data) in [
                ("delta", r#"{"text":"格"}"#),
                ("delta", r#"{"text":"物"}"#),
                ("done", "stop"),
            ] {
                let item = events.next().await.unwrap().unwrap();
                assert_eq!(item.event, event);
                assert_eq!(item.data, data);
            }
            assert!(events.next().await.is_none());
        }
    }

    #[tokio::test]
    async fn rejects_unauthorized_missing_and_invalid_requests() {
        let url = setup(false).await;
        for (provider, model, token, status) in [
            ("openai", "openai", "wrong", 401),
            ("deepseek", "deepseek", "gewu-test", 503),
            ("openai", " ", "gewu-test", 400),
            ("other", "openai", "gewu-test", 422),
            ("openai", "limit", "gewu-test", 429),
        ] {
            let response = request(&url, provider, model)
                .bearer_auth(token)
                .send()
                .await
                .unwrap();
            assert_eq!(response.status(), status);
            assert!(!response.text().await.unwrap().contains("secret"));
        }
    }

    #[tokio::test]
    async fn partial_text_is_not_a_success() {
        let url = setup(true).await;
        let body = request(&url, "openai", "broken")
            .bearer_auth("gewu-test")
            .send()
            .await
            .unwrap()
            .text()
            .await
            .unwrap();
        assert!(body.contains("partial") && body.contains("incomplete_stream"));
        assert!(!body.contains("done"));
    }
}

#[tokio::test]
async fn desktop_isolates_providers_and_picks_up_key_changes() {
    let keys = DesktopKeys::mock();
    let mut desktop = ChatClient::from_desktop_keys(keys.clone()).unwrap();
    let local = client(true).await;
    desktop.http = local.http;
    for (vendor, provider) in local.providers {
        if let Some(profile) = desktop.providers.get_mut(&vendor) {
            profile.url = provider.url;
        }
    }
    let request = |vendor| Chat {
        response_format: None,
        provider: vendor,
        model: "openai".into(),
        messages: vec![Message {
            role: Role::User,
            content: "你好".into(),
        }],
    };
    assert_eq!(
        keys.save(Vendor::Openai, "invalid\nkey".into()).await,
        Err(ChatError::InvalidKey)
    );
    keys.save(Vendor::Openai, "old".into()).await.unwrap();
    keys.save(Vendor::Openai, "key-openai".into())
        .await
        .unwrap();
    assert!(matches!(
        desktop.chat(request(Vendor::Deepseek)).await,
        Err(ChatError::NotConfigured)
    ));
    assert!(matches!(
        desktop.chat(request(Vendor::Gemini)).await,
        Err(ChatError::NotConfigured)
    ));
    keys.save(Vendor::Gemini, "key-gemini".into())
        .await
        .unwrap();
    let events = desktop
        .chat(Chat {
            model: "gemini".into(),
            ..request(Vendor::Gemini)
        })
        .await
        .unwrap()
        .collect::<Vec<_>>()
        .await;
    assert_eq!(events.last(), Some(&ChatEvent::Done("stop".into())));
    let events = desktop
        .chat(request(Vendor::Openai))
        .await
        .unwrap()
        .collect::<Vec<_>>()
        .await;
    assert_eq!(events.last(), Some(&ChatEvent::Done("stop".into())));
    keys.remove(Vendor::Openai).await.unwrap();
    keys.remove(Vendor::Openai).await.unwrap();
    assert!(matches!(
        desktop.chat(request(Vendor::Openai)).await,
        Err(ChatError::NotConfigured)
    ));
}

#[test]
fn rejects_implicit_context_and_credentials() {
    let mut input =
        json!({"provider":"openai","model":"test","messages":[{"role":"user","content":"你好"}]});
    for field in ["notebook", "attachments", "api_key", "base_url"] {
        let mut bad = input.clone();
        bad[field] = json!("untrusted");
        assert!(serde_json::from_value::<Chat>(bad).is_err());
    }
    input["messages"][0]["path"] = json!("notes.md");
    assert!(serde_json::from_value::<Chat>(input).is_err());
}

#[tokio::test]
async fn refusals_and_post_finish_frames_cannot_commit_agent_actions() {
    let client = client(true).await;
    for (model, expected) in [
        (
            "refusal",
            vec![
                ChatEvent::Delta("cannot comply".into()),
                ChatEvent::Done("refusal".into()),
            ],
        ),
        (
            "late",
            vec![ChatEvent::Delta("late".into()), ChatEvent::Incomplete],
        ),
    ] {
        let req = Chat {
            response_format: None,
            provider: Vendor::Openai,
            model: model.into(),
            messages: vec![Message {
                role: Role::User,
                content: "你好".into(),
            }],
        };
        let events = client.chat(req).await.unwrap().collect::<Vec<_>>().await;
        assert_eq!(events, expected);
    }
}

#[tokio::test]
async fn oversized_request_is_rejected_before_not_configured_or_network() {
    let client = ChatClient::new(|_| None).unwrap();
    let request = Chat {
        response_format: None,
        provider: Vendor::Openai,
        model: "model".into(),
        messages: vec![Message {
            role: Role::User,
            content: "x".to_owned() + &"\n".repeat(MAX_REQUEST_BYTES / 2),
        }],
    };
    assert!(matches!(
        client.chat(request).await,
        Err(ChatError::RequestTooLarge)
    ));
}

#[test]
fn native_endpoints_and_incomplete_content_fail_closed() {
    assert_eq!(
        endpoint_for(Vendor::Gemini, Protocol::Gemini, None, "models/sample").unwrap(),
        "https://generativelanguage.googleapis.com/v1beta/models/sample:generateContent"
    );
    for model in ["", "models/", "../evil", "bad?key=value", "a:b", "a/b"] {
        assert!(endpoint_for(Vendor::Gemini, Protocol::Gemini, None, model).is_err());
    }
    assert!(endpoint_for(Vendor::Images, Protocol::Chat, None, "fixture").is_err());
    assert!(
        endpoint_for(
            Vendor::Openai,
            Protocol::Responses,
            Some("https://proxy/v1/chat/completions"),
            "fixture"
        )
        .is_err()
    );
    assert!(
        native::visible_text(
            Protocol::Responses,
            &json!({
                "status":"completed","output":[{"role":"assistant","type":"message","content":[
                    {"type":"output_text","text":"partial"}, {"type":"refusal"}]}]
            })
        )
        .is_err()
    );
    assert!(
        native::visible_text(
            Protocol::Anthropic,
            &json!({"stop_reason":"max_tokens","content":[{"type":"text","text":"partial"}]})
        )
        .is_err()
    );
    assert!(native::visible_text(Protocol::Gemini,
        &json!({"candidates":[{"finishReason":"STOP","content":{"parts":[{"thought":true,"text":"hidden"}]}}]})).is_err());
}

#[tokio::test]
async fn image_and_vendor_slots_are_independent() {
    let keys = DesktopKeys::mock();
    for vendor in Vendor::ALL {
        keys.save(vendor, vendor.key_env().to_owned())
            .await
            .unwrap();
    }
    keys.remove(Vendor::Images).await.unwrap();
    for vendor in Vendor::ALL {
        if vendor != Vendor::Images {
            assert_eq!(keys.read(vendor).await.unwrap(), vendor.key_env());
        }
    }
    assert!(!keys.has_key(Vendor::Images).await);
}

#[test]
fn normalizes_and_validates_custom_endpoints() {
    assert_eq!(
        normalize_endpoint(
            Vendor::Gemini,
            Some("https://generativelanguage.googleapis.com/v1beta/openai/")
        )
        .unwrap(),
        "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions"
    );
    assert!(normalize_endpoint(Vendor::Gemini, Some("https://example.org/v1")).is_err());
    assert_eq!(
        normalize_endpoint(Vendor::Sensenova, Some("https://token.sensenova.cn/v1/")).unwrap(),
        "https://token.sensenova.cn/v1/chat/completions"
    );
    assert!(normalize_endpoint(Vendor::Sensenova, Some("https://example.org/v1")).is_err());
    assert_eq!(
        normalize_endpoint(Vendor::Deepseek, None).unwrap(),
        Vendor::Deepseek.endpoint()
    );
    assert_eq!(
        normalize_endpoint(Vendor::Openai, Some("   ")).unwrap(),
        Vendor::Openai.endpoint()
    );
    assert_eq!(
        normalize_endpoint(Vendor::Openai, Some("https://proxy.example.com/v1")).unwrap(),
        "https://proxy.example.com/v1/chat/completions"
    );
    assert_eq!(
        normalize_endpoint(Vendor::Openai, Some("https://proxy.example.com/v1/")).unwrap(),
        "https://proxy.example.com/v1/chat/completions"
    );
    assert_eq!(
        normalize_endpoint(Vendor::Openai, Some("https://proxy.example.com")).unwrap(),
        "https://proxy.example.com/chat/completions"
    );
    assert_eq!(
        normalize_endpoint(
            Vendor::Deepseek,
            Some("https://proxy.example.com/custom/chat/completions/")
        )
        .unwrap(),
        "https://proxy.example.com/custom/chat/completions"
    );
    assert_eq!(
        normalize_endpoint(Vendor::Openai, Some("http://127.0.0.1:11434/v1")).unwrap(),
        "http://127.0.0.1:11434/v1/chat/completions"
    );
    assert!(is_loopback_http(
        "http://localhost:8000/v1/chat/completions"
    ));
    assert!(!is_loopback_http(
        "https://127.0.0.1:8000/v1/chat/completions"
    ));
    assert!(normalize_endpoint(Vendor::Openai, Some("http://example.com/v1")).is_err());
    assert!(normalize_endpoint(Vendor::Openai, Some("https://user:pass@example.com/v1")).is_err());
    assert!(normalize_endpoint(Vendor::Openai, Some("https://example.com/v1?x=1")).is_err());
    assert!(normalize_endpoint(Vendor::Openai, Some("https://example.com/v1#frag")).is_err());
    assert!(normalize_endpoint(Vendor::Openai, Some("ftp://example.com/v1")).is_err());
}
