#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod cloud;
mod credentials;
mod media;
mod oss;
mod profiles;
mod rpc;
mod service;
mod transfer;
mod updates;

use serde_json::{Value, json};
use service::Service;
use std::{collections::HashSet, sync::Mutex};
use tauri::{
    AppHandle, DragDropEvent, Manager, Theme, WebviewWindow, WebviewWindowBuilder, WindowEvent,
};
#[cfg(target_os = "macos")]
use tauri::window::EffectState;
#[cfg(any(target_os = "macos", target_os = "windows"))]
use tauri::window::{Effect, EffectsBuilder};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_opener::OpenerExt;
use tauri_plugin_window_state::StateFlags;

type Reply = Result<Value, String>;

fn trusted(url: &tauri::Url) -> bool {
    let local = if cfg!(debug_assertions) {
        url.scheme() == "http" && url.host_str() == Some("127.0.0.1") && url.port() == Some(1420)
    } else {
        matches!(
            (url.scheme(), url.host_str()),
            ("tauri", Some("localhost")) | ("http", Some("tauri.localhost"))
        ) && url.port().is_none()
    };
    local && matches!(url.path(), "/" | "/index.html")
}

fn open(app: &AppHandle, url: &Value) -> Reply {
    let url = tauri::Url::parse(url.as_str().unwrap_or_default()).map_err(|_| "无效网址")?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err("仅允许打开 HTTP 或 HTTPS 地址".into());
    }
    app.opener()
        .open_url(url.to_string(), None::<&str>)
        .map_err(|e| e.to_string())?;
    Ok(Value::Null)
}

#[derive(Default)]
struct Paths {
    uploads: HashSet<String>,
    downloads: Vec<String>,
}
fn authorized(paths: &HashSet<String>, args: &Value) -> bool {
    args.as_array().is_some_and(|items| {
        items
            .iter()
            .all(|v| v.as_str().is_some_and(|s| paths.contains(s)))
    })
}

fn native(app: &AppHandle, action: &str, data: Value) -> Reply {
    match action {
        "confirm" => Ok(json!(
            app.dialog()
                .message(data["message"].as_str().unwrap_or_default())
                .title(data["title"].as_str().unwrap_or_default())
                .kind(MessageDialogKind::Warning)
                .buttons(MessageDialogButtons::YesNo)
                .blocking_show()
        )),
        "pick" => {
            let mut picker = app
                .dialog()
                .file()
                .set_title(data["title"].as_str().unwrap_or_default());
            if let Some(w) = app.get_webview_window("main") {
                picker = picker.set_parent(&w);
            }
            if let Some(dir) = data["directory"].as_str() {
                picker = picker.set_directory(dir);
            }
            let picked = if data["kind"] == "files" {
                picker.blocking_pick_files().unwrap_or_default()
            } else {
                picker.blocking_pick_folder().into_iter().collect()
            };
            let paths: Vec<String> = picked
                .into_iter()
                .filter_map(|p| p.into_path().ok())
                .map(|p| p.to_string_lossy().into_owned())
                .collect();
            let state = app.state::<Mutex<Paths>>();
            let mut grants = state.lock().unwrap();
            if data["download"] == true {
                grants.downloads = paths.clone()
            } else {
                grants.uploads = paths.iter().cloned().collect()
            }
            Ok(json!(paths))
        }
        _ => Err("无效操作".into()),
    }
}

#[tauri::command]
async fn dispatch(window: WebviewWindow, channel: String, args: Value) -> Reply {
    if !trusted(&window.url().map_err(|e| e.to_string())?) || window.label() != "main" {
        return Err("拒绝来自非受信页面的操作".into());
    }
    let app = window.app_handle();
    match channel.as_str() {
        "system:openExternal" => return open(app, &args[0]),
        "window:setTheme" => {
            let theme = match args.get(0).and_then(Value::as_str) {
                Some("dark") => Some(Theme::Dark),
                Some("light") => Some(Theme::Light),
                _ => None,
            };
            let _ = window.set_theme(theme);
            return Ok(Value::Null);
        }
        "system:writeClipboard" => {
            app.clipboard()
                .write_text(args[0].as_str().ok_or("无效文本")?)
                .map_err(|e| e.to_string())?;
            return Ok(Value::Null);
        }
        "files:findUploadConflicts" | "files:upload" | "files:download" => {
            let state = app.state::<Mutex<Paths>>();
            let paths = state.lock().unwrap();
            let allowed = match channel.as_str() {
                "files:download" => paths.downloads.iter().any(|p| args[2] == *p),
                _ => authorized(&paths.uploads, &args[2]),
            };
            if !allowed {
                return Err("请重新选择本地文件或目录".into());
            }
        }
        _ => {}
    }
    app.state::<Service>().call(&channel, args).await
}

fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}
fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            show_main(app)
        }))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(StateFlags::POSITION | StateFlags::SIZE | StateFlags::MAXIMIZED)
                .build(),
        )
        .manage(Mutex::new(Paths::default()))
        .invoke_handler(tauri::generate_handler![dispatch])
        .on_window_event(|window, event| {
            let app = window.app_handle();
            match event {
                WindowEvent::DragDrop(DragDropEvent::Drop { paths, .. }) => {
                    let paths = paths
                        .iter()
                        .map(|p| p.to_string_lossy().into_owned())
                        .collect();
                    let state = app.state::<Mutex<Paths>>();
                    let mut grants = state.lock().unwrap();
                    grants.uploads = paths;
                }
                WindowEvent::CloseRequested { .. } => app.exit(0),
                _ => {}
            }
        })
        .setup(|app| {
            app.manage(Service::start(app.handle())?);
            let builder = WebviewWindowBuilder::from_config(app, &app.config().app.windows[0])?
                .on_navigation(trusted)
                .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny);
            #[cfg(target_os = "macos")]
            let builder = builder
                .decorations(true)
                .transparent(true)
                .title_bar_style(tauri::TitleBarStyle::Overlay)
                .hidden_title(true)
                .traffic_light_position(tauri::LogicalPosition::new(14., 19.))
                .effects(
                    EffectsBuilder::new()
                        .effect(Effect::UnderWindowBackground)
                        .state(EffectState::FollowsWindowActiveState)
                        .build(),
                );
            #[cfg(target_os = "windows")]
            let builder = builder.transparent(true);
            let window = builder.build()?;
            #[cfg(target_os = "windows")]
            let _ = window.set_effects(EffectsBuilder::new().effect(Effect::Mica).build());
            #[cfg(not(target_os = "windows"))]
            let _ = window;
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("无法启动 OSS Browser")
        .run(|app, event| match event {
            tauri::RunEvent::Exit => app.state::<Service>().stop(),
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Reopen { .. } => show_main(app),
            _ => {}
        });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn restrict_webviews() {
        assert!(trusted(&"http://127.0.0.1:1420/".parse().unwrap()));
        for url in [
            "https://example.com",
            "http://127.0.0.1:1421/",
            "http://127.0.0.1:1420/other",
            "file:///index.html",
        ] {
            assert!(!trusted(&url.parse().unwrap()));
        }
    }
    #[test]
    fn rejects_unselected_files() {
        let paths = HashSet::from(["picked".into()]);
        assert!(authorized(&paths, &json!(["picked"])));
        assert!(!authorized(&paths, &json!(["picked", "other"])));
        assert!(!authorized(&paths, &json!("../")));
    }
}

#[cfg(test)]
mod integration;
