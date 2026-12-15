//! Read one Chat request from stdin and stream its answer without a Gewu server.
use futures_util::StreamExt;
use gewu_chat::{Chat, ChatClient, ChatEvent};
use std::io::{self, Write};

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let request: Chat = serde_json::from_reader(io::stdin())?;
    #[cfg(windows)]
    let client = if std::env::args().nth(1).as_deref() == Some("--env") {
        ChatClient::from_env()?
    } else {
        let keys = gewu_chat::DesktopKeys::windows().map_err(|e| format!("{e:?}"))?;
        ChatClient::from_desktop_keys(keys)?
    };
    #[cfg(not(windows))]
    let client = ChatClient::from_env()?;
    let stream = client.chat(request).await.map_err(|e| format!("{e:?}"))?;
    futures_util::pin_mut!(stream);
    while let Some(event) = stream.next().await {
        match event {
            ChatEvent::Delta(text) => {
                print!("{text}");
                io::stdout().flush()?;
            }
            ChatEvent::Done(reason) if reason == "stop" => {
                println!();
                return Ok(());
            }
            ChatEvent::Done(reason) => return Err(format!("Generation ended: {reason}").into()),
            ChatEvent::Incomplete => break,
        }
    }
    Err("Incomplete response".into())
}
