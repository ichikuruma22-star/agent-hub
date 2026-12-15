// WKWebView cancels download links without a delegate. The macOS completion
// callback gives us the URL but no path, so retain each private staging dir
// until WebKit finishes, then publish without overwriting an existing file.
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU16, Ordering},
        Arc, Mutex,
    },
};
use tauri::{webview::DownloadEvent, Manager, Url, Webview};
use tempfile::TempDir;

struct Pending {
    stage: TempDir,
    name: String,
}

impl Pending {
    fn start(dir: &Path, suggested: &Path, url: &Url) -> Option<Self> {
        let name = suggested.file_name()?.to_str()?;
        let format = url.query_pairs().find(|(k, _)| k == "format")?.1;
        if !matches!(format.as_ref(), "md" | "json")
            || !name.starts_with("agent-hub-")
            || !name.ends_with(&format!(".{format}"))
            || !name
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"_- ().".contains(&c))
        {
            return None;
        }
        Some(Self {
            stage: tempfile::Builder::new()
                .prefix(".agent-hub-")
                .tempdir_in(dir)
                .ok()?,
            name: name.to_owned(),
        })
    }

    fn path(&self) -> PathBuf {
        self.stage.path().join("partial")
    }

    fn publish(self) -> std::io::Result<()> {
        let dir = self.stage.path().parent().expect("staged inside Downloads");
        let path = self.path();
        // Flushing a file on Windows requires a writable handle. Preserve its contents.
        fs::OpenOptions::new().write(true).open(&path)?.sync_all()?;
        let (stem, ext) = self.name.rsplit_once('.').expect("validated extension");
        for n in 0..1000 {
            let target = if n == 0 {
                dir.join(&self.name)
            } else {
                dir.join(format!("{stem} ({n}).{ext}"))
            };
            match fs::hard_link(&path, target) {
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
                result => return result,
            }
        }
        Err(std::io::ErrorKind::AlreadyExists.into())
    }
}

pub fn handler(port: Arc<AtomicU16>) -> impl Fn(Webview, DownloadEvent<'_>) -> bool {
    let pending = Mutex::new(HashMap::<Url, Pending>::new());
    move |view, event| {
        let Ok(mut files) = pending.lock() else {
            return false;
        };
        let saved = match event {
            DownloadEvent::Requested { url, destination } => {
                if !super::is_room_url(&url, port.load(Ordering::Acquire))
                    || url.path() != "/api/transcript"
                {
                    return false;
                }
                let file = view
                    .path()
                    .download_dir()
                    .ok()
                    .and_then(|dir| Pending::start(&dir, destination, &url));
                if let Some(file) = file.filter(|_| !files.contains_key(&url)) {
                    *destination = file.path();
                    files.insert(url, file);
                    return true;
                }
                false
            }
            DownloadEvent::Finished { url, success, .. } => {
                let Some(file) = files.remove(&url) else {
                    return false;
                };
                success && file.publish().is_ok()
            }
            _ => return false,
        };
        let _ = view.eval(if saved {
            "window.dispatchEvent(new Event('transcript-saved'))"
        } else {
            "window.dispatchEvent(new Event('transcript-failed'))"
        });
        saved
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn save_only_complete_transcripts_without_overwriting() {
        let dir = tempfile::tempdir().unwrap();
        let url = Url::parse("http://127.0.0.1:1234/api/transcript?format=json").unwrap();
        let start = |name: &str| Pending::start(dir.path(), Path::new(name), &url);
        assert!(start("agent-hub-x.html").is_none());
        let name = "agent-hub-lab-20261214T120000.json";
        let abandoned = start(name).unwrap();
        fs::write(abandoned.path(), "partial").unwrap();
        drop(abandoned);
        assert_eq!(dir.path().read_dir().unwrap().count(), 0);
        for bytes in ["one", "two"] {
            let file = start(name).unwrap();
            fs::write(file.path(), bytes).unwrap();
            file.publish().unwrap();
        }
        assert_eq!(fs::read_to_string(dir.path().join(name)).unwrap(), "one");
        assert_eq!(
            fs::read_to_string(dir.path().join("agent-hub-lab-20261214T120000 (1).json")).unwrap(),
            "two"
        );
    }
}
