#!/bin/sh
# Linux development checks. Requires Rust, a C compiler, Python 3 and Poppler.
set -eu
cd "$(dirname "$0")/../backend"
cargo fmt --all -- --check
cargo test --locked --workspace
cargo test --locked --workspace --all-features
cargo build --locked -p gewu-progress --features sync --bin gewu-progress
cargo build --locked -p gewu-progress --features server --bin gewu-progress-server
deps=$(cargo tree --locked -p gewu-progress -e normal --prefix none)
if printf '%s\n' "$deps" | grep -E '^(reqwest|axum|tokio|gewu-chat) '; then
    echo 'Unexpected networking dependency in offline progress build' >&2
    exit 1
fi
cargo build --locked -p gewu-core --bin gewu-citation
python3 ../scripts/test_pdf_citation.py "${CARGO_TARGET_DIR:-target}/debug/gewu-citation"
cargo build --locked --workspace --all-features
for component in sync ai backup server; do
    cargo check --locked -p gewu-engine --features "$component"
done
deps=$(cargo tree --locked -p gewu-engine -e normal --prefix none)
if printf '%s\n' "$deps" | grep -E '^(reqwest|axum|tokio|gewu-chat|zstd|argon2) '; then
    echo 'Optional feature leaked into offline workspace build' >&2
    exit 1
fi
python3 ../scripts/test_engine.py "${CARGO_TARGET_DIR:-target}/debug"
