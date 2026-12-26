use serde_json::Value;
use tauri::AppHandle;

pub fn enabled() -> bool {
    !cfg!(target_os = "macos")
        && option_env!("TAURI_UPDATER_PUBLIC_KEY").is_some_and(|s| !s.trim().is_empty())
        && (!cfg!(target_os = "linux") || std::env::var_os("APPIMAGE").is_some())
}

#[cfg(target_os = "macos")]
pub async fn run(_: &AppHandle, _: &str, _: Value) -> Result<Value, String> {
    Err("请前往 GitHub 下载".into())
}

#[cfg(not(target_os = "macos"))]
pub async fn run(app: &AppHandle, action: &str, data: Value) -> Result<Value, String> {
    use serde_json::json;
    use tauri::Emitter;
    use tauri_plugin_updater::{Update, UpdaterExt};
    static PENDING: std::sync::Mutex<Option<(Update, Vec<u8>)>> = std::sync::Mutex::new(None);
    if !enabled() {
        return Err("未启用签名更新".into());
    }
    if action == "download-update" {
        let api = app
            .updater_builder()
            .pubkey(
                option_env!("TAURI_UPDATER_PUBLIC_KEY")
                    .unwrap_or_default()
                    .trim(),
            )
            .build()
            .map_err(|e| e.to_string())?;
        let update = api
            .check()
            .await
            .map_err(|e| e.to_string())?
            .ok_or("没有可用更新")?;
        if update.version != data["version"].as_str().unwrap_or_default() {
            return Err("更新版本已变化".into());
        }
        let mut received = 0u64;
        let mut previous = 0;
        let bytes = update
            .download(
                |size, total| {
                    received += size as u64;
                    if let Some(total) = total.filter(|t| *t > 0) {
                        let percent = (received * 100 / total).min(100);
                        if percent != previous {
                            previous = percent;
                            let state = json!({
                                "status":"downloading", "percent":percent,
                                "version":data["version"], "releaseNotes":data["releaseNotes"]
                            });
                            let _ = app.emit_to("main", "update:status", state);
                        }
                    }
                },
                || {},
            )
            .await
            .map_err(|e| e.to_string())?;
        *PENDING.lock().unwrap() = Some((update, bytes));
    } else if action == "install-update" {
        let (update, bytes) = PENDING.lock().unwrap().take().ok_or("更新尚未下载")?;
        update.install(bytes).map_err(|e| e.to_string())?;
        app.restart();
    }
    Ok(Value::Null)
}

use crate::{
    Reply,
    cloud::{network, required, strv},
};
use serde_json::json;
use std::sync::Mutex;
use std::time::Duration;
use tauri::Emitter;
static STATUS: Mutex<Value> = Mutex::new(Value::Null);
static BUSY: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
fn state() -> Value {
    let s = STATUS.lock().unwrap();
    if s.is_null() {
        json!({"status":"idle"})
    } else {
        s.clone()
    }
}
fn publish(app: &AppHandle, s: Value) -> Value {
    *STATUS.lock().unwrap() = s.clone();
    let _ = app.emit_to("main", "update:status", &s);
    s
}
const LATEST_MANIFEST_URL: &str =
    "https://github.com/yulin96/oss-browser/releases/latest/download/latest.json";
const LATEST_RELEASE_URL: &str = "https://github.com/yulin96/oss-browser/releases/latest";

fn update_client(follow_redirects: bool) -> Result<reqwest::Client, String> {
    let policy = if follow_redirects {
        reqwest::redirect::Policy::limited(5)
    } else {
        reqwest::redirect::Policy::none()
    };
    let builder = reqwest::Client::builder()
        .redirect(policy)
        .connect_timeout(Duration::from_secs(15));
    #[cfg(not(test))]
    let builder = builder.https_only(true);
    #[cfg(test)]
    let builder = builder.no_proxy();
    builder.build().map_err(network)
}

fn parse_version(raw: &str) -> Result<[u64; 3], String> {
    let version = raw.trim().strip_prefix('v').unwrap_or(raw.trim());
    version
        .split('.')
        .map(|s| s.parse().map_err(|_| "无效版本".to_owned()))
        .collect::<Result<Vec<_>, String>>()?
        .try_into()
        .map_err(|_| "无效版本".into())
}

fn version_from_location(location: &str) -> Option<String> {
    let path = location.split(['?', '#']).next()?.trim_end_matches('/');
    let tag = path.rsplit_once("/releases/tag/")?.1;
    if tag.contains('/') {
        return None;
    }
    let version = tag.strip_prefix('v')?;
    parse_version(version).ok()?;
    Some(version.to_owned())
}

async fn fetch_manifest(http: &reqwest::Client, url: &str) -> Result<(String, String), String> {
    let v: Value = http
        .get(url)
        .header("user-agent", "OSS-Browser")
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .map_err(network)?
        .error_for_status()
        .map_err(network)?
        .json()
        .await
        .map_err(network)?;
    let raw = strv(&v["version"]).trim();
    let version = raw.strip_prefix('v').unwrap_or(raw);
    parse_version(version)?;
    Ok((version.to_owned(), strv(&v["notes"]).trim().to_owned()))
}

async fn fetch_release_redirect(
    http: &reqwest::Client,
    url: &str,
) -> Result<(String, String), String> {
    let response = http
        .get(url)
        .header("user-agent", "OSS-Browser")
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .map_err(network)?;
    if !response.status().is_redirection() {
        return Err(format!("HTTP {}", response.status().as_u16()));
    }
    let location = response
        .headers()
        .get(reqwest::header::LOCATION)
        .and_then(|v| v.to_str().ok())
        .ok_or("缺少跳转地址")?;
    let version = version_from_location(location).ok_or("无效版本")?;
    Ok((version, String::new()))
}

async fn check_latest(current: &str, manifest_url: &str, release_url: &str) -> Reply {
    let manifest_http = update_client(true)?;
    let (version, notes) = match fetch_manifest(&manifest_http, manifest_url).await {
        Ok(result) => result,
        Err(_) => {
            let release_http = update_client(false)?;
            fetch_release_redirect(&release_http, release_url).await?
        }
    };
    if parse_version(&version)? <= parse_version(current)? {
        return Ok(json!({"status":"not-available","version":current}));
    }
    Ok(json!({
        "status": "available",
        "manual": !enabled(),
        "version": version,
        "releaseNotes": notes
    }))
}

async fn latest(app: &AppHandle) -> Reply {
    let current = app.package_info().version.to_string();
    check_latest(&current, LATEST_MANIFEST_URL, LATEST_RELEASE_URL).await
}

pub async fn handle(app: &AppHandle, ch: &str) -> Reply {
    let Ok(_guard) = BUSY.try_lock() else {
        return Ok(state());
    };
    let mut s = state();
    match ch {
        "updates:getState" => return Ok(s),
        "updates:check" => {
            if cfg!(debug_assertions) {
                return Ok(json!({"status":"unsupported"}));
            }
            if s["status"] == "downloaded" {
                return Ok(s);
            }
            publish(app, json!({"status":"checking"}));
            s = latest(app).await.unwrap_or_else(
                |message| json!({"status":"error","errorStage":"check","message":message}),
            );
        }
        "updates:download" if s["status"] == "available" => {
            let version = required(&s["version"])?;
            if s["manual"] == true {
                let arch = if cfg!(target_arch = "aarch64") {
                    "arm64"
                } else {
                    "x64"
                };
                let suffix = if cfg!(target_os = "macos") {
                    format!("download/v{version}/oss-browser-{version}-{arch}.dmg")
                } else {
                    format!("tag/v{version}")
                };
                if crate::open(
                    app,
                    &json!(format!(
                        "https://github.com/yulin96/oss-browser/releases/{suffix}"
                    )),
                )
                .is_ok()
                {
                    return Ok(Value::Null);
                }
                s = json!({"status":"error","version":version,"errorStage":"open-download"})
            } else {
                s["status"] = "downloading".into();
                s["percent"] = 0.into();
                publish(app, s.clone());
                if run(app, "download-update", s.clone()).await.is_ok() {
                    s["status"] = "downloaded".into();
                    s["percent"] = 100.into()
                } else {
                    s = json!({"status":"error","version":s["version"],"errorStage":"download"})
                }
            }
        }
        "updates:install" if s["status"] == "downloaded" => {
            if run(app, "install-update", Value::Null).await.is_err() {
                s = json!({"status":"error","version":s["version"],"errorStage":"download"})
            }
        }
        _ => return Ok(Value::Null),
    }
    Ok(publish(app, s))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        Router,
        http::{StatusCode, header::LOCATION},
        response::IntoResponse,
        routing::get,
    };

    async fn serve(app: Router) -> (String, tokio::task::JoinHandle<()>) {
        let socket = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", socket.local_addr().unwrap());
        let task = tokio::spawn(async move { axum::serve(socket, app).await.unwrap() });
        (base, task)
    }

    #[test]
    fn parses_release_location_versions() {
        assert_eq!(
            version_from_location("https://github.com/yulin96/oss-browser/releases/tag/v0.6.2"),
            Some("0.6.2".into())
        );
        assert_eq!(
            version_from_location("/yulin96/oss-browser/releases/tag/v1.2.3/?ref=test#top"),
            Some("1.2.3".into())
        );
        for invalid in [
            "https://github.com/yulin96/oss-browser/releases",
            "https://github.com/yulin96/oss-browser/releases/tag/0.6.2",
            "https://github.com/yulin96/oss-browser/releases/tag/v0.6.2/extra",
            "https://github.com/yulin96/oss-browser/releases/tag/v0.6",
        ] {
            assert_eq!(version_from_location(invalid), None, "{invalid}");
        }
    }

    #[tokio::test]
    async fn checks_updates_from_redirected_manifest_and_compares_versions() {
        let app = Router::new()
            .route(
                "/releases/latest/download/latest.json",
                get(|| async {
                    (
                        StatusCode::FOUND,
                        [(LOCATION, "/releases/download/v0.7.0/latest.json")],
                    )
                }),
            )
            .route(
                "/releases/download/v0.7.0/latest.json",
                get(|| async {
                    (
                        StatusCode::OK,
                        json!({"version": "0.7.0", "notes": "  - 修复更新检查\n"}).to_string(),
                    )
                }),
            );
        let (base, task) = serve(app).await;
        let manifest_url = format!("{base}/releases/latest/download/latest.json");
        let release_url = format!("{base}/releases/latest");

        let available = check_latest("0.6.1", &manifest_url, &release_url)
            .await
            .unwrap();
        assert_eq!(available["status"], "available");
        assert_eq!(available["version"], "0.7.0");
        assert_eq!(available["releaseNotes"], "- 修复更新检查");
        assert_eq!(available["manual"], !enabled());

        let current = check_latest("0.7.0", &manifest_url, &release_url)
            .await
            .unwrap();
        assert_eq!(
            current,
            json!({"status": "not-available", "version": "0.7.0"})
        );

        let newer = check_latest("0.7.1", &manifest_url, &release_url)
            .await
            .unwrap();
        assert_eq!(
            newer,
            json!({"status": "not-available", "version": "0.7.1"})
        );

        task.abort();
    }

    #[tokio::test]
    async fn falls_back_to_release_redirect_when_manifest_unavailable() {
        let app = Router::new()
            .route(
                "/releases/latest/download/latest.json",
                get(|| async { StatusCode::NOT_FOUND }),
            )
            .route(
                "/releases/latest",
                get(|| async {
                    (
                        StatusCode::FOUND,
                        [(
                            LOCATION,
                            "https://github.com/yulin96/oss-browser/releases/tag/v0.7.0",
                        )],
                    )
                }),
            )
            .route(
                "/broken",
                get(|| async { StatusCode::BAD_GATEWAY.into_response() }),
            );
        let (base, task) = serve(app).await;
        let manifest_url = format!("{base}/releases/latest/download/latest.json");
        let release_url = format!("{base}/releases/latest");

        let available = check_latest("0.6.1", &manifest_url, &release_url)
            .await
            .unwrap();
        assert_eq!(available["status"], "available");
        assert_eq!(available["version"], "0.7.0");
        assert_eq!(available["releaseNotes"], "");

        let failed = check_latest("0.6.1", &manifest_url, &format!("{base}/broken")).await;
        assert!(failed.is_err());

        task.abort();
    }
}
