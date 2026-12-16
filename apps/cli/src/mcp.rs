//! Notebook-scoped MCP server, newline-delimited JSON-RPC over stdio.
use gewu_engine::{Engine, Result, Uuid, read_tools::ReadTools};
use serde_json::{Value, json};
use std::io::{self, BufRead, Read, Write};

fn audit(event: Value) -> Result<()> {
    writeln!(io::stderr().lock(), "{event}")?;
    Ok(())
}

pub fn once(engine: &Engine, book: Uuid, allow: &str) -> Result<Value> {
    let tools = ReadTools::new(book, allow)?;
    let mut input = vec![];
    io::stdin()
        .lock()
        .take(1024 * 1024 + 1)
        .read_to_end(&mut input)?;
    if input.len() > 1024 * 1024 {
        return Err("MCP request too large".into());
    }
    let args = serde_json::from_slice(&input).map_err(|_| "invalid tool request")?;
    tools.call(engine, &args, audit)
}

pub fn serve(engine: &Engine, book: Uuid, allow: &str) -> Result<()> {
    let tools = ReadTools::new(book, allow)?;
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
            Some("tools/list") if ready => Some(json!({"tools":tools.list()})),
            Some("tools/call") if ready => {
                let response = tools.call(engine, &req["params"], audit);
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
