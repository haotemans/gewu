//! Debug harness: exchange JSON with a renderer adapter, not an end-user CLI.
use gewu_core::{PdfCitation, PdfSelection};
use std::{env, error::Error, fs, io::Write, path::Path};

fn run() -> Result<(), Box<dyn Error>> {
    let args: Vec<_> = env::args_os().skip(1).collect();
    let [verb, pdf, input, output @ ..] = args.as_slice() else {
        return Err("usage: gewu-citation capture PDF selection.json citation.json | resolve PDF citation.json".into());
    };
    let snapshot = fs::read(pdf)?;
    match (verb.to_str(), output) {
        (Some("capture"), [receipt]) => {
            let selection: PdfSelection = serde_json::from_slice(&fs::read(input)?)?;
            let citation = PdfCitation::from_selection(&snapshot, selection)?;
            let filename = Path::new(pdf)
                .file_name()
                .and_then(|s| s.to_str())
                .ok_or("expected UTF-8 filename")?;
            let excerpt = citation.markdown_excerpt(filename)?;
            let bytes = serde_json::to_vec_pretty(&citation)?;
            let mut file = fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(receipt)?;
            file.write_all(&bytes)?;
            file.sync_all()?;
            print!("{excerpt}");
        }
        (Some("resolve"), []) => {
            let citation: PdfCitation = serde_json::from_slice(&fs::read(input)?)?;
            println!("{}", serde_json::to_string(citation.resolve(&snapshot)?)?);
        }
        _ => return Err("unsupported command or arguments".into()),
    }
    Ok(())
}

fn main() -> std::process::ExitCode {
    match run() {
        Ok(()) => std::process::ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error}");
            std::process::ExitCode::FAILURE
        }
    }
}
