//! Offline narrated note overview. Pass user text through files, never through a shell or filter expression.
use gewu_engine::{Content, Engine, Result, Uuid};
use std::{fs, path::Path, process::Command};
pub fn render(engine: &Engine, id: Uuid, voice: &str, target: &Path) -> Result<()> {
    if !matches!(voice, "cmn" | "en" | "en-us" | "yue" | "ja" | "fr" | "de") {
        return Err("unsupported voice".into());
    }
    let doc = engine.find_note(id)?.ok_or("note required")?;
    let Content::Note { text } = doc.content else {
        unreachable!()
    };
    let root = tempfile::tempdir()?;
    let dir = root.path();
    let outline = text
        .lines()
        .map(|l| l.trim().trim_start_matches('#').trim())
        .filter(|l| !l.is_empty() && !l.starts_with("<!--"))
        .take(12)
        .map(|l| l.chars().take(180).collect::<String>())
        .collect::<Vec<_>>()
        .join("\n");
    if outline.is_empty() {
        return Err("empty note".into());
    }
    fs::write(dir.join("speech.txt"), format!("{}\n{outline}", doc.title))?;
    if !Command::new("espeak-ng")
        .current_dir(dir)
        .args([
            "-v",
            voice,
            "-s",
            "155",
            "-f",
            "speech.txt",
            "-w",
            "voice.wav",
        ])
        .status()?
        .success()
    {
        return Err("speech generation failed".into());
    }
    let output = match target.extension().and_then(|s| s.to_str()) {
        Some("wav") => "voice.wav",
        Some("mp4") => {
            fs::write(
                dir.join("title.txt"),
                doc.title.chars().take(36).collect::<String>(),
            )?;
            let filter = "[0:a]showwaves=s=1280x180:mode=cline:colors=0x889aff:r=24,pad=1280:720:0:350:color=0x15213b,drawtext=textfile=title.txt:expansion=none:fontcolor=white:fontsize=40:x=(w-text_w)/2:y=220,format=yuv420p[v]";
            if !Command::new("ffmpeg")
                .current_dir(dir)
                .args([
                    "-nostdin",
                    "-loglevel",
                    "error",
                    "-i",
                    "voice.wav",
                    "-filter_complex",
                    filter,
                    "-map",
                    "[v]",
                    "-map",
                    "0:a",
                    "-c:v",
                    "libx264",
                    "-preset",
                    "veryfast",
                    "-threads",
                    "2",
                    "-c:a",
                    "aac",
                    "-movflags",
                    "+faststart",
                    "video.mp4",
                ])
                .status()?
                .success()
            {
                return Err("video generation failed".into());
            }
            "video.mp4"
        }
        _ => return Err("use .wav or .mp4".into()),
    };
    let mut stage = tempfile::NamedTempFile::new_in(
        target
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or(Path::new(".")),
    )?;
    std::io::copy(&mut fs::File::open(dir.join(output))?, &mut stage)?;
    stage.as_file().sync_all()?;
    stage.persist_noclobber(target)?;
    Ok(())
}
