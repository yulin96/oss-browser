#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod credentials;
mod floating;
mod service;
mod updates;

use serde_json::{Value, json};
use service::Service;
use std::{collections::HashSet, sync::Mutex};
use tauri::{AppHandle, DragDropEvent, Manager, WebviewWindow, WebviewWindowBuilder, WindowEvent};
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
    dropped: HashSet<String>,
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
        "seal-profile" | "open-profiles" => {
            credentials::handle(&app.config().identifier, action, data)
        }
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
        "open" => open(app, &data),
        _ => floating::handle(app, action, data).map_err(|e| e.to_string()),
    }
}

fn permitted(label: &str, channel: &str) -> bool {
    label == "main"
        || (label == "floating"
            && matches!(
                channel,
                "floating-upload:getState"
                    | "floating-upload:showMenu"
                    | "floating-upload:setExpanded"
                    | "floating-upload:getPosition"
                    | "floating-upload:moveTo"
                    | "floating-upload:finishMove"
                    | "floating-upload:upload"
            ))
}

#[tauri::command]
async fn dispatch(window: WebviewWindow, channel: String, args: Value) -> Reply {
    if !trusted(&window.url().map_err(|e| e.to_string())?) || !permitted(window.label(), &channel) {
        return Err("拒绝来自非受信页面的操作".into());
    }
    let app = window.app_handle();
    match channel.as_str() {
        "system:openExternal" => return open(app, &args[0]),
        "system:revealFile" => {
            app.opener()
                .reveal_item_in_dir(args[0].as_str().ok_or("无效路径")?)
                .map_err(|e| e.to_string())?;
            return Ok(Value::Null);
        }
        "system:writeClipboard" => {
            app.clipboard()
                .write_text(args[0].as_str().ok_or("无效文本")?)
                .map_err(|e| e.to_string())?;
            return Ok(Value::Null);
        }
        "floating-upload:getPosition" | "floating-upload:moveTo" => {
            return floating::handle(app, &channel, args[0].clone()).map_err(|e| e.to_string());
        }
        "files:findUploadConflicts"
        | "files:upload"
        | "files:download"
        | "floating-upload:upload" => {
            let state = app.state::<Mutex<Paths>>();
            let paths = state.lock().unwrap();
            let allowed = match channel.as_str() {
                "files:download" => paths.downloads.iter().any(|p| args[2] == *p),
                "floating-upload:upload" => authorized(&paths.dropped, &args[0]),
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

fn main() {
    let builder =
        tauri::Builder::default().plugin(tauri_plugin_single_instance::init(|app, _, _| {
            floating::show_main(app)
        }));
    #[cfg(not(target_os = "macos"))]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
    builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_denylist(&["floating"])
                .with_state_flags(StateFlags::POSITION | StateFlags::SIZE | StateFlags::MAXIMIZED)
                .build(),
        )
        .manage(Mutex::new(Paths::default()))
        .invoke_handler(tauri::generate_handler![dispatch])
        .on_menu_event(floating::menu_event)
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
                    if window.label() == "main" {
                        grants.uploads = paths
                    } else {
                        grants.dropped = paths
                    }
                }
                WindowEvent::CloseRequested { api, .. } => {
                    if window.label() == "floating" {
                        api.prevent_close();
                        let app = app.clone();
                        tauri::async_runtime::spawn(async move {
                            let _ = app
                                .state::<Service>()
                                .call("floating-upload:close", json!([]))
                                .await;
                        });
                    } else if app
                        .get_webview_window("floating")
                        .is_some_and(|w| w.is_visible().unwrap_or(false))
                    {
                        api.prevent_close();
                        let _ = window.hide();
                    } else {
                        app.exit(0)
                    }
                }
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
                .title_bar_style(tauri::TitleBarStyle::Overlay)
                .hidden_title(true)
                .traffic_light_position(tauri::LogicalPosition::new(14., 19.));
            builder.build()?;
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("无法启动 OSS Browser")
        .run(|app, event| match event {
            tauri::RunEvent::Exit => app.state::<Service>().stop(),
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Reopen { .. } => floating::show_main(app),
            _ => {}
        });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn restrict_webviews() {
        assert!(trusted(
            &"http://127.0.0.1:1420/?window=floating-upload"
                .parse()
                .unwrap()
        ));
        for url in [
            "https://example.com",
            "http://127.0.0.1:1421/",
            "http://127.0.0.1:1420/other",
            "file:///index.html",
        ] {
            assert!(!trusted(&url.parse().unwrap()));
        }
        assert!(!permitted("floating", "profiles:connect"));
        assert!(!permitted("other", "files:upload"));
        assert!(permitted("floating", "floating-upload:upload"));
    }
    #[test]
    fn rejects_unselected_files() {
        let paths = HashSet::from(["picked".into()]);
        assert!(authorized(&paths, &json!(["picked"])));
        assert!(!authorized(&paths, &json!(["picked", "other"])));
        assert!(!authorized(&paths, &json!("../")));
    }
}
