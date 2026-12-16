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
