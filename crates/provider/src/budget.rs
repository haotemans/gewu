//! A process policy, never a limit supplied by an untrusted chat request.
//! Count the UTF-8 wire representation, including nested JSON escaping, not tokens.
use super::{Chat, ChatError, Message, Protocol, Role, Vendor};
use serde::Serialize;
use serde_json::{Value, json};
use std::{env, io};

pub const MAX_REQUEST_BYTES: usize = 1024 * 1024;

fn limit(value: Result<String, env::VarError>) -> Result<usize, ChatError> {
    match value {
        Err(env::VarError::NotPresent) => Ok(MAX_REQUEST_BYTES),
        Ok(s) if s.bytes().all(|b| b.is_ascii_digit()) => s
            .parse::<usize>()
            .ok()
            .filter(|n| (1..=MAX_REQUEST_BYTES).contains(n))
            .ok_or(ChatError::InvalidBudget),
        _ => Err(ChatError::InvalidBudget),
    }
}

/// Already serialized and checked. Never log this body: it contains user text.
pub struct CheckedRequest {
    pub(super) bytes: Vec<u8>,
    limit: usize,
}

impl CheckedRequest {
    pub(super) fn json(value: &Value) -> Result<Self, ChatError> {
        let mut request = Self {
            bytes: vec![],
            limit: limit(env::var("GEWU_MAX_REQUEST_BYTES"))?,
        };
        serde_json::to_writer(&mut request, value).map_err(|_| ChatError::RequestTooLarge)?;
        Ok(request)
    }

    pub fn bytes(&self) -> &[u8] {
        &self.bytes
    }

    pub fn limit(&self) -> usize {
        self.limit
    }
}

// Stop encoding on the first oversized chunk rather than buffering an
// arbitrarily large second copy of an escaped document.
impl io::Write for CheckedRequest {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        if buf.len() > self.limit - self.bytes.len() {
            return Err(io::ErrorKind::InvalidData.into());
        }
        self.bytes.extend_from_slice(buf);
        Ok(buf.len())
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

#[derive(Serialize)]
struct Body<'a> {
    model: &'a str,
    messages: &'a [Message],
    stream: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    response_format: Option<&'a super::ResponseFormat>,
}

impl Chat {
    fn body_ref(&self) -> Body<'_> {
        Body {
            model: &self.model,
            messages: &self.messages,
            stream: true,
            response_format: self.response_format.as_ref(),
        }
    }

    /// JSON view for callers that inspect the message contents.
    pub fn body(&self) -> serde_json::Value {
        serde_json::json!(self.body_ref())
    }

    pub fn checked_request(&self) -> Result<CheckedRequest, ChatError> {
        self.checked_request_for(self.provider.endpoint())
    }

    pub fn checked_request_for(&self, endpoint: &str) -> Result<CheckedRequest, ChatError> {
        let protocol = Protocol::for_endpoint(endpoint);
        let limit = limit(env::var("GEWU_MAX_REQUEST_BYTES"))?;
        if protocol == Protocol::Chat {
            return self.encode(limit);
        }
        self.validate()?;
        if self.model.len() > limit
            || self.messages.iter().map(|m| m.content.len()).sum::<usize>() > limit
        {
            return Err(ChatError::RequestTooLarge);
        }
        let mut request = CheckedRequest {
            bytes: vec![],
            limit,
        };
        let body = self.native_body(protocol)?;
        serde_json::to_writer(&mut request, &body).map_err(|_| ChatError::RequestTooLarge)?;
        Ok(request)
    }

    pub(super) fn native_body(&self, protocol: Protocol) -> Result<Value, ChatError> {
        let system = self
            .messages
            .iter()
            .filter(|m| matches!(m.role, Role::System))
            .map(|m| m.content.as_str())
            .collect::<Vec<_>>()
            .join("\n\n");
        let turns = self
            .messages
            .iter()
            .filter(|m| !matches!(m.role, Role::System))
            .collect::<Vec<_>>();
        if turns.is_empty() {
            return Err(ChatError::InvalidChat);
        }
        let schema = self.response_format.as_ref().map(|f| &f.json_schema);
        let mut body = match protocol {
            Protocol::Responses => {
                let mut b = json!({"model":self.model, "input":turns, "store":false});
                if let Some(s) = schema {
                    b["text"] = json!({"format":{"type":"json_schema", "name":s.name, "strict":s.strict, "schema":s.schema}});
                }
                b
            }
            Protocol::Anthropic => {
                let mut b = json!({"model":self.model, "messages":turns, "max_tokens":8192});
                if let Some(s) = schema {
                    b["output_config"] = json!({"format":{"type":"json_schema","schema":s.schema}});
                }
                b
            }
            Protocol::Gemini => {
                let contents = turns
                    .into_iter()
                    .map(|m| {
                        let role = if matches!(m.role, Role::Assistant) {
                            "model"
                        } else {
                            "user"
                        };
                        json!({"role":role, "parts":[{"text":m.content}]})
                    })
                    .collect::<Vec<_>>();
                let mut b = json!({"contents":contents});
                if let Some(s) = schema {
                    b["generationConfig"] = json!({"responseMimeType":"application/json", "responseJsonSchema":s.schema});
                }
                b
            }
            _ => return Err(ChatError::InvalidChat),
        };
        if !system.is_empty() {
            match protocol {
                Protocol::Responses => body["instructions"] = json!(system),
                Protocol::Anthropic => body["system"] = json!(system),
                Protocol::Gemini => body["systemInstruction"] = json!({"parts":[{"text":system}]}),
                _ => return Err(ChatError::InvalidChat),
            }
        }
        Ok(body)
    }

    fn validate(&self) -> Result<(), ChatError> {
        if self.provider == Vendor::Images {
            return Err(ChatError::InvalidChat);
        }
        if self.model.trim().is_empty()
            || self.messages.is_empty()
            || self.messages.iter().any(|m| m.content.trim().is_empty())
        {
            return Err(ChatError::InvalidChat);
        }
        Ok(())
    }

    fn encode(&self, limit: usize) -> Result<CheckedRequest, ChatError> {
        self.validate()?;
        let mut request = CheckedRequest {
            bytes: vec![],
            limit,
        };
        // Include the optional format in the same bounded encoding.
        serde_json::to_writer(&mut request, &self.body_ref())
            .map_err(|_| ChatError::RequestTooLarge)?;
        Ok(request)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Role, Vendor};

    #[test]
    fn missing_limit_uses_ceiling_but_invalid_config_never_disables_it() {
        assert_eq!(limit(Err(env::VarError::NotPresent)), Ok(MAX_REQUEST_BYTES));
        assert_eq!(limit(Ok("1024".into())), Ok(1024));
        for raw in [
            "",
            "0",
            "-2",
            "1048577",
            "64k",
            " 1",
            "+1",
            "18446744073709551616",
        ] {
            assert_eq!(limit(Ok(raw.into())), Err(ChatError::InvalidBudget));
        }
    }

    #[test]
    fn json_bytes_include_escaping_and_allow_the_exact_boundary() {
        let mut request = Chat {
            provider: Vendor::Deepseek,
            response_format: None,
            model: "测试".into(),
            messages: vec![Message {
                role: Role::User,
                content: "格物\n\"\\📝".into(),
            }],
        };
        let expected = request.body();
        let len = serde_json::to_vec(&expected).unwrap().len();
        let checked = request.encode(len).unwrap();
        assert_eq!(checked.bytes().len(), len);
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(checked.bytes()).unwrap(),
            expected
        );
        assert!(matches!(
            request.encode(len - 1),
            Err(ChatError::RequestTooLarge)
        ));
        assert!(expected.get("response_format").is_none());
        request.response_format = Some(crate::ResponseFormat::strict(
            "test",
            serde_json::json!({"type":"object"}),
        ));
        assert!(matches!(
            request.encode(len),
            Err(ChatError::RequestTooLarge)
        ));
        let checked = request.encode(MAX_REQUEST_BYTES).unwrap();
        let actual: serde_json::Value = serde_json::from_slice(checked.bytes()).unwrap();
        assert_eq!(actual, request.body());
        assert_eq!(actual["response_format"]["json_schema"]["strict"], true);
        assert_eq!(actual["response_format"]["type"], "json_schema");
    }

    #[test]
    fn bridge_rejects_caller_supplied_formats() {
        let mut input = serde_json::json!({
            "provider":"openai","model":"test",
            "messages":[{"role":"user","content":"test"}]
        });
        assert!(serde_json::from_value::<Chat>(input.clone()).is_ok());
        input["response_format"] = serde_json::json!({"type":"json_schema"});
        assert!(serde_json::from_value::<Chat>(input).is_err());
    }
}
