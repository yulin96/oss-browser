use crate::service::Service;
use serde_json::{Value, json};
use std::sync::Mutex;
use tauri::{
    AppHandle, LogicalSize, Manager, PhysicalPosition, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
    menu::{MenuBuilder, MenuEvent},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
};

static MENU_TARGET: Mutex<Value> = Mutex::new(Value::Null);

pub fn show_main(app: &AppHandle) {
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.unminimize();
        let _ = main.show();
        let _ = main.set_focus();
    }
}

pub fn menu_event(app: &AppHandle, event: MenuEvent) {
    let channel = match event.id().as_ref() {
        "show-main" => return show_main(app),
        "show-float" => {
            if let Some(w) = app.get_webview_window("floating") {
                let _ = w.show();
            }
            return;
        }
        "quit" => return app.exit(0),
        "close-float" => "floating-upload:close",
        "set-target" => "floating-upload:useTarget",
        _ => return,
    };
    let target = MENU_TARGET.lock().unwrap().take();
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let _ = app.state::<Service>().call(channel, json!([target])).await;
    });
}

fn tray(app: &AppHandle, labels: &Value) -> tauri::Result<()> {
    let menu = MenuBuilder::new(app)
        .text("show-main", labels[1].as_str().unwrap_or_default())
        .text("show-float", labels[2].as_str().unwrap_or_default())
        .separator()
        .text("quit", labels[4].as_str().unwrap_or_default())
        .build()?;
    if let Some(tray) = app.tray_by_id("upload") {
        return tray.set_menu(Some(menu));
    }
    TrayIconBuilder::with_id("upload")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .icon(app.default_window_icon().unwrap().clone())
        .tooltip("OSS Browser")
        .on_tray_icon_event(|tray, event| {
            if matches!(
                event,
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }
            ) {
                show_main(tray.app_handle())
            }
        })
        .build(app)?;
    Ok(())
}

fn dock(window: &WebviewWindow, position: &Value) -> tauri::Result<Value> {
    let point = if let (Some(x), Some(y)) = (position["x"].as_i64(), position["y"].as_i64()) {
        Some(PhysicalPosition::new(x as i32, y as i32))
    } else {
        None
    };
    let monitor = point
        .and_then(|p| {
            window
                .monitor_from_point(p.x as f64, p.y as f64)
                .ok()
                .flatten()
        })
        .or(window.primary_monitor()?)
        .ok_or(tauri::Error::WindowNotFound)?;
    let area = monitor.work_area();
    let width = (88.0 * monitor.scale_factor()).round() as i32;
    let left = area.position.x;
    let right = left + area.size.width as i32 - width;
    let top = area.position.y;
    let bottom = top + area.size.height as i32 - width;
    let is_left = point.is_some_and(|p| p.x < left + (right - left) / 2);
    let x = if is_left { left } else { right };
    let y = point.map_or(top + (bottom - top) / 2, |p| {
        p.y.clamp(top, bottom.max(top))
    });
    window.set_size(LogicalSize::new(88., 88.))?;
    window.set_position(PhysicalPosition::new(x, y))?;
    Ok(json!({"side":if is_left {"left"}else{"right"},"position":{"x":x,"y":y}}))
}

pub fn handle(app: &AppHandle, action: &str, data: Value) -> tauri::Result<Value> {
    let existing = app.get_webview_window("floating");
    match action {
        "show-floating" => {
            let window = if let Some(w) = existing {
                w
            } else {
                WebviewWindowBuilder::new(
                    app,
                    "floating",
                    WebviewUrl::App("index.html?window=floating-upload".into()),
                )
                .on_navigation(crate::trusted)
                .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
                .title("OSS Browser")
                .visible(false)
                .focused(false)
                .decorations(false)
                .transparent(true)
                .shadow(false)
                .always_on_top(true)
                .skip_taskbar(true)
                .visible_on_all_workspaces(true)
                .inner_size(88., 88.)
                .resizable(false)
                .build()?
            };
            let result = dock(&window, &data["position"])?;
            tray(app, &data["labels"])?;
            window.show()?;
            return Ok(result["side"].clone());
        }
        "hide-floating" => {
            app.remove_tray_by_id("upload");
            if let Some(window) = existing {
                window.destroy()?;
            }
            if app
                .get_webview_window("main")
                .is_some_and(|w| !w.is_visible().unwrap_or(true))
            {
                show_main(app)
            }
        }
        "tray" => tray(app, &data)?,
        "menu" => {
            let labels = &data["labels"];
            let mut builder = MenuBuilder::new(app);
            let main = app
                .get_webview_window("main")
                .ok_or(tauri::Error::WindowNotFound)?;
            let window = if !data["target"].is_null() {
                *MENU_TARGET.lock().unwrap() = data["target"].clone();
                builder = builder
                    .text("set-target", labels[0].as_str().unwrap_or_default())
                    .separator();
                main
            } else {
                existing.unwrap_or(main)
            };
            let menu = builder
                .text("show-main", labels[1].as_str().unwrap_or_default())
                .text("close-float", labels[3].as_str().unwrap_or_default())
                .separator()
                .text("quit", labels[4].as_str().unwrap_or_default())
                .build()?;
            window.popup_menu(&menu)?;
        }
        _ => {
            let w = existing.ok_or(tauri::Error::WindowNotFound)?;
            let mut p = w.outer_position()?;
            match action {
                "resize-floating" => {
                    let width = if data["expanded"] == true { 304. } else { 88. };
                    if data["side"] == "right" {
                        p.x += w.outer_size()?.width as i32
                            - (width * w.scale_factor()?).round() as i32;
                        w.set_position(p)?;
                    }
                    w.set_size(LogicalSize::new(width, 88.))?;
                }
                "dock" => return dock(&w, &json!({"x":p.x,"y":p.y})),
                "floating-upload:getPosition" => return Ok(json!({"x":p.x,"y":p.y})),
                "floating-upload:moveTo" => {
                    if let (Some(x), Some(y)) = (data["x"].as_f64(), data["y"].as_f64()) {
                        w.set_position(PhysicalPosition::new(x.round() as i32, y.round() as i32))?;
                    }
                }
                _ => return Err(tauri::Error::WindowNotFound),
            }
        }
    }
    Ok(Value::Null)
}
