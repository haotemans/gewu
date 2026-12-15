//! Network requests only from explicit local commands. No implicit indexing uploads.
use gewu_engine::{Command, Context, Engine, Query, Request, Result, Selection, Uuid};
use reqwest::{Client, Url};
use serde_json::{Value, json};
fn client() -> Result<Client> {
    Ok(Client::builder()
        .user_agent("GEWU/0.1 scholarly-workspace")
        .timeout(std::time::Duration::from_secs(30))
        .redirect(reqwest::redirect::Policy::none())
        .build()?)
}
fn works(term: &str) -> Result<Url> {
    let mut url = Url::parse("https://api.crossref.org/works")?;
    let term = term.trim().trim_start_matches("https://doi.org/");
    if term.is_empty() || term.len() > 1024 {
        return Err("invalid search term".into());
    }
    if term.starts_with("10.") && term.contains('/') {
        url.path_segments_mut()
            .map_err(|_| "invalid endpoint")?
            .push(term);
    } else {
        url.query_pairs_mut()
            .append_pair("query.bibliographic", term)
            .append_pair("rows", "10");
    }
    Ok(url)
}
pub async fn crossref(term: &str) -> Result<Value> {
    let res: Value = client()?
        .get(works(term)?)
        .send()
        .await
        .map_err(|_| "Crossref request failed")?
        .error_for_status()
        .map_err(|_| "Crossref rejected query")?
        .json()
        .await?;
    if res["status"] != "ok" {
        return Err("unexpected Crossref result".into());
    }
    Ok(res["message"].clone())
}
async fn embedding(model: &str, input: &str) -> Result<Vec<f64>> {
    if input.trim().is_empty() || model.trim().is_empty() {
        return Err("select text and an embedding model".into());
    }
    let res: Value = client()?
        .post("https://api.openai.com/v1/embeddings")
        .bearer_auth(std::env::var("OPENAI_API_KEY")?)
        .json(&json!({"model":model,"input":input}))
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    Ok(serde_json::from_value(res["data"][0]["embedding"].clone())?)
}
pub async fn vectorize(
    e: &mut Engine,
    book: Uuid,
    item: Selection,
    model: String,
) -> Result<Value> {
    let ctx = Context {
        sources: vec![item.clone()],
        ..Default::default()
    };
    let preview = e.query(Query::Context {
        book,
        context: ctx.clone(),
    })?;
    let vector = embedding(
        &model,
        preview["evidence"]["sources"][0]["text"]
            .as_str()
            .ok_or("no source")?,
    )
    .await?;
    if e.query(Query::Context { book, context: ctx })? != preview {
        return Err("source changed during embedding".into());
    }
    e.run(Request {
        request: Uuid::new_v4(),
        command: Command::Embed {
            item,
            model,
            vector,
        },
    })
}
pub async fn similar(e: &Engine, book: Uuid, model: String, text: String) -> Result<Value> {
    let vector = embedding(&model, &text).await?;
    e.query(Query::Rank {
        book: Some(book),
        model,
        text,
        vector,
    })
}

#[test]
fn fixed_origin_and_escaped_parameters() {
    let url = works("https://doi.org/10.1234/foo?bar#baz").unwrap();
    assert_eq!(url.host_str(), Some("api.crossref.org"));
    assert!(url.query().is_none() && url.fragment().is_none());
    let query = works("中文 &rows=99").unwrap();
    assert_eq!(query.query_pairs().count(), 2);
    assert!(works("").is_err());
}
