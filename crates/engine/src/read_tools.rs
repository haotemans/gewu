//! The host, not the model, selects the notebook and the allowed operations.
//! This catalogue deliberately has no generic Query, Command, path or URL tool.
use super::{Engine, Query, Result, Uuid, active_book};
use serde_json::{Value, json};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

#[derive(Clone, Copy)]
enum Operation {
    Schedule,
    Note,
    Search,
    Passage,
}
struct Tool {
    name: &'static str,
    description: &'static str,
    operation: Operation,
}

const TOOLS: &[Tool] = &[
    Tool {
        name: "search",
        description: "Search this notebook",
        operation: Operation::Search,
    },
    Tool {
        name: "read_note",
        description: "Read active Markdown in this notebook",
        operation: Operation::Note,
    },
    Tool {
        name: "schedule",
        description: "List current learning steps",
        operation: Operation::Schedule,
    },
    Tool {
        name: "passage_hits",
        description: "Find literal excerpts in active notes and indexed documents, with revision, part, UTF-8 offsets and hash",
        operation: Operation::Passage,
    },
];

impl Tool {
    fn descriptor(&self) -> Value {
        let (properties, required) = match self.operation {
            Operation::Schedule => (json!({}), json!([])),
            Operation::Note => (
                json!({"id":{"type":"string","format":"uuid"}}),
                json!(["id"]),
            ),
            Operation::Search => (json!({"text":{"type":"string"}}), json!(["text"])),
            Operation::Passage => (
                json!({"text":{"type":"string","minLength":1,"maxLength":256}}),
                json!(["text"]),
            ),
        };
        json!({"name":self.name,"description":self.description,
               "inputSchema":{"type":"object","properties":properties,"required":required,"additionalProperties":false},
               "annotations":{"readOnlyHint":true,"destructiveHint":false,"openWorldHint":false}})
    }

    fn run(&self, engine: &Engine, book: Uuid, params: &Value) -> Result<Value> {
        let empty = json!({});
        let args = params
            .get("arguments")
            .unwrap_or(&empty)
            .as_object()
            .ok_or("expected object")?;
        // Enforce additionalProperties:false in dispatch, not just in tools/list.
        if args.len() != usize::from(!matches!(self.operation, Operation::Schedule)) {
            return Err("invalid tool arguments".into());
        }
        let string = |key: &str| {
            args.get(key)
                .and_then(Value::as_str)
                .ok_or("expected string")
        };
        // The active check and the result must come from the same WAL snapshot.
        let tx = engine.db.unchecked_transaction()?;
        active_book(&tx, book)?;
        let result = match self.operation {
            Operation::Search => engine.query(Query::Search {
                book: Some(book),
                text: string("text")?.into(),
                archived: false,
                after: None,
            })?,
            Operation::Note => {
                let id: Uuid = string("id")?.parse()?;
                // Check the current head before loading another notebook's body.
                if !tx
                    .prepare_cached("SELECT 1 FROM heads WHERE id=? AND book=? AND NOT archived")?
                    .exists([id.to_string(), book.to_string()])?
                {
                    return Err("outside scope".into());
                }
                let note = engine
                    .find_note(id)?
                    .filter(|d| d.book == book && !d.archived)
                    .ok_or("outside scope")?;
                json!(note)
            }
            Operation::Schedule => engine.query(Query::Schedule { book: Some(book) })?,
            Operation::Passage => engine.query(Query::PassageHits {
                book,
                text: string("text")?.into(),
                after: None,
            })?,
        };
        tx.commit()?;
        Ok(result)
    }
}

/// A process-local grant. Restart the host to change its tool policy.
pub struct ReadTools {
    book: Uuid,
    granted: Vec<&'static Tool>,
}

impl ReadTools {
    /// Parse the trusted host's exact allowlist. Unknown, duplicate or empty entries fail closed.
    pub fn new(book: Uuid, allow: &str) -> Result<Self> {
        let mut granted: Vec<&Tool> = vec![];
        for name in allow.split(',') {
            let tool = TOOLS
                .iter()
                .find(|t| t.name == name)
                .ok_or("unsupported tool grant")?;
            if granted.iter().any(|t| t.name == name) {
                return Err("duplicate tool grant".into());
            }
            granted.push(tool);
        }
        Ok(Self { book, granted })
    }

    pub fn list(&self) -> Vec<Value> {
        self.granted.iter().map(|t| t.descriptor()).collect()
    }

    /// The audit sink receives only host-generated IDs and fixed catalogue labels.
    /// No request IDs, untrusted tool names, arguments, results or internal errors.
    pub fn call(
        &self,
        engine: &Engine,
        params: &Value,
        audit: impl FnOnce(Value) -> Result<()>,
    ) -> Result<Value> {
        let start = Instant::now();
        let tool = self.granted.iter().find(|t| params["name"] == t.name);
        let result = match tool {
            Some(tool) => tool.run(engine, self.book, params),
            None => Err("not granted".into()),
        };
        audit(json!({
            "event":"gewu.read_tool.v1","id":Uuid::new_v4(),"book":self.book,
            "timestamp_ms":SystemTime::now().duration_since(UNIX_EPOCH).ok().map(|d| d.as_millis()),
            "tool":tool.map(|t| t.name),"ok":result.is_ok(),"elapsed_ms":start.elapsed().as_millis()
        }))?;
        result.map_err(|_| "Tool unavailable or outside granted scope".into())
    }
}
