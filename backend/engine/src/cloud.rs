//! Explicit local CLI entry points only. No shell, user-provided executable, or remote execution.
use gewu_engine::{Engine, Result, Uuid, backup};
use std::{
    path::Path,
    process::{Command, Stdio},
};

fn cli(provider: &str) -> Result<Command> {
    let name = match provider {
        "quark" => "quarkclouddrive",
        "baidu" => "bdpan",
        "google" => "gwscli",
        "lark" => "lark-cli",
        _ => return Err("unknown provider".into()),
    };
    // Resolve the executable before changing into the temporary directory.
    let path = std::env::var_os("PATH").ok_or("PATH missing")?;
    let bin = std::env::split_paths(&path)
        .filter(|p| p.is_absolute())
        .map(|p| p.join(format!("{name}{}", std::env::consts::EXE_SUFFIX)))
        .find(|p| p.is_file())
        .ok_or("install the official CLI first")?;
    let mut c = Command::new(bin);
    c.stdin(Stdio::null());
    for k in [
        "GEWU_BACKUP_PASSWORD",
        "GEWU_WORKSPACE_TOKEN",
        "GEWU_PROGRESS_TOKEN",
        "GEWU_API_TOKEN",
        "OPENAI_API_KEY",
        "DEEPSEEK_API_KEY",
        "GEWU_DEVICES",
    ] {
        c.env_remove(k);
    }
    Ok(c)
}
fn remote_id(value: &str) -> Result<()> {
    if value.is_empty()
        || value.len() > 512
        || value.starts_with(['-', '.'])
        || !value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_-.".contains(&b))
    {
        return Err("expected an opaque file ID or backup filename".into());
    }
    Ok(())
}
pub fn push(e: &Engine, provider: &str, password: &str) -> Result<()> {
    let mut c = cli(provider)?;
    let root = tempfile::tempdir()?;
    let name = format!("gewu-{}.gewu", Uuid::new_v4());
    let local = format!("./{name}");
    e.backup(root.path().join(&name), password)?;
    c.current_dir(root.path());
    match provider {
        "quark" => c.args(["upload", &local]),
        "baidu" => c.args(["upload", &local, &name, "--json"]),
        "google" => c.args([
            "drive",
            "create_file",
            "--filePath",
            &local,
            "--title",
            &name,
        ]),
        "lark" => c.args(["drive", "+upload", "--file", &local]),
        _ => unreachable!(),
    };
    eprintln!("snapshot: {name}");
    if !c.status()?.success() {
        return Err("upload failed".into());
    }
    eprintln!(
        "CLI exited successfully. Retain the remote file ID and verify by restoring to a new path."
    );
    Ok(())
}
pub fn pull(target: &Path, provider: &str, remote: &str, password: &str) -> Result<()> {
    remote_id(remote)?;
    if target.exists() {
        return Err("restore target exists".into());
    }
    let root = tempfile::tempdir()?;
    let mut c = cli(provider)?;
    c.current_dir(root.path());
    let local = "./snapshot.gewu";
    match provider {
        "baidu" => c.args(["download", remote, local, "--json"]),
        "google" => c.args([
            "drive",
            "download_file_content",
            "--fileId",
            remote,
            "--destinationPath",
            local,
        ]),
        "lark" => c.args([
            "drive",
            "+download",
            "--file-token",
            remote,
            "--output",
            local,
        ]),
        "quark" => {
            let h = cli(provider)?.args(["download", "--help"]).output()?;
            let help = String::from_utf8_lossy(&h.stdout);
            let flag = |f: &str| help.split_whitespace().any(|s| s.trim_matches(',') == f);
            if !h.status.success() || !flag("--fid") || !flag("--output") {
                return Err("unsupported Quark CLI flags; download the encrypted file in the official app and use restore".into());
            }
            c.args(["download", "--fid", remote, "--output", local])
        }
        _ => unreachable!(),
    };
    if !c.status()?.success() {
        return Err("download failed".into());
    }
    let file = root.path().join(local);
    if !file.symlink_metadata()?.is_file() {
        return Err("expected regular snapshot file".into());
    }
    backup::restore(file, target, password)
}
#[test]
fn identifiers_exclude_paths_flags_and_urls() {
    for bad in ["../x", "-v", "/a", "https://example.org", "..", ""] {
        assert!(remote_id(bad).is_err());
    }
    assert!(remote_id("id_1-2.gewu").is_ok());
    assert!(cli("third-party").is_err());
}
