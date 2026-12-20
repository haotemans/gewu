#![cfg_attr(windows, windows_subsystem = "windows")]

use gewu_engine::Result;
use gewu_workbench::{ServeOptions, serve_workbench};
use sha2::{Digest, Sha256};
use std::{
    env,
    fs::{self, File},
    io::{self, Cursor, Read, Seek, SeekFrom},
    path::{Path, PathBuf},
};
use zip::ZipArchive;

const BUNDLE_MAGIC: &[u8; 8] = b"GEWUBDL1";
const TRAILER_LEN: u64 = 8 + 32 + 8;
const MAX_BUNDLE_BYTES: u64 = 256 * 1024 * 1024;
const UI_BINARY_NAME: &str = "gewu-ui.exe";

fn hex_prefix(digest: &[u8; 32]) -> String {
    let mut out = String::with_capacity(16);
    for byte in &digest[..8] {
        out.push_str(&format!("{byte:02x}"));
    }
    out
}

fn read_verified_bundle(exe_path: &Path) -> Result<(Vec<u8>, [u8; 32])> {
    let mut file = File::open(exe_path)?;
    let total_len = file.metadata()?.len();
    if total_len < TRAILER_LEN {
        return Err("missing embedded GEWU UI bundle".into());
    }
    file.seek(SeekFrom::End(-(TRAILER_LEN as i64)))?;
    let mut trailer = [0u8; TRAILER_LEN as usize];
    file.read_exact(&mut trailer)?;
    if &trailer[40..48] != BUNDLE_MAGIC {
        return Err("missing embedded GEWU UI bundle".into());
    }
    let payload_len = u64::from_le_bytes(trailer[0..8].try_into().expect("8-byte length"));
    if payload_len == 0 || payload_len > MAX_BUNDLE_BYTES || payload_len + TRAILER_LEN > total_len {
        return Err("invalid embedded GEWU UI bundle length".into());
    }
    let expected_hash: [u8; 32] = trailer[8..40].try_into().expect("32-byte sha256");
    file.seek(SeekFrom::Start(total_len - TRAILER_LEN - payload_len))?;
    let mut payload = vec![0u8; payload_len as usize];
    file.read_exact(&mut payload)?;
    let actual_hash: [u8; 32] = Sha256::digest(&payload).into();
    if actual_hash != expected_hash {
        return Err("embedded GEWU UI bundle checksum mismatch".into());
    }
    Ok((payload, expected_hash))
}

fn extract_bundle_to(payload: &[u8], digest: &[u8; 32], cache_root: &Path) -> Result<PathBuf> {
    let target_dir = cache_root.join(hex_prefix(digest));
    let ready_marker = target_dir.join(".ready");
    let ui_exe = target_dir.join(UI_BINARY_NAME);
    if ready_marker.is_file() && ui_exe.is_file() {
        return Ok(ui_exe);
    }

    fs::create_dir_all(cache_root)?;
    let staging = cache_root.join(format!("{}.tmp-{}", hex_prefix(digest), std::process::id()));
    if staging.exists() {
        let _ = fs::remove_dir_all(&staging);
    }
    fs::create_dir_all(&staging)?;

    let unpack_result = (|| -> Result<()> {
        let mut archive = ZipArchive::new(Cursor::new(payload))?;
        for idx in 0..archive.len() {
            let mut entry = archive.by_index(idx)?;
            let Some(rel) = entry.enclosed_name() else {
                return Err("unsafe path in embedded GEWU UI bundle".into());
            };
            let dest = staging.join(&rel);
            if entry.is_dir() {
                fs::create_dir_all(&dest)?;
                continue;
            }
            if let Some(parent) = dest.parent() {
                fs::create_dir_all(parent)?;
            }
            let mut out = File::create(&dest)?;
            io::copy(&mut entry, &mut out)?;
        }
        if !staging.join(UI_BINARY_NAME).is_file() {
            return Err("embedded GEWU UI bundle missing UI runner".into());
        }
        fs::write(staging.join(".ready"), hex_prefix(digest))?;
        Ok(())
    })();

    if let Err(err) = unpack_result {
        let _ = fs::remove_dir_all(&staging);
        return Err(err);
    }

    if target_dir.exists() && !ready_marker.is_file() {
        let _ = fs::remove_dir_all(&target_dir);
    }
    match fs::rename(&staging, &target_dir) {
        Ok(()) => {}
        Err(err) => {
            let _ = fs::remove_dir_all(&staging);
            if !(ready_marker.is_file() && ui_exe.is_file()) {
                return Err(err.into());
            }
        }
    }
    Ok(ui_exe)
}

fn data_dir() -> PathBuf {
    if let Ok(local) = env::var("LOCALAPPDATA")
        && !local.trim().is_empty()
    {
        return PathBuf::from(local).join("GEWU");
    }
    if let Ok(home) = env::var("HOME")
        && !home.trim().is_empty()
    {
        return PathBuf::from(home).join(".gewu");
    }
    env::temp_dir().join("GEWU")
}

#[cfg(windows)]
fn show_error_dialog(message: &str) {
    #[link(name = "user32")]
    unsafe extern "system" {
        fn MessageBoxW(
            hwnd: *mut core::ffi::c_void,
            text: *const u16,
            caption: *const u16,
            flags: u32,
        ) -> i32;
    }
    let to_wide = |s: &str| {
        s.encode_utf16()
            .chain(std::iter::once(0))
            .collect::<Vec<u16>>()
    };
    let text = to_wide(message);
    let title = to_wide("格物 GEWU");
    // SAFETY: `text` and `title` are valid NUL-terminated UTF-16 buffers alive for the duration of the call.
    unsafe {
        let _ = MessageBoxW(std::ptr::null_mut(), text.as_ptr(), title.as_ptr(), 0x10);
    }
}

#[cfg(not(windows))]
fn show_error_dialog(message: &str) {
    eprintln!("GEWU: {message}");
}

async fn run(args: Vec<String>, extract_only: bool) -> Result<()> {
    let demo = args.iter().any(|a| a == "--demo");
    let custom_db = args
        .iter()
        .find(|a| !a.starts_with("--"))
        .map(PathBuf::from);

    let exe_path = env::current_exe()?;
    let (payload, digest) = read_verified_bundle(&exe_path)?;
    let root = data_dir();
    let ui_exe = extract_bundle_to(&payload, &digest, &root.join("runtime"))?;

    if extract_only {
        println!(
            "{}",
            serde_json::json!({
                "ok": true,
                "sha256": hex_prefix(&digest),
                "ui": ui_exe,
            })
        );
        return Ok(());
    }

    let db_path = custom_db.unwrap_or_else(|| {
        root.join(if demo {
            "example.sqlite"
        } else {
            "workspace.sqlite"
        })
    });

    serve_workbench(ServeOptions {
        path: db_path,
        demo,
        desktop_ui: Some(ui_exe),
        web_dir: None,
    })
    .await
}

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    let extract_only = args.iter().any(|a| a == "--extract-only");
    if let Err(err) = gewu_workbench::launch(!extract_only, run(args, extract_only)) {
        let raw = err.to_string();
        let friendly = if raw.contains("10048") || raw.contains("Address already in use") {
            "本机 8792 端口已被占用，请先关闭占用该端口的服务。".to_string()
        } else {
            format!("格物启动失败：\n{raw}")
        };
        show_error_dialog(&friendly);
        std::process::exit(1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use zip::{CompressionMethod, ZipWriter, write::SimpleFileOptions};

    fn make_bundle(files: &[(&str, &[u8])]) -> Vec<u8> {
        let mut cursor = Cursor::new(Vec::new());
        {
            let mut writer = ZipWriter::new(&mut cursor);
            let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
            for (name, data) in files {
                writer.start_file(*name, opts).unwrap();
                writer.write_all(data).unwrap();
            }
            writer.finish().unwrap();
        }
        cursor.into_inner()
    }

    fn append_bundle(exe: &Path, stub: &[u8], bundle: &[u8]) {
        let hash: [u8; 32] = Sha256::digest(bundle).into();
        let mut out = File::create(exe).unwrap();
        out.write_all(stub).unwrap();
        out.write_all(bundle).unwrap();
        out.write_all(&(bundle.len() as u64).to_le_bytes()).unwrap();
        out.write_all(&hash).unwrap();
        out.write_all(BUNDLE_MAGIC).unwrap();
    }

    #[test]
    fn verifies_extracts_and_caches_embedded_bundle() {
        let dir = env::temp_dir().join(format!("gewu-standalone-{}", gewu_engine::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let exe = dir.join("GEWU.exe");
        let bundle = make_bundle(&[
            (UI_BINARY_NAME, b"MZ-fake-ui"),
            ("nsh/app.json", b"{}"),
            ("nsh/bundle.nshc", b"bytecode"),
        ]);
        append_bundle(&exe, b"MZ-host-stub", &bundle);

        let (payload, digest) = read_verified_bundle(&exe).unwrap();
        let cache = dir.join("runtime");
        let ui = extract_bundle_to(&payload, &digest, &cache).unwrap();
        assert_eq!(fs::read(&ui).unwrap(), b"MZ-fake-ui");
        assert_eq!(
            fs::read(ui.parent().unwrap().join("nsh/bundle.nshc")).unwrap(),
            b"bytecode"
        );
        // Second call hits the cache without error.
        let cached = extract_bundle_to(&payload, &digest, &cache).unwrap();
        assert_eq!(cached, ui);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn rejects_tampered_bundle_and_missing_magic() {
        let dir = env::temp_dir().join(format!("gewu-tamper-{}", gewu_engine::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let exe = dir.join("GEWU.exe");
        fs::write(&exe, b"not-a-bundle-at-all").unwrap();
        assert!(read_verified_bundle(&exe).is_err());

        let bundle = make_bundle(&[(UI_BINARY_NAME, b"MZ-ui")]);
        append_bundle(&exe, b"MZ-host-stub", &bundle);
        let mut bytes = fs::read(&exe).unwrap();
        bytes[14] ^= 0xFF; // Flip a byte inside the compressed payload.
        fs::write(&exe, &bytes).unwrap();
        assert!(read_verified_bundle(&exe).is_err());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn rejects_path_traversal_entries() {
        let dir = env::temp_dir().join(format!("gewu-trav-{}", gewu_engine::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let bundle = make_bundle(&[("../escape.exe", b"bad"), (UI_BINARY_NAME, b"ok")]);
        let digest: [u8; 32] = Sha256::digest(&bundle).into();
        let cache = dir.join("runtime");
        assert!(extract_bundle_to(&bundle, &digest, &cache).is_err());
        assert!(!dir.join("escape.exe").exists());
        let _ = fs::remove_dir_all(&dir);
    }
}
