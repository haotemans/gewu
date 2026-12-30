//! Model discovery is read-only. The local host retains a few recent results so a
//! later explicit save can validate just the checked IDs against the matching ticket.
use super::*;
use gewu_chat::{ModelCatalog, Protocol};
use std::{
    collections::VecDeque,
    sync::{Arc, Mutex},
};

#[derive(PartialEq, Eq)]
pub(super) struct CatalogScope {
    provider: Vendor,
    protocol: Protocol,
    gateway: String,
    // Compare the effective credentials in memory only. Never serialize the scope.
    credential: Option<[u8; 32]>,
}

impl CatalogScope {
    pub(super) fn new(
        provider: Vendor,
        protocol: Protocol,
        endpoint: &str,
        key: Option<&str>,
    ) -> Self {
        let gateway = if protocol == Protocol::Gemini {
            endpoint
                .rsplit_once("/models/")
                .map_or(endpoint, |(root, _)| root)
        } else {
            endpoint
        };
        Self {
            provider,
            protocol,
            gateway: gateway.to_owned(),
            credential: key.map(|key| Sha256::digest(key).into()),
        }
    }
}

struct Pending {
    id: Uuid,
    scope: CatalogScope,
    catalog: ModelCatalog,
}

#[derive(Default, Clone)]
pub struct ModelCatalogs(Arc<Mutex<VecDeque<Pending>>>);

impl ModelCatalogs {
    pub(super) fn remember(&self, scope: CatalogScope, catalog: ModelCatalog) -> Result<Value> {
        let mut body = json!(catalog);
        if !catalog.models.is_empty() {
            let id = Uuid::new_v4();
            body["catalog_id"] = json!(id);
            let mut recent = self.0.lock().map_err(|_| "model list unavailable")?;
            recent.push_front(Pending { id, scope, catalog });
            recent.truncate(4);
        }
        Ok(body)
    }

    pub(super) fn get(&self, id: Uuid, scope: &CatalogScope) -> Result<ModelCatalog> {
        let recent = self.0.lock().map_err(|_| "model list unavailable")?;
        recent
            .iter()
            .find(|v| v.id == id && &v.scope == scope)
            .map(|v| v.catalog.clone())
            .ok_or_else(|| "model list expired or settings changed".into())
    }
}
