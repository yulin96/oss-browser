use crate::{
    Reply,
    cloud::*,
    media::{Media, Source},
    profiles,
    transfer::Transfers,
    updates,
};
use serde_json::{Value, json};
use std::{
    path::PathBuf,
    sync::{Arc, Mutex, RwLock},
};
use tauri::{AppHandle, Manager};
use tokio_util::sync::CancellationToken;

#[derive(Default)]
struct Session {
    cancel: CancellationToken,
    active: Option<Arc<Transfers>>,
}
pub struct Service {
    app: AppHandle,
    root: PathBuf,
    http: reqwest::Client,
    media: Arc<Media>,
    settings: Arc<RwLock<Value>>,
    session: Mutex<Session>,
    labels: RwLock<Value>,
    dirs: Mutex<[Option<PathBuf>; 2]>,
}
fn release_notes(version: &str) -> String {
    let notes = include_str!("../../release-notes.md");
    let heading = format!("## v{version}");
    notes
        .lines()
        .skip_while(|s| s.trim() != heading)
        .skip(1)
        .take_while(|s| !s.starts_with("## "))
        .collect::<Vec<_>>()
        .join("\n")
        .trim()
        .into()
}
impl Service {
    pub fn start(app: &AppHandle) -> std::result::Result<Self, Box<dyn std::error::Error>> {
        let mut root = app.path().app_data_dir()?;
        if cfg!(debug_assertions) {
            root.push("dev")
        }
        let http = client()?;
        if !cfg!(debug_assertions) {
            let handle = app.clone();
            let h = http.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_secs(5)).await;
                let _ = updates::handle(&handle, &h, "updates:check").await;
            });
        }
        Ok(Self {
            app: app.clone(),
            root,
            http,
            media: Media::start()?,
            settings: Default::default(),
            session: Default::default(),
            labels: Default::default(),
            dirs: Default::default(),
        })
    }
    fn reset(&self) -> CancellationToken {
        let mut state = self.session.lock().unwrap();
        state.cancel.cancel();
        state.active = None;
        state.cancel = CancellationToken::new();
        self.media.clear();
        *self.app.state::<Mutex<crate::Paths>>().lock().unwrap() = Default::default();
        state.cancel.clone()
    }
    pub fn stop(&self) {
        self.reset();
    }
    async fn profiles(&self, ch: &str, args: Value) -> Reply {
        let root = self.root.clone();
        let id = self.app.config().identifier.clone();
        let action = ch.to_owned();
        tauri::async_runtime::spawn_blocking(move || profiles::run(&root, &id, &action, &args))
            .await
            .map_err(|e| e.to_string())?
    }
    async fn login(&self, ch: &str, args: Value) -> Reply {
        let token = self.reset();
        let profile = if ch == "profiles:connect" {
            self.profiles(ch, args).await?
        } else {
            json!({"config":args[0]})
        };
        let cloud = Arc::new(Cloud::new(
            self.http.clone(),
            profile["config"].clone(),
            self.settings.clone(),
            token.clone(),
        ));
        let buckets = cloud.connect().await?;
        let mut state = self.session.lock().unwrap();
        if token.is_cancelled() {
            return Err("账号已切换，当前登录已取消".into());
        }
        state.active = Some(Arc::new(Transfers::new(
            cloud,
            self.root.clone(),
            self.media.clone(),
            self.app.clone(),
        )));
        if ch == "profiles:connect" {
            Ok(json!({"profile":profiles::summary(&profile),"buckets":buckets}))
        } else {
            Ok(buckets)
        }
    }
    async fn pick(&self, download: bool, args: &Value) -> Reply {
        let index = usize::from(download);
        let kind = if download {
            "folder"
        } else {
            required(&args[0])?
        };
        let data = json!({"kind":kind,"download":download,"title":self.labels.read().unwrap()[if download{"download"}else{"upload"}],"directory":self.dirs.lock().unwrap()[index]});
        let app = self.app.clone();
        let paths = tauri::async_runtime::spawn_blocking(move || crate::native(&app, "pick", data))
            .await
            .map_err(|e| e.to_string())??;
        if let Some(s) = paths[0].as_str() {
            let mut p = PathBuf::from(s);
            if kind == "files" {
                p.pop();
            }
            self.dirs.lock().unwrap()[index] = Some(p);
        }
        Ok(if download { paths[0].clone() } else { paths })
    }
    pub async fn call(&self, ch: &str, args: Value) -> Reply {
        match ch {
            "auth:connect" | "profiles:connect" => return self.login(ch, args).await,
            "auth:disconnect" => {
                self.stop();
                return Ok(Value::Null);
            }
            "profiles:list"
            | "profiles:save"
            | "profiles:setSecure"
            | "profiles:setCdnCredentials"
            | "profiles:remove"
            | "profiles:clear" => return self.profiles(ch, args).await,
            "settings:update" => {
                *self.settings.write().unwrap() = args[0].clone();
                return Ok(Value::Null);
            }
            "system:getVersion" => return Ok(self.app.package_info().version.to_string().into()),
            "system:getReleaseNotes" => {
                return Ok(release_notes(&self.app.package_info().version.to_string()).into());
            }
            "system:setLocale" => {
                *self.labels.write().unwrap() = args[1].clone();
                return Ok(Value::Null);
            }
            "files:pickUpload" | "files:pickDownloadFolder" => {
                return self.pick(ch == "files:pickDownloadFolder", &args).await;
            }
            "objects:discardPreview" => {
                self.media.discard(strv(&args[0]));
                return Ok(Value::Null);
            }
            s if s.starts_with("updates:") => {
                return updates::handle(&self.app, &self.http, ch).await;
            }
            _ => {}
        }
        let session = self
            .session
            .lock()
            .unwrap()
            .active
            .clone()
            .ok_or("请先登录")?;
        let c = &session.cloud;
        let result = match ch {
            "auth:setSecure" => {
                c.auth.write().unwrap()["secure"] = args[0].clone();
                Ok(Value::Null)
            }
            "auth:setCdnCredentials" => {
                c.auth.write().unwrap()["cdnCredentials"] = args[0].clone();
                Ok(Value::Null)
            }
            "auth:probePermissions" => c.probe().await,
            "objects:preparePreview" => Ok(self
                .media
                .add(
                    c,
                    Source::Object(required(&args[0])?.into(), required(&args[1])?.into()),
                )
                .into()),
            s if s.starts_with("ram:") => c.users(ch, &args).await,
            s if s.starts_with("cache:") => c.cache(ch, &args).await,
            s if s.starts_with("transfers:") || s.starts_with("files:") => {
                let labels = self.labels.read().unwrap().clone();
                session.handle(ch, args, labels).await
            }
            _ => c.oss(ch, &args).await,
        };
        if c.cancel.is_cancelled() {
            return Err("账号已切换".into());
        }
        result
    }
}
