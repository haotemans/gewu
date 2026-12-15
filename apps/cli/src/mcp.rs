//! Notebook-scoped MCP server, newline-delimited JSON-RPC over stdio.
use gewu_engine::{Engine, Query, Result, Uuid};
use serde_json::{Value, json};
use std::io::{self, BufRead, Read, Write};

fn call(engine: &Engine, book: Uuid, args: &Value) -> Result<Value> {
    let input = &args["arguments"];
    let parent = engine.query(Query::Get {
        id: book,
        version: None,
    })?;
    if parent["archived"] != false || parent["content"]["kind"] != "book" {
        return Err("inactive scope".into());
    }
    match args["name"].as_str() {
        Some("search") => engine.query(Query::Search {
            book: Some(book),
            text: input["text"].as_str().ok_or("expected text")?.into(),
            archived: false,
            after: None,
        }),
        Some("read_note") => {
            let id = input["id"].as_str().ok_or("expected UUID")?.parse()?;
            let d = engine.find_note(id)?.ok_or("not found")?;
            if d.book != book || d.archived {
                return Err("outside scope".into());
            }
            Ok(json!(d))
        }
        Some("schedule") => engine.query(Query::Schedule { book: Some(book) }),
        _ => Err("unknown tool".into()),
    }
}
fn tool(name: &str, description: &str, fields: Value, required: Value) -> Value {
    json!({"name":name,"description":description,"inputSchema":{"type":"object","properties":fields,"required":required,"additionalProperties":false},"annotations":{"readOnlyHint":true}})
}
pub fn serve(engine: &Engine, book: Uuid) -> Result<()> {
    let mut input = io::stdin().lock();
    let mut out = io::stdout().lock();
    let mut ready = false;
    loop {
        let mut line = Vec::new();
        if (&mut input)
            .take(1024 * 1024 + 1)
            .read_until(b'\n', &mut line)?
            == 0
        {
            break;
        }
        if line.len() > 1024 * 1024 {
            return Err("MCP request too large".into());
        }
        let Ok(req) = serde_json::from_slice::<Value>(&line) else {
            writeln!(
                out,
                "{}",
                json!({"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"Parse error"}})
            )?;
            out.flush()?;
            continue;
        };
        if req.get("id").is_none() {
            continue;
        }
        let mut answer = json!({"jsonrpc":"2.0","id":req["id"]});
        let result = match req["method"].as_str() {
            Some("initialize") => {
                ready = true;
                Some(
                    json!({"protocolVersion":"2025-06-18","capabilities":{"tools":{"listChanged":false}},"serverInfo":{"name":"gewu","version":env!("CARGO_PKG_VERSION")}}),
                )
            }
            Some("ping") => Some(json!({})),
            Some("tools/list") if ready => Some(json!({"tools":[
                tool("search","Search this notebook",json!({"text":{"type":"string"}}),json!(["text"])),
                tool("read_note","Read active Markdown in this notebook",json!({"id":{"type":"string"}}),json!(["id"])),
                tool("schedule","List current learning steps",json!({}),json!([]))
            ]})),
            Some("tools/call") if ready => {
                let response = call(engine, book, &req["params"]);
                let ok = response.is_ok();
                let text = response
                    .map(|v| v.to_string())
                    .unwrap_or_else(|_| "Tool unavailable or outside granted scope".into());
                Some(json!({"content":[{"type":"text","text":text}],"isError":!ok}))
            }
            _ => None,
        };
        if let Some(result) = result {
            answer["result"] = result
        } else {
            answer["error"] = json!({"code":-32601,"message":"Method unavailable"})
        }
        writeln!(out, "{answer}")?;
        out.flush()?;
    }
    Ok(())
}
