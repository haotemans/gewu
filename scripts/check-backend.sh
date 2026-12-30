#!/bin/sh
# Linux development checks. Requires Rust, a C compiler, Python 3 and Poppler.
set -eu
cd "$(dirname "$0")/.."
cargo fmt --all -- --check
python3 scripts/check-boundaries.py
cargo test --locked -p gewu-engine --lib --tests
cargo build --locked -p gewu-cli
cargo test --locked --workspace
cargo test --locked --workspace --all-features
cargo build --locked -p gewu-progress --features sync --bin gewu-progress
cargo build --locked -p gewu-progress --features server --bin gewu-progress-server
cargo build --locked -p gewu-core --bin gewu-citation
python3 scripts/test_pdf_citation.py "${CARGO_TARGET_DIR:-target}/debug/gewu-citation"
python3 -B scripts/test_reader.py "${CARGO_TARGET_DIR:-target}/debug/gewu-engine"
cargo build --locked --workspace --all-features
for component in sync ai backup server mcp media scholar; do
    cargo check --locked -p gewu-cli --features "$component"
done
python3 scripts/test_engine.py "${CARGO_TARGET_DIR:-target}/debug"
python3 scripts/test_product.py "${CARGO_TARGET_DIR:-target}/debug/gewu-engine"
python3 -B scripts/test_workbench_citations.py "${CARGO_TARGET_DIR:-target}/debug/gewu-workbench" "${CARGO_TARGET_DIR:-target}/debug/gewu-engine"
python3 -B scripts/test_workbench_pdf_tools.py "${CARGO_TARGET_DIR:-target}/debug/gewu-workbench" "${CARGO_TARGET_DIR:-target}/debug/gewu-engine"
python3 -B scripts/test_workbench_recovery.py "${CARGO_TARGET_DIR:-target}/debug/gewu-workbench" "${CARGO_TARGET_DIR:-target}/debug/gewu-engine"
python3 -B scripts/test_workbench_recovery_scope.py "${CARGO_TARGET_DIR:-target}/debug/gewu-workbench" "${CARGO_TARGET_DIR:-target}/debug/gewu-engine"
python3 -B scripts/test_workbench_layout.py "${CARGO_TARGET_DIR:-target}/debug/gewu-workbench" "${CARGO_TARGET_DIR:-target}/debug/gewu-engine" --backup
python3 -B scripts/test_learning_path.py "${CARGO_TARGET_DIR:-target}/debug/gewu-engine" "${CARGO_TARGET_DIR:-target}/debug/gewu-workbench"
python3 -B scripts/test_learning_adjustment.py "${CARGO_TARGET_DIR:-target}/debug/gewu-engine"
python3 -B scripts/test_workbench_learning_adjustment.py "${CARGO_TARGET_DIR:-target}/debug/gewu-workbench" "${CARGO_TARGET_DIR:-target}/debug/gewu-engine"

python3 -B scripts/test_agent_review.py "${CARGO_TARGET_DIR:-target}/debug/gewu-engine"
python3 -B scripts/test_research_publication.py "${CARGO_TARGET_DIR:-target}/debug/gewu-engine" "${CARGO_TARGET_DIR:-target}/debug/gewu-progress" "${CARGO_TARGET_DIR:-target}/debug/gewu-workbench"
python3 -B scripts/test_workbench_outbound.py "${CARGO_TARGET_DIR:-target}/debug/gewu-workbench"
python3 -B scripts/test_model_interfaces.py "${CARGO_TARGET_DIR:-target}/debug/gewu-workbench"
python3 -B scripts/test_model_diagnostics.py "${CARGO_TARGET_DIR:-target}/debug/gewu-workbench"
python3 -B scripts/test_desktop_shutdown.py "${CARGO_TARGET_DIR:-target}/debug/gewu-workbench"
python3 -B scripts/test_reading_guide.py "${CARGO_TARGET_DIR:-target}/debug/gewu-workbench"
python3 -B scripts/test_reader_agent.py "${CARGO_TARGET_DIR:-target}/debug/gewu-workbench"
python3 -B scripts/test_study_pack.py "${CARGO_TARGET_DIR:-target}/debug/gewu-workbench"
python3 -B scripts/test_office_reader.py "${CARGO_TARGET_DIR:-target}/debug/gewu-workbench"
python3 -B scripts/test_passage_hits.py "${CARGO_TARGET_DIR:-target}/debug/gewu-engine"

python3 -B scripts/test_review_continuation.py "${CARGO_TARGET_DIR:-target}/debug"
python3 -B scripts/test_math_experiments.py "${CARGO_TARGET_DIR:-target}/debug/gewu-engine" "${CARGO_TARGET_DIR:-target}/debug/gewu-workbench"
python3 -B scripts/test_components.py
