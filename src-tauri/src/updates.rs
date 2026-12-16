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
async fn latest(app: &AppHandle, http: &reqwest::Client) -> Reply {
    let v: Value = http
        .get("https://api.github.com/repos/yulin96/oss-browser/releases/latest")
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
    let version = strv(&v["tag_name"]).strip_prefix('v').ok_or("无效版本")?;
    let parse = |v: &str| -> Result<[u64; 3], String> {
        v.split('.')
            .map(|s| s.parse().map_err(|_| "无效版本".to_owned()))
            .collect::<Result<Vec<_>, String>>()?
            .try_into()
            .map_err(|_| "无效版本".into())
    };
    let current = app.package_info().version.to_string();
    if parse(version)? <= parse(&current)? {
        return Ok(json!({"status":"not-available","version":current}));
    }
    Ok(
        json!({"status":"available","manual":!enabled(),"version":version,"releaseNotes":strv(&v["body"]).trim()}),
    )
}
pub async fn handle(app: &AppHandle, http: &reqwest::Client, ch: &str) -> Reply {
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
            s = latest(app, http)
                .await
                .unwrap_or_else(|_| json!({"status":"error","errorStage":"check"}));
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
