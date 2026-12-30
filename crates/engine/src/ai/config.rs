//! Device-local model and custom-endpoint settings.
//! Secrets are kept in the OS credential store on Windows (or a 0600 file on Unix),
//! never inside `workspace.sqlite` and never returned in status payloads.
use super::*;
use gewu_chat::{ChatError, ModelCatalog, Protocol, endpoint_for, is_loopback_http};
use std::{
    collections::HashSet,
    env, fs,
    path::{Path, PathBuf},
};

const SETTINGS_FILE: &str = "ai-settings.json";
#[cfg(not(windows))]
const SECRETS_FILE: &str = "ai-secrets.json";

#[derive(Debug, Clone, Serialize, Deserialize)]
struct StoredSettings {
    provider: Vendor,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    protocol: Option<Protocol>,
    model: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    base_url: Option<String>,
    // Older builds persisted the entire discovery result. It is offered in
    // Settings for migration, never interpreted as an explicit menu selection.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    catalog: Option<ModelCatalog>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    checked_models: Vec<String>,
}

/// A quick switch can only select from a saved profile. The address and protocol
/// guard against a stale menu and are never used as new connection settings.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ModelSelection {
    provider: Vendor,
    model: String,
    protocol: Option<Protocol>,
    base_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AiConfigStatus {
    pub provider: Vendor,
    pub protocol: Protocol,
    pub model: String,
    pub base_url: String,
    pub endpoint: String,
    pub has_key: bool,
    pub key_source: String,
}

impl AiConfigStatus {
    pub fn is_image(&self) -> bool {
        self.provider == Vendor::Images
    }

    /// The configured model can still be used manually after clearing the menu.
    pub fn in_chat_menu(&self) -> bool {
        !self.is_image()
            && !self.model.is_empty()
            && read_settings(&config_dir(), Some(self.provider))
                .is_some_and(|profile| profile.checked_models.contains(&self.model))
    }
}

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AiConfigUpdate {
    pub provider: Vendor,
    #[serde(default)]
    pub protocol: Option<Protocol>,
    pub model: String,
    #[serde(default)]
    pub base_url: Option<String>,
    #[serde(default)]
    pub api_key: Option<String>,
    #[serde(default)]
    pub clear_key: bool,
}

pub fn config_dir() -> PathBuf {
    #[cfg(windows)]
    {
        if let Some(dir) = env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .filter(|p| !p.as_os_str().is_empty())
        {
            return dir.join("GEWU");
        }
    }
    #[cfg(not(windows))]
    {
        if let Some(dir) = env::var_os("XDG_CONFIG_HOME")
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
        {
            return dir.join("GEWU");
        }
        if let Some(dir) = env::var_os("HOME")
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
        {
            return dir.join(".config").join("GEWU");
        }
    }
    env::temp_dir().join("GEWU")
}

fn env_provider() -> Vendor {
    let name = env::var("GEWU_PROVIDER")
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    serde_json::from_value::<Vendor>(Value::String(name))
        .ok()
        .filter(|p| *p != Vendor::Images)
        .unwrap_or(Vendor::Openai)
}

fn env_model() -> String {
    env::var("GEWU_MODEL")
        .ok()
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty())
        .unwrap_or_default()
}

fn env_key(vendor: Vendor) -> Option<String> {
    env::var(vendor.key_env())
        .ok()
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty())
}

fn write_atomic(path: &Path, bytes: &[u8], _secret: bool) -> Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp = path.with_extension(format!("tmp-{}", std::process::id()));
    fs::write(&tmp, bytes)?;
    #[cfg(unix)]
    if _secret {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600));
    }
    fs::rename(&tmp, path).inspect_err(|_| {
        let _ = fs::remove_file(&tmp);
    })?;
    Ok(())
}

fn profile_path(dir: &Path, provider: Vendor) -> PathBuf {
    dir.join(format!("ai-{provider:?}.json"))
}

fn read_settings(dir: &Path, selected: Option<Vendor>) -> Option<StoredSettings> {
    if let Some(provider) = selected {
        let file = profile_path(dir, provider);
        if file.exists() {
            let saved: StoredSettings = serde_json::from_slice(&fs::read(file).ok()?).ok()?;
            return (saved.provider == provider).then_some(saved);
        }
    }
    // Older installations have just the last active chat configuration.
    let active: StoredSettings =
        serde_json::from_slice(&fs::read(dir.join(SETTINGS_FILE)).ok()?).ok()?;
    (active.provider != Vendor::Images && selected.is_none_or(|v| v == active.provider))
        .then_some(active)
}

/// Metadata only. No credential lookups or plaintext keys in the profile picker.
pub fn ai_profiles() -> Value {
    profile_metadata(false)
}

pub fn chat_choices() -> Value {
    profile_metadata(true)
}

fn profile_metadata(menu: bool) -> Value {
    let dir = config_dir();
    let saved = Vendor::ALL
        .into_iter()
        .filter(|v| !menu || *v != Vendor::Images)
        .filter_map(|v| read_settings(&dir, Some(v)))
        .filter(|s| !menu || !s.checked_models.is_empty())
        .collect::<Vec<_>>();
    json!(saved)
}

#[cfg(not(windows))]
type StoredSecrets = std::collections::BTreeMap<Vendor, String>;

#[cfg(not(windows))]
fn read_secrets(dir: &Path) -> StoredSecrets {
    fs::read(dir.join(SECRETS_FILE))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

#[cfg(not(windows))]
fn save_secret_at(dir: &Path, vendor: Vendor, key: String) -> Result<()> {
    let trimmed = key.trim();
    if trimmed.is_empty() || !trimmed.bytes().all(|c| c.is_ascii_graphic()) {
        return Err("API Key 格式无效（不能包含空格或控制字符）".into());
    }
    let mut secrets = read_secrets(dir);
    secrets.insert(vendor, trimmed.to_owned());
    write_atomic(
        &dir.join(SECRETS_FILE),
        &serde_json::to_vec_pretty(&secrets)?,
        true,
    )
}

#[cfg(not(windows))]
fn remove_secret_at(dir: &Path, vendor: Vendor) -> Result<()> {
    let mut secrets = read_secrets(dir);
    secrets.remove(&vendor);
    if secrets.is_empty() {
        let path = dir.join(SECRETS_FILE);
        if path.exists() {
            fs::remove_file(path)?;
        }
        return Ok(());
    }
    write_atomic(
        &dir.join(SECRETS_FILE),
        &serde_json::to_vec_pretty(&secrets)?,
        true,
    )
}

#[cfg(not(windows))]
fn read_secret_at(dir: &Path, vendor: Vendor) -> Option<String> {
    read_secrets(dir)
        .remove(&vendor)
        .filter(|s| !s.trim().is_empty())
}

#[cfg(windows)]
async fn stored_key_windows(vendor: Vendor) -> Option<String> {
    let keys = gewu_chat::DesktopKeys::windows().ok()?;
    keys.read(vendor).await.ok()
}

pub(super) async fn stored_key_at(dir: &Path, vendor: Vendor) -> Option<String> {
    #[cfg(windows)]
    {
        let _ = dir;
        stored_key_windows(vendor).await
    }
    #[cfg(not(windows))]
    {
        read_secret_at(dir, vendor)
    }
}

fn official(vendor: Vendor, endpoint: &str) -> bool {
    endpoint == vendor.endpoint()
        || (vendor == Vendor::Openai && endpoint == "https://api.openai.com/v1/responses")
        || (vendor == Vendor::Gemini
            && endpoint.starts_with("https://generativelanguage.googleapis.com/"))
}

pub(super) async fn resolve_key(vendor: Vendor, endpoint: &str) -> Result<Option<String>> {
    resolve_bound_key(vendor, endpoint, None).await
}

// A pasted Gemini inference URL pins the old ID. Compare the gateway above that
// segment and let endpoint_for rebuild it when a different model is selected.
fn gateway_base(base: &str, protocol: Protocol) -> &str {
    let base = base.trim_end_matches('/');
    if protocol == Protocol::Gemini
        && let Some((root, id)) = base
            .strip_suffix(":generateContent")
            .and_then(|s| s.rsplit_once("/models/"))
        && !id.contains('/')
    {
        return root;
    }
    base
}

// A draft may change a model (including its Gemini URL segment) on the same
// validated gateway. Queued work still requires the exact approved endpoint.
pub(super) async fn resolve_bound_key(
    vendor: Vendor,
    endpoint: &str,
    draft_base: Option<&str>,
) -> Result<Option<String>> {
    let dir = config_dir();
    // Never reuse a credential for a different gateway, including a previously queued job.
    if let Some(saved) = read_settings(&dir, Some(vendor)) {
        let protocol = saved.protocol.unwrap_or_else(|| vendor.default_protocol());
        let stored = endpoint_for(vendor, protocol, saved.base_url.as_deref(), &saved.model)
            .map_err(format_endpoint_error)?;
        let same_base =
            draft_base
                .zip(saved.base_url.as_deref())
                .is_some_and(|(draft, previous)| {
                    !draft.is_empty()
                        && gateway_base(draft, protocol) == gateway_base(previous, protocol)
                });
        if !same_base
            && stored != endpoint
            && !(official(vendor, endpoint) && official(vendor, &stored))
        {
            return Err("gateway changed since preview".into());
        }
    } else if !official(vendor, endpoint) {
        return Ok(None);
    }
    Ok(stored_key_at(&dir, vendor).await.or_else(|| {
        if official(vendor, endpoint) {
            env_key(vendor)
        } else {
            None
        }
    }))
}

fn format_endpoint_error(err: ChatError) -> Box<dyn std::error::Error + Send + Sync> {
    match err {
        ChatError::InvalidChat => {
            "接口地址无效：远程地址必须使用 https://，http:// 仅支持本机 127.0.0.1 / localhost / ::1"
                .into()
        }
        ChatError::InvalidKey => "API Key 格式无效（不能包含空格或控制字符）".into(),
        ChatError::CredentialStore => "无法访问系统凭据管理器".into(),
        other => format!("provider: {other:?}").into(),
    }
}

pub async fn load_ai_config() -> AiConfigStatus {
    load_ai_config_at(&config_dir()).await
}

pub async fn load_ai_config_at(dir: &Path) -> AiConfigStatus {
    load_profile_at(dir, None).await
}

pub async fn load_image_config() -> AiConfigStatus {
    load_profile_at(&config_dir(), Some(Vendor::Images)).await
}

async fn load_profile_at(dir: &Path, selected: Option<Vendor>) -> AiConfigStatus {
    let stored = read_settings(dir, selected);
    let provider = selected
        .or_else(|| stored.as_ref().map(|s| s.provider))
        .unwrap_or_else(env_provider);
    let protocol = stored
        .as_ref()
        .and_then(|s| s.protocol)
        .unwrap_or_else(|| provider.default_protocol());
    let mut model = stored
        .as_ref()
        .map(|s| s.model.trim().to_owned())
        .unwrap_or_else(|| {
            if provider == Vendor::Images {
                env::var("GEWU_IMAGE_MODEL")
                    .unwrap_or_default()
                    .trim()
                    .to_owned()
            } else {
                env_model()
            }
        });
    let raw_base = stored
        .as_ref()
        .and_then(|s| s.base_url.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("");
    // A damaged profile must never silently redirect a gateway request to an official host.
    let endpoint = endpoint_for(provider, protocol, Some(raw_base), &model).unwrap_or_else(|_| {
        model.clear();
        String::new()
    });
    let from_store = stored_key_at(dir, provider).await.is_some();
    let from_env = official(provider, &endpoint) && env_key(provider).is_some();
    let (has_key, key_source) = if from_store {
        (true, "credential")
    } else if from_env {
        (true, "env")
    } else if is_loopback_http(&endpoint) {
        (true, "none")
    } else {
        (false, "none")
    };
    AiConfigStatus {
        provider,
        protocol,
        model,
        base_url: raw_base.to_owned(),
        endpoint,
        has_key,
        key_source: key_source.to_owned(),
    }
}

pub async fn save_ai_config(update: AiConfigUpdate) -> Result<AiConfigStatus> {
    save_ai_config_at(&config_dir(), update, true).await
}

pub async fn save_ai_config_at(
    dir: &Path,
    update: AiConfigUpdate,
    use_os_store: bool,
) -> Result<AiConfigStatus> {
    save_profile(dir, update, use_os_store, None, None).await
}

impl ModelCatalogs {
    pub async fn save(
        &self,
        update: AiConfigUpdate,
        ticket: Option<Uuid>,
        checked: Option<Vec<String>>,
    ) -> Result<AiConfigStatus> {
        save_profile(
            &config_dir(),
            update,
            true,
            ticket.map(|id| (self, id)),
            checked,
        )
        .await
    }
}

fn validate_choices(
    checked: Vec<String>,
    available: &[String],
    manual: Option<&str>,
) -> Result<Vec<String>> {
    let mut allowed: HashSet<_> = available.iter().map(String::as_str).chain(manual).collect();
    if checked.len() > 4096
        || checked.iter().any(|id| {
            id.trim().is_empty()
                || id.len() > 256
                || id.chars().any(char::is_control)
                || !allowed.remove(id.as_str())
        })
    {
        return Err("invalid model selection".into());
    }
    Ok(checked)
}

async fn save_profile(
    dir: &Path,
    update: AiConfigUpdate,
    use_os_store: bool,
    discovery: Option<(&ModelCatalogs, Uuid)>,
    checked: Option<Vec<String>>,
) -> Result<AiConfigStatus> {
    let model = update.model.trim().to_owned();
    let base_url = update
        .base_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    let protocol = update
        .protocol
        .unwrap_or_else(|| update.provider.default_protocol());
    let endpoint = endpoint_for(update.provider, protocol, base_url.as_deref(), &model)
        .map_err(format_endpoint_error)?;
    if model.len() > 256 || model.chars().any(char::is_control) {
        return Err("模型 ID 无效".into());
    }
    let previous = read_settings(dir, Some(update.provider));
    let previous_protocol = previous
        .as_ref()
        .and_then(|s| s.protocol)
        .unwrap_or_else(|| update.provider.default_protocol());
    let changed_gateway = previous
        .as_ref()
        .and_then(|s| s.base_url.as_deref())
        .map(|v| gateway_base(v, previous_protocol))
        != base_url.as_deref().map(|v| gateway_base(v, protocol));
    let entered = update
        .api_key
        .as_deref()
        .map(str::trim)
        .filter(|k| !k.is_empty());
    if changed_gateway
        && !update.clear_key
        && entered.is_none()
        && stored_key_at(dir, update.provider).await.is_some()
    {
        return Err("切换接口地址时请重新填写密钥或清除已保存的密钥".into());
    }

    let checked_models = if let Some((catalogs, id)) = discovery {
        if update.clear_key {
            return Err("cannot use a list while clearing its credential".into());
        }
        let key = match entered {
            Some(key) => Some(key.to_owned()),
            None if changed_gateway && is_loopback_http(&endpoint) => None,
            None => resolve_bound_key(update.provider, &endpoint, base_url.as_deref()).await?,
        };
        let scope =
            catalog::CatalogScope::new(update.provider, protocol, &endpoint, key.as_deref());
        let list = catalogs.get(id, &scope)?;
        validate_choices(
            checked.ok_or("select models before saving")?,
            &list.models,
            None,
        )?
    } else if update.clear_key {
        Vec::new()
    } else {
        let same_profile = !changed_gateway
            && previous_protocol == protocol
            && (entered.is_none()
                || stored_key_at(dir, update.provider).await.as_deref() == entered);
        let prior = previous.as_ref().filter(|_| same_profile);
        if let Some(checked) = checked {
            // A saved list can be pruned offline. A manually entered model can
            // also be explicitly included when a service has no /models route.
            let available = prior
                .map(|s| {
                    s.catalog
                        .as_ref()
                        .map_or(&s.checked_models, |c| &c.models)
                        .as_slice()
                })
                .unwrap_or_default();
            validate_choices(checked, available, Some(&model))?
        } else {
            prior.map(|s| s.checked_models.clone()).unwrap_or_default()
        }
    };
    if update.clear_key {
        #[cfg(windows)]
        if use_os_store {
            let keys = gewu_chat::DesktopKeys::windows().map_err(format_endpoint_error)?;
            keys.remove(update.provider)
                .await
                .map_err(format_endpoint_error)?;
        }
        #[cfg(not(windows))]
        {
            let _ = use_os_store;
            remove_secret_at(dir, update.provider)?;
        }
    } else if let Some(raw_key) = update.api_key {
        let key = raw_key.trim().to_owned();
        if !key.is_empty() {
            #[cfg(windows)]
            if use_os_store {
                let keys = gewu_chat::DesktopKeys::windows().map_err(format_endpoint_error)?;
                keys.save(update.provider, key)
                    .await
                    .map_err(format_endpoint_error)?;
            }
            #[cfg(not(windows))]
            {
                let _ = use_os_store;
                save_secret_at(dir, update.provider, key)?;
            }
        }
    }

    let settings = StoredSettings {
        provider: update.provider,
        protocol: Some(protocol),
        model,
        base_url,
        catalog: None,
        checked_models,
    };
    persist_profile(dir, settings).await
}

async fn persist_profile(dir: &Path, mut settings: StoredSettings) -> Result<AiConfigStatus> {
    if let Some(active) = read_settings(dir, None)
        && active.provider != settings.provider
        && !profile_path(dir, active.provider).exists()
    {
        write_atomic(
            &profile_path(dir, active.provider),
            &serde_json::to_vec_pretty(&active)?,
            false,
        )?;
    }
    write_atomic(
        &profile_path(dir, settings.provider),
        &serde_json::to_vec(&settings)?,
        false,
    )?;
    if settings.provider != Vendor::Images {
        // Keep frequent active-model reads small. Choices live only in the profile.
        settings.catalog = None;
        settings.checked_models.clear();
        write_atomic(
            &dir.join(SETTINGS_FILE),
            &serde_json::to_vec_pretty(&settings)?,
            false,
        )?;
    }
    Ok(load_profile_at(dir, Some(settings.provider)).await)
}

pub async fn switch_ai_model(choice: ModelSelection) -> Result<AiConfigStatus> {
    let dir = config_dir();
    let mut saved = read_settings(&dir, Some(choice.provider)).ok_or("unknown profile")?;
    let protocol = saved
        .protocol
        .unwrap_or_else(|| saved.provider.default_protocol());
    if saved.provider == Vendor::Images
        || !saved.checked_models.contains(&choice.model)
        || choice.protocol != saved.protocol
        || choice.base_url != saved.base_url
        || choice.model.trim().is_empty()
        || choice.model.len() > 256
        || choice.model.chars().any(char::is_control)
    {
        return Err("invalid model selection".into());
    }
    if saved.model != choice.model {
        saved.model = choice.model;
        if protocol == Protocol::Gemini {
            saved.base_url = saved
                .base_url
                .map(|base| gateway_base(&base, protocol).to_owned());
        }
    }
    let endpoint = endpoint_for(
        saved.provider,
        protocol,
        saved.base_url.as_deref(),
        &saved.model,
    )
    .map_err(format_endpoint_error)?;
    if !is_loopback_http(&endpoint)
        && resolve_bound_key(saved.provider, &endpoint, saved.base_url.as_deref())
            .await?
            .is_none()
    {
        return Err("credential required".into());
    }
    persist_profile(&dir, saved).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(not(windows))]
    #[tokio::test]
    async fn gemini_uses_a_separate_key_and_the_official_chat_endpoint() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let dir = tmp.path();
        save_secret_at(dir, Vendor::Openai, "test-other".into())?;
        save_secret_at(dir, Vendor::Sensenova, "test-dedicated".into())?;
        let update = |base_url| AiConfigUpdate {
            protocol: None,
            provider: Vendor::Gemini,
            model: "fixture".into(),
            api_key: Some("test-only".into()),
            clear_key: false,
            base_url,
        };
        assert!(
            save_ai_config_at(dir, update(Some("https://example.org/v1".into())), false)
                .await
                .is_err()
        );
        assert!(read_secret_at(dir, Vendor::Gemini).is_none());
        let status = save_ai_config_at(dir, update(None), false).await?;
        assert_eq!(status.endpoint, Vendor::Gemini.endpoint());
        assert_eq!(status.provider, Vendor::Gemini);
        assert!(status.has_key);
        assert!(!serde_json::to_string(&status)?.contains("test-only"));
        remove_secret_at(dir, Vendor::Openai)?;
        assert_eq!(
            read_secret_at(dir, Vendor::Gemini).as_deref(),
            Some("test-only")
        );
        remove_secret_at(dir, Vendor::Gemini)?;
        assert_eq!(
            read_secret_at(dir, Vendor::Sensenova).as_deref(),
            Some("test-dedicated")
        );
        remove_secret_at(dir, Vendor::Sensenova)?;
        assert!(!dir.join(SECRETS_FILE).exists());
        Ok(())
    }

    #[tokio::test]
    async fn saves_and_normalizes_custom_base_url_without_exposing_secrets() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let saved = save_ai_config_at(
            dir.path(),
            AiConfigUpdate {
                protocol: None,
                provider: Vendor::Openai,
                model: "qwen2.5:14b".into(),
                base_url: Some("http://127.0.0.1:11434/v1".into()),
                api_key: if cfg!(windows) {
                    None
                } else {
                    Some("sk-secret-test-value".into())
                },
                clear_key: false,
            },
            false,
        )
        .await?;
        assert_eq!(saved.provider, Vendor::Openai);
        assert_eq!(saved.model, "qwen2.5:14b");
        assert_eq!(saved.base_url, "http://127.0.0.1:11434/v1");
        assert_eq!(saved.endpoint, "http://127.0.0.1:11434/v1/chat/completions");
        let serialized = serde_json::to_string(&saved)?;
        assert!(!serialized.contains("sk-secret-test-value"));
        let settings_text = fs::read_to_string(dir.path().join(SETTINGS_FILE))?;
        assert!(!settings_text.contains("sk-secret-test-value"));

        #[cfg(not(windows))]
        {
            assert!(saved.has_key);
            assert_eq!(saved.key_source, "credential");
            let cleared = save_ai_config_at(
                dir.path(),
                AiConfigUpdate {
                    protocol: None,
                    provider: Vendor::Openai,
                    model: "qwen2.5:14b".into(),
                    base_url: Some("http://127.0.0.1:11434/v1".into()),
                    api_key: None,
                    clear_key: true,
                },
                false,
            )
            .await?;
            assert!(cleared.has_key); // loopback HTTP works without a key
            assert_eq!(cleared.key_source, "none");
        }
        Ok(())
    }

    #[tokio::test]
    async fn rejects_insecure_remote_endpoint() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let err = save_ai_config_at(
            dir.path(),
            AiConfigUpdate {
                protocol: None,
                provider: Vendor::Deepseek,
                model: "deepseek-chat".into(),
                base_url: Some("http://remote.example.com/v1".into()),
                api_key: None,
                clear_key: false,
            },
            false,
        )
        .await;
        assert!(err.is_err());
        assert!(!dir.path().join(SETTINGS_FILE).exists());
        Ok(())
    }
}
