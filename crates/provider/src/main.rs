#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    gewu_chat::server::run().await
}
