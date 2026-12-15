pub type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;
use reqwest::{Client, Url};
use serde_json::Value;
use std::time::Duration;

pub async fn post(
    client: &Client,
    url: &Url,
    path: &str,
    token: &str,
    body: Value,
) -> Result<Value> {
    let res = client
        .post(url.join(path)?)
        .bearer_auth(token)
        .json(&body)
        .send()
        .await?;
    if !res.status().is_success() {
        return Err(format!("workspace HTTP {}", res.status()).into());
    }
    Ok(res.json().await?)
}
pub fn connect(server: &str, token: &str) -> Result<(Client, Url)> {
    let url = Url::parse(server)?;
    if !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || url.path() != "/"
        || token.len() != 64
        || !(url.scheme() == "https"
            || (url.scheme() == "http" && matches!(url.host_str(), Some("127.0.0.1" | "[::1]"))))
    {
        return Err("invalid server origin or credential".into());
    }

    let client = Client::builder()
        .timeout(Duration::from_secs(30))
        .redirect(reqwest::redirect::Policy::none())
        .build()?;
    Ok((client, url))
}
