//! The CLI's top-level error reporting must never debug-print a password.
#![cfg(all(unix, feature = "backup"))]

use gewu_engine::Result;
use std::{ffi::OsString, fs, os::unix::ffi::OsStringExt, process::Command};

#[test]
fn non_utf8_password_is_never_rendered_by_backup_commands() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let sandbox = dir.path();
    let missing_archive = sandbox.join("missing.gewu");
    let target = sandbox.join("must-not-create.sqlite");
    let mut preview = Command::new(env!("CARGO_BIN_EXE_gewu-engine"));
    preview.arg(&missing_archive).args([
        "restore-preview",
        "full",
        "26d44baf-3607-49ce-829d-ff0ab7574826",
    ]);
    let mut restore = Command::new(env!("CARGO_BIN_EXE_gewu-engine"));
    restore.arg(&target).arg("restore").arg(&missing_archive);

    // If propagated, VarError::NotUnicode's Debug prints the printable
    // sentinel and an escaped non-UTF-8 byte. Assert the exact safe stderr.
    let sentinel = b"wholly-synthetic-private\xffsentinel-for-cli";
    for mut cmd in [preview, restore] {
        let out = cmd
            .env(
                "GEWU_BACKUP_PASSWORD",
                OsString::from_vec(sentinel.to_vec()),
            )
            .output()?;
        assert!(!out.status.success());
        assert!(out.stdout.is_empty());
        assert!(
            !out.stderr
                .windows(sentinel.len())
                .any(|bytes| bytes == sentinel),
            "raw password leaked"
        );
        assert_eq!(
            String::from_utf8(out.stderr)?.trim(),
            "Error: \"GEWU_BACKUP_PASSWORD must be valid UTF-8\""
        );
    }
    assert!(fs::read_dir(sandbox)?.next().is_none());
    Ok(())
}
