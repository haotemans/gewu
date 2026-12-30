//! One explicitly reviewed teaching diagram. No workspace lookup, history or implicit attachments.
use super::*;
use base64::{Engine as _, engine::general_purpose::STANDARD};
use std::time::{Duration, Instant};

pub struct Illustration {
    pub request: Uuid,
    settings: AiConfigStatus,
    prompt: String,
    created: Instant,
    bytes: Vec<u8>,
}

impl Illustration {
    pub async fn preview(prompt: String) -> Result<(Self, Value)> {
        let settings = load_image_config().await;
        if settings.model.is_empty() || !settings.has_key {
            return Err("configure the image model first".into());
        }
        let wire = gewu_chat::image_request(&settings.model, &prompt)
            .map_err(|_| "invalid image prompt or request budget")?;
        let request = Uuid::new_v4();
        let shown = json!({
            "request":request, "endpoint":settings.endpoint,
            "payload":serde_json::from_slice::<Value>(wire.bytes())?,
            "request_bytes":wire.bytes().len()
        });
        Ok((
            Self {
                request,
                settings,
                prompt,
                created: Instant::now(),
                bytes: wire.bytes().to_vec(),
            },
            shown,
        ))
    }

    pub async fn generate(self) -> Result<Value> {
        let config = load_image_config().await;
        if self.created.elapsed() >= Duration::from_secs(300)
            || config != self.settings
            || gewu_chat::image_request(&config.model, &self.prompt)
                .ok()
                .is_none_or(|r| r.bytes() != self.bytes)
        {
            return Err("preview changed or expired".into());
        }
        let key = config::resolve_key(Vendor::Images, &config.endpoint).await?;
        let client = ChatClient::from_endpoint_and_key(Vendor::Images, config.endpoint, key)
            .map_err(|_| "invalid image configuration")?;
        let data = client
            .image(&config.model, &self.prompt)
            .await
            .map_err(|_| "image generation failed")?;
        if !valid_image(&data) {
            return Err("expected a bounded PNG image".into());
        }
        Ok(json!({"image":format!("data:image/png;base64,{data}")}))
    }
}

pub(super) fn valid_image(data: &str) -> bool {
    STANDARD.decode(data).is_ok_and(|png| valid_png(&png))
}

// Check the declared dimensions before giving bytes to the native decoder.
fn valid_png(bytes: &[u8]) -> bool {
    if bytes.len() < 45
        || !bytes.starts_with(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR")
        || !bytes.ends_with(b"\0\0\0\0IEND\xaeB\x60\x82")
    {
        return false;
    }
    let width = u32::from_be_bytes(bytes[16..20].try_into().unwrap());
    let height = u32::from_be_bytes(bytes[20..24].try_into().unwrap());
    (1..=4096).contains(&width) && (1..=4096).contains(&height)
}
