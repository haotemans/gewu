//! Cancellation for provider I/O, even when the upstream connection is silent.
use std::{future::Future, time::Duration};

/// Run a request (or a whole batch) only while the host still owns it. Dropping
/// the future stops waiting locally; it cannot undo a charge or recall sent data.
/// No background task is spawned, so dropping this wrapper also stops polling.
pub async fn run<T, E>(
    requests: impl Future<Output = T>,
    mut check: impl FnMut() -> Result<(), E>,
) -> Result<T, E> {
    tokio::pin!(requests);
    loop {
        check()?;
        tokio::select! {
            biased;
            _ = tokio::time::sleep(Duration::from_millis(250)) => {}
            output = &mut requests => return Ok(output),
        }
    }
}
