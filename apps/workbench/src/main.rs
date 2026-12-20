use gewu_engine::Result;
use gewu_workbench::{ServeOptions, serve_workbench};
use std::{env, path::PathBuf};

fn main() -> Result<()> {
    let args: Vec<String> = env::args().skip(1).collect();
    let path = PathBuf::from(
        args.first()
            .ok_or("usage: gewu-workbench DB [--demo] [--web DIR | --desktop]")?,
    );
    let demo = args.iter().any(|a| a == "--demo");
    let desktop = args.iter().any(|a| a == "--desktop");
    let web_dir = match args.iter().position(|a| a == "--web") {
        Some(i) => Some(PathBuf::from(
            args.get(i + 1).ok_or("missing web directory")?,
        )),
        None => None,
    };
    let desktop_ui = if desktop {
        Some(env::current_exe()?.with_file_name("GEWU.exe"))
    } else {
        None
    };
    let options = ServeOptions {
        path,
        demo,
        desktop_ui,
        web_dir,
    };
    gewu_workbench::launch(desktop, serve_workbench(options))
}
