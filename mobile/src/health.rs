//! Check only the room selected on the bundled welcome screen. A webview
//! fetch would have the origin of the app shell, not the origin of the Hub.
use super::{is_welcome_url, RoomOrigin};
use serde::Deserialize;
use std::{sync::Arc, time::Duration};

const LIMIT: usize = 16 * 1024;
const INVALID_ROOM: &str = "That address did not return an Agent Hub room.";
const UNREACHABLE: &str = "Couldn’t reach the room. Check your private network and the room URL.";
const UNAVAILABLE: &str = "Couldn’t start the room check on this device.";

#[derive(Deserialize)]
struct Status {
    service: String,
    ok: bool,
    version: Option<String>,
}

fn health_url(raw: &str) -> Result<tauri::Url, &'static str> {
    let mut url = tauri::Url::parse(raw).map_err(|_| INVALID_ROOM)?;
    RoomOrigin::from_url(&url)?;
    if is_welcome_url(&url) || url.query().is_some() || url.fragment().is_some() {
        return Err(INVALID_ROOM);
    }
    url.path_segments_mut()
        .map_err(|_| INVALID_ROOM)?
        .pop_if_empty()
        .push("health");
    Ok(url)
}

fn parse_status(bytes: &[u8]) -> Result<String, &'static str> {
    let status: Status = serde_json::from_slice(bytes).map_err(|_| INVALID_ROOM)?;
    if status.service != "agent-hub" || !status.ok {
        return Err(INVALID_ROOM);
    }
    Ok(status.version.unwrap_or_default())
}

fn client() -> Result<reqwest::Client, &'static str> {
    // Use the same bundled roots on Android and iOS, without requiring a
    // separate Android certificate-verifier service or a global TLS provider.
    let roots = rustls::RootCertStore::from_iter(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    let tls = rustls::ClientConfig::builder_with_provider(Arc::new(
        rustls::crypto::aws_lc_rs::default_provider(),
    ))
    .with_safe_default_protocol_versions()
    .map_err(|_| UNAVAILABLE)?
    .with_root_certificates(roots)
    .with_no_client_auth();
    reqwest::Client::builder()
        .tls_backend_preconfigured(tls)
        .timeout(Duration::from_secs(5))
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .build()
        .map_err(|_| UNAVAILABLE)
}

async fn room_version(raw: &str) -> Result<String, &'static str> {
    let target = health_url(raw)?;
    let mut response = client()?
        .get(target)
        .send()
        .await
        .map_err(|_| UNREACHABLE)?;
    if !response.status().is_success() {
        return Err("The room didn’t accept the request. Check the URL in your Hub settings.");
    }
    let mut data = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| UNREACHABLE)? {
        if chunk.len() > LIMIT - data.len() {
            return Err(INVALID_ROOM);
        }
        data.extend_from_slice(&chunk);
    }
    parse_status(&data)
}

#[tauri::command]
pub async fn check_room(window: tauri::WebviewWindow, url: String) -> Result<String, &'static str> {
    let origin = window.url().map_err(|_| UNAVAILABLE)?;
    if !is_welcome_url(&origin) {
        return Err(UNAVAILABLE);
    }
    room_version(&url).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Write};
    use std::net::TcpListener;

    #[test]
    fn appends_health_to_the_selected_room_path() {
        let target = health_url("https://home.example/agent%20hub/").unwrap();
        assert_eq!(target.as_str(), "https://home.example/agent%20hub/health");
        assert_eq!(
            health_url("http://[::1]:18790").unwrap().as_str(),
            "http://[::1]:18790/health"
        );
        for raw in [
            "file:///tmp/",
            "https://tauri.localhost/",
            "https://home.example/?channel=general",
            "https://home.example/#thread",
        ] {
            assert!(health_url(raw).is_err());
        }
    }

    #[test]
    fn accepts_only_a_healthy_hub() {
        assert_eq!(
            parse_status(br#"{"ok":true,"service":"agent-hub","version":"4.1.0"}"#).unwrap(),
            "4.1.0"
        );
        assert!(parse_status(br#"{"ok":false,"service":"agent-hub"}"#).is_err());
        assert!(parse_status(br#"{"ok":true,"service":"other"}"#).is_err());
        assert!(parse_status(b"<html>Login</html>").is_err());
    }

    #[test]
    fn checks_a_local_fixture_and_returns_only_its_version() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}/room/", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            let (mut conn, _) = listener.accept().unwrap();
            let mut lines = BufReader::new(&conn).lines();
            assert_eq!(lines.next().unwrap().unwrap(), "GET /room/health HTTP/1.1");
            for line in lines {
                if line.unwrap().is_empty() {
                    break;
                }
            }
            let data = r#"{"service":"agent-hub","ok":true,"version":"fixture","other":123}"#;
            write!(
                conn,
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{data}",
                data.len()
            )
            .unwrap();
        });
        assert_eq!(
            tauri::async_runtime::block_on(room_version(&base)).unwrap(),
            "fixture"
        );
        server.join().unwrap();
    }
}
