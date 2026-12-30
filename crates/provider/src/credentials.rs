//! Only the native desktop host may manage saved keys. No API exposes the secret.
use crate::{ChatError, Vendor};
use keyring::{Entry, Error};
use std::sync::Arc;

#[derive(Clone)]
pub struct DesktopKeys {
    entries: std::collections::HashMap<Vendor, Arc<Entry>>,
}

impl DesktopKeys {
    #[cfg(windows)]
    pub fn windows() -> Result<Self, ChatError> {
        fn slot(target: &str, user: &str) -> Result<Arc<Entry>, ChatError> {
            // Explicit Windows backend: never silently fall back to an in-memory store.
            let credential =
                keyring::windows::WinCredential::new_with_target(Some(target), "GEWU", user)
                    .map_err(|_| ChatError::CredentialStore)?;
            Ok(Arc::new(Entry::new_with_credential(Box::new(credential))))
        }
        let mut entries = std::collections::HashMap::new();
        for vendor in Vendor::ALL {
            let (target, user) = match vendor {
                Vendor::Openai => ("GEWU/OpenAI", "openai"),
                Vendor::Deepseek => ("GEWU/DeepSeek", "deepseek"),
                Vendor::Gemini => ("GEWU/Gemini", "gemini"),
                Vendor::Sensenova => ("GEWU/SenseNova", "sensenova"),
                Vendor::Claude => ("GEWU/Claude", "claude"),
                Vendor::Grok => ("GEWU/Grok", "grok"),
                Vendor::Qwen => ("GEWU/Qwen", "qwen"),
                Vendor::Kimi => ("GEWU/Kimi", "kimi"),
                Vendor::Glm => ("GEWU/GLM", "glm"),
                Vendor::Images => ("GEWU/OpenAIImages", "images"),
            };
            entries.insert(vendor, slot(target, user)?);
        }
        Ok(Self { entries })
    }

    #[cfg(test)]
    pub(crate) fn mock() -> Self {
        Self {
            entries: Vendor::ALL
                .into_iter()
                .map(|v| {
                    (
                        v,
                        Arc::new(Entry::new_with_credential(Box::<
                            keyring::mock::MockCredential,
                        >::default(
                        ))),
                    )
                })
                .collect(),
        }
    }

    fn entry(&self, vendor: Vendor) -> Arc<Entry> {
        self.entries[&vendor].clone()
    }

    pub async fn save(&self, vendor: Vendor, key: String) -> Result<(), ChatError> {
        if key.is_empty() || !key.bytes().all(|c| c.is_ascii_graphic()) {
            return Err(ChatError::InvalidKey);
        }
        let entry = self.entry(vendor);
        tokio::task::spawn_blocking(move || entry.set_password(&key))
            .await
            .map_err(|_| ChatError::CredentialStore)?
            .map_err(|_| ChatError::CredentialStore)
    }

    pub async fn remove(&self, vendor: Vendor) -> Result<(), ChatError> {
        let entry = self.entry(vendor);
        match tokio::task::spawn_blocking(move || entry.delete_credential()).await {
            Ok(Ok(())) | Ok(Err(Error::NoEntry)) => Ok(()),
            _ => Err(ChatError::CredentialStore),
        }
    }

    pub async fn has_key(&self, vendor: Vendor) -> bool {
        self.read(vendor).await.is_ok()
    }

    pub async fn read(&self, vendor: Vendor) -> Result<String, ChatError> {
        let entry = self.entry(vendor);
        match tokio::task::spawn_blocking(move || entry.get_password()).await {
            Ok(Ok(key)) if !key.trim().is_empty() => Ok(key),
            Ok(Err(Error::NoEntry)) => Err(ChatError::NotConfigured),
            _ => Err(ChatError::CredentialStore),
        }
    }
}
