//! Only the native desktop host may manage saved keys. No API exposes the secret.
use crate::{ChatError, Vendor};
use keyring::{Entry, Error};
use std::sync::Arc;

#[derive(Clone)]
pub struct DesktopKeys {
    openai: Arc<Entry>,
    deepseek: Arc<Entry>,
    gemini: Arc<Entry>,
    sensenova: Arc<Entry>,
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
        Ok(Self {
            openai: slot("GEWU/OpenAI", "openai")?,
            deepseek: slot("GEWU/DeepSeek", "deepseek")?,
            gemini: slot("GEWU/Gemini", "gemini")?,
            sensenova: slot("GEWU/SenseNova", "sensenova")?,
        })
    }

    #[cfg(test)]
    pub(crate) fn mock() -> Self {
        let slot = || {
            Arc::new(Entry::new_with_credential(Box::<
                keyring::mock::MockCredential,
            >::default()))
        };
        Self {
            openai: slot(),
            deepseek: slot(),
            gemini: slot(),
            sensenova: slot(),
        }
    }

    fn entry(&self, vendor: Vendor) -> Arc<Entry> {
        match vendor {
            Vendor::Openai => self.openai.clone(),
            Vendor::Deepseek => self.deepseek.clone(),
            Vendor::Gemini => self.gemini.clone(),
            Vendor::Sensenova => self.sensenova.clone(),
        }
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
