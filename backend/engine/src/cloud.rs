//! Explicit local CLI entry points only. No shell, user-provided executable, or remote execution.
use gewu_engine::{Engine, Result, Uuid, backup};
use serde_json::{Value, json};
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
fn receipt(provider: &str, stdout: &[u8]) -> Result<String> {
    let object: Value = if provider == "quark" {
        let mut result = None;
        for line in stdout.split(|&c| c == b'\n') {
            if line.iter().all(u8::is_ascii_whitespace) {
                continue;
            }
            let v: Value = serde_json::from_slice(line)?;
            if v["type"] == "result" && v["action"] == "upload" {
                if result.is_some() {
                    return Err("ambiguous Quark receipt".into());
                }
                result = Some(v);
            }
        }
        result.ok_or("missing Quark completion event")?
    } else {
        serde_json::from_slice(stdout)?
    };
    if object.get("error").is_some_and(|v| !v.is_null() && v != "")
        || object["ok"] == false
        || object["success"] == false
        || object.get("code").is_some_and(|v| v.as_i64() != Some(0))
    {
        return Err("provider reported an upload failure".into());
    }
    let data = object.get("data").unwrap_or(&object);
    let field = match provider {
        "quark"
            if object["code"] == 0
                && data["fids"].as_array().is_some_and(|v| v.len() == 1)
                && data.get("failedCount").is_none_or(|n| n == 0) =>
        {
            &data["fids"][0]
        }
        "baidu" if object["code"] == 0 => &data["remote"],
        "lark" => &data["file_token"],
        "google" => data.get("id").unwrap_or(&data["fileId"]),
        _ => return Err("incomplete upload receipt".into()),
    };
    let id = field.as_str().ok_or("missing remote identifier")?;
    remote_id(id)?;
    Ok(id.to_owned())
}
fn checksum(path: &Path) -> Result<String> {
    use sha2::{Digest, Sha256};
    let mut file = std::fs::File::open(path)?;
    let mut hasher = Sha256::new();
    std::io::copy(&mut file, &mut hasher)?;
    Ok(format!("{:x}", hasher.finalize()))
}

pub fn push(e: &Engine, provider: &str, password: &str, verify: bool) -> Result<()> {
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
    // Some providers emit a failure in JSON even when the process exits normally.
    let report = tempfile::tempfile()?;
    let status = c.stdout(report.try_clone()?).status()?;
    if !status.success() {
        return Err("upload failed".into());
    }
    use std::io::{Read, Seek};
    let mut report = report;
    report.rewind()?;
    let mut output = Vec::new();
    report.take(16 * 1024 * 1024 + 1).read_to_end(&mut output)?;
    if output.len() > 16 * 1024 * 1024 {
        return Err("upload receipt too large; check remote before retrying".into());
    }
    let id = receipt(provider, &output)?;
    let mut result = json!({"provider":provider,"remote_id":id,"name":name,"verified":false});
    if verify {
        eprintln!("remote_id: {id}");
        let expected = checksum(&root.path().join(&name))?;
        pull_inner(
            &root.path().join("check.sqlite"),
            provider,
            &id,
            password,
            Some(&expected),
        )?;
        result["verified"] = json!(true);
        result["sha256"] = json!(expected);
    }
    println!("{result}");
    Ok(())
}
pub fn pull(target: &Path, provider: &str, remote: &str, password: &str) -> Result<()> {
    pull_inner(target, provider, remote, password, None)
}
fn pull_inner(
    target: &Path,
    provider: &str,
    remote: &str,
    password: &str,
    expected: Option<&str>,
) -> Result<()> {
    remote_id(remote)?;
    if target.exists() {
        return Err("restore target exists".into());
    }
    let root = tempfile::tempdir()?;
    let mut c = cli(provider)?;
    c.current_dir(root.path());
    let local = "./snapshot.gewu";
    let mut directory_output = false;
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
            directory_output = flag("--output-dir");
            if !h.status.success() || !flag("--fid") || !(directory_output || flag("--output")) {
                return Err("unsupported Quark CLI flags; download the encrypted file in the official app and use restore".into());
            }
            if directory_output {
                c.args(["download", "--fid", remote, "--output-dir", "."])
            } else {
                c.args(["download", "--fid", remote, "--output", local])
            }
        }
        _ => unreachable!(),
    };
    if !c.stdout(Stdio::null()).status()?.success() {
        return Err("download failed".into());
    }
    let file = if directory_output {
        let mut entries = std::fs::read_dir(root.path())?;
        let path = entries.next().ok_or("no downloaded file")??.path();
        if entries.next().is_some() {
            return Err("multiple output files".into());
        }
        path
    } else {
        root.path().join(local)
    };
    if !file.symlink_metadata()?.is_file() {
        return Err("expected regular snapshot file".into());
    }
    if let Some(expected) = expected
        && checksum(&file)? != expected
    {
        return Err("uploaded and downloaded snapshots differ".into());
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

#[test]
fn reject_partial_or_misleading_receipts() {
    assert!(
        receipt(
            "quark",
            br#"{"type":"list","code":0,"data":{"fids":["one"]}}"#
        )
        .is_err()
    );
    assert!(receipt("quark",br#"{"action":"upload","type":"result","code":31003,"data":{"fids":["one"],"failedCount":1}}"#).is_err());
    assert!(receipt("baidu", br#"{"code":1,"data":{"remote":"test.gewu"}}"#).is_err());
    assert!(receipt("google", br#"{"error":{"message":"quota"},"id":"wrong"}"#).is_err());
    assert!(receipt("lark", br#"{"ok":false,"data":{"file_token":"wrong"}}"#).is_err());
    assert!(receipt("google", br#"{"id":"../path"}"#).is_err());
}
