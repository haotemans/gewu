//! Read-only model checks. No workspace, job queue, configuration writes or user text.
use super::{
    AiConfigUpdate, ChatClient, ModelCatalogs, Vendor, catalog::CatalogScope, config, illustration,
};
use gewu_chat::{ChatError, Protocol, endpoint_for, is_loopback_http};
use serde_json::{Value, json};

pub struct ModelProbe {
    client: ChatClient,
    provider: Vendor,
    model: String,
    catalog: Option<CatalogScope>,
}

fn failure(error: ChatError) -> &'static str {
    match error {
        ChatError::InvalidKey => "invalid_key",
        ChatError::NotConfigured => "missing_key",
        ChatError::CredentialStore => "credential",
        ChatError::InvalidChat => "invalid_config",
        ChatError::InvalidBudget | ChatError::RequestTooLarge => "budget",
        ChatError::Timeout => "timeout",
        ChatError::Unreachable => "unreachable",
        ChatError::Authentication => "authentication",
        ChatError::Billing => "billing",
        ChatError::RateLimited => "rate_limited",
        ChatError::Rejected => "rejected",
        ChatError::Upstream => "upstream",
    }
}

impl ModelProbe {
    /// Take the credential snapshot under the settings lock, then release it before I/O.
    pub async fn prepare(action: &str, draft: AiConfigUpdate) -> Result<Self, &'static str> {
        let provider = draft.provider;
        let listing = match (action, provider) {
            ("models", _) => true,
            ("test-image", Vendor::Images) => false,
            ("test", v) if v != Vendor::Images => false,
            _ => return Err("invalid_config"),
        };
        let protocol = draft
            .protocol
            .unwrap_or_else(|| provider.default_protocol());
        let base = draft.base_url.as_deref().unwrap_or_default().trim();
        let model = draft.model.trim();
        if draft.clear_key || base.len() > 4096 || base.chars().any(char::is_control) {
            return Err("invalid_config");
        }
        if !listing
            && (model.is_empty() || model.len() > 256 || model.chars().any(char::is_control))
        {
            return Err("invalid_model");
        }
        // Listing must work even before entering a valid model. A native Gemini
        // endpoint contains a model segment, removed again by the catalog client.
        let route_model = if listing && protocol == Protocol::Gemini {
            base.trim_end_matches('/')
                .strip_suffix(":generateContent")
                .and_then(|prefix| prefix.rsplit_once("/models/"))
                .map_or("catalog", |(_, name)| name)
        } else {
            model
        };
        let endpoint =
            endpoint_for(provider, protocol, Some(base), route_model).map_err(failure)?;
        let local = is_loopback_http(&endpoint);
        let key = match draft
            .api_key
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            Some(key) => {
                if key.len() > 8192 || !key.bytes().all(|c| c.is_ascii_graphic()) {
                    return Err("invalid_key");
                }
                Some(key.to_owned())
            }
            None => match config::resolve_bound_key(provider, &endpoint, Some(base)).await {
                Ok(key) => key,
                Err(_) if local => None,
                Err(_) => return Err("gateway_changed"),
            },
        };
        if key.is_none() && !local {
            return Err("missing_key");
        }
        let catalog =
            listing.then(|| CatalogScope::new(provider, protocol, &endpoint, key.as_deref()));
        let client = ChatClient::from_endpoint_and_key(provider, endpoint, key).map_err(failure)?;
        Ok(Self {
            client,
            provider,
            model: model.to_owned(),
            catalog,
        })
    }

    pub async fn run(self, catalogs: &ModelCatalogs) -> Result<Value, &'static str> {
        if let Some(scope) = self.catalog {
            let catalog = self
                .client
                .list_models(self.provider)
                .await
                .map_err(failure)?;
            return catalogs.remember(scope, catalog).map_err(|_| "unavailable");
        }
        if self.provider == Vendor::Images {
            let image = self
                .client
                .image(&self.model, "白底蓝色圆形，无文字。")
                .await
                .map_err(failure)?;
            if !illustration::valid_image(&image) {
                return Err("invalid_image");
            }
        } else {
            self.client
                .test_chat(self.provider, &self.model)
                .await
                .map_err(failure)?;
        }
        Ok(json!({"ok":true}))
    }

    pub fn timeout_secs(&self) -> u64 {
        if self.catalog.is_some() {
            20
        } else if self.provider == Vendor::Images {
            120
        } else {
            45
        }
    }
}
