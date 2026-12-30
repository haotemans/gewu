use std::{ffi::OsStr, process::Command};

/// Build a local helper command without handing host credentials to the
/// renderer. Keep normal OS, font, executable and language data paths intact.
/// Reused by desktop and CLI hosts through gewu-engine.
pub fn local_tool(program: impl AsRef<OsStr>) -> Command {
    let mut child = Command::new(program);
    for name in [
        "OPENAI_API_KEY",
        "DEEPSEEK_API_KEY",
        "GEMINI_API_KEY",
        "SENSENOVA_API_KEY",
        "ANTHROPIC_API_KEY",
        "XAI_API_KEY",
        "DASHSCOPE_API_KEY",
        "MOONSHOT_API_KEY",
        "ZHIPUAI_API_KEY",
        "OPENAI_IMAGE_API_KEY",
        "GEWU_BACKUP_PASSWORD",
        "GEWU_WORKSPACE_TOKEN",
        "GEWU_PROGRESS_TOKEN",
        "GEWU_API_TOKEN",
        "GEWU_DEVICES",
    ] {
        child.env_remove(name);
    }
    child
}

pub(super) fn document_tool(name: &str) -> Command {
    let mut child = local_tool(name);
    // Poppler and Tesseract are console programs, including when called
    // from a graphical reader. Keep page changes from opening a console.
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        child.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    child.stdin(std::process::Stdio::null());
    child
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn model_and_workspace_credentials_are_removed_from_document_tools() {
        for tool in ["pdfinfo", "pdftotext", "pdftoppm", "tesseract"] {
            let cmd = document_tool(tool);
            for name in [
                "OPENAI_API_KEY",
                "GEMINI_API_KEY",
                "SENSENOVA_API_KEY",
                "ANTHROPIC_API_KEY",
                "XAI_API_KEY",
                "DASHSCOPE_API_KEY",
                "MOONSHOT_API_KEY",
                "ZHIPUAI_API_KEY",
                "OPENAI_IMAGE_API_KEY",
                "DEEPSEEK_API_KEY",
                "GEWU_BACKUP_PASSWORD",
                "GEWU_WORKSPACE_TOKEN",
            ] {
                assert!(cmd.get_envs().any(|(k, v)| k == name && v.is_none()));
            }
        }
    }
}
