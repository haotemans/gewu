use gewu_progress::{Attempt, History, Result, Uuid};

fn main() -> Result<()> {
    let args: Vec<_> = std::env::args().skip(1).collect();
    let Some((path, cmd)) = args.split_first() else {
        return Err("expected database path and command".into());
    };
    #[cfg(feature = "server")]
    match cmd {
        [op, name] if op == "account" => {
            let mut password = String::new();
            std::io::stdin().read_line(&mut password)?;
            return gewu_progress::devices::setup(
                path.as_ref(),
                name,
                password.trim_end_matches(['\r', '\n']),
            );
        }
        [op, name, scope] if op == "issue" => {
            println!(
                "{}",
                gewu_progress::devices::issue(path.as_ref(), name, scope)?
            );
            return Ok(());
        }
        [op, name] if op == "revoke" => return gewu_progress::devices::revoke(path.as_ref(), name),
        _ => {}
    }
    let mut h = History::open(path)?;
    const USAGE: &str = "expected new-id, record BOOK EARNED POSSIBLE, record-question BOOK QUESTION REQUEST 0|1, review BOOK or show [BOOK]. Sync builds also accept sync BOOK URL";
    match cmd {
        [op, book, earned, possible] if op == "record" => {
            let a = Attempt {
                id: Uuid::new_v4().to_string(),
                earned: earned.parse()?,
                possible: possible.parse()?,
            };
            h.merge(book.parse()?, std::slice::from_ref(&a))?;
            println!("{}", a.id);
        }
        [op, book, question, request, score] if op == "record-question" => {
            let correct = match score.as_str() {
                "1" => true,
                "0" => false,
                _ => return Err("expected 0 or 1".into()),
            };
            h.record_question(book.parse()?, question.parse()?, request.parse()?, correct)?;
        }
        [op, book] if op == "review" => {
            for question in h.review(book.parse()?)? {
                println!("{question}");
            }
        }
        [op] if op == "show" => println!("{:?}", h.summary(None)?),
        [op, book] if op == "show" => println!("{:?}", h.summary(Some(book.parse()?))?),
        [op] if op == "new-id" => println!("{}", Uuid::new_v4()),
        #[cfg(feature = "sync")]
        [op, book, url, seconds] if op == "sync-every" => {
            let interval: u64 = seconds.parse()?;
            if interval < 60 {
                return Err("minimum interval 60 seconds".into());
            }
            let token = std::env::var("GEWU_PROGRESS_TOKEN")?;
            let rt = tokio::runtime::Runtime::new()?;
            loop {
                rt.block_on(h.sync(book.parse()?, url, &token))?;
                std::thread::sleep(std::time::Duration::from_secs(interval));
            }
        }
        #[cfg(feature = "sync")]
        [op, book, url] if op == "sync" => {
            let token = std::env::var("GEWU_PROGRESS_TOKEN")?;
            tokio::runtime::Runtime::new()?.block_on(h.sync(book.parse()?, url, &token))?;
        }
        _ => return Err(USAGE.into()),
    }
    Ok(())
}
