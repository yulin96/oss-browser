use serde_json::{Value, json};
use std::{
    collections::HashMap,
    io::{BufRead, BufReader, BufWriter, Write},
    process::{Child, Command, Stdio},
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
        mpsc,
    },
    thread,
};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::oneshot;

type Reply = Result<Value, String>;
type Pending = Arc<Mutex<HashMap<u64, oneshot::Sender<Reply>>>>;
const STOPPED: &str = "OSS 服务已停止，请重启应用";

pub struct Service {
    child: Mutex<Child>,
    tx: mpsc::Sender<Value>,
    pending: Pending,
    sequence: AtomicU64,
}

impl Service {
    pub fn start(app: &AppHandle) -> Result<Self, Box<dyn std::error::Error>> {
        let (program, script) = if cfg!(debug_assertions) {
            (
                "node".into(),
                std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../out/service.cjs"),
            )
        } else {
            (
                std::env::current_exe()?
                    .with_file_name(format!("oss-service{}", std::env::consts::EXE_SUFFIX)),
                app.path().resource_dir()?.join("service.cjs"),
            )
        };
        let mut command = Command::new(program);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
        }
        let mut data = app.path().app_data_dir()?;
        if cfg!(debug_assertions) {
            data.push("dev");
        }
        std::fs::create_dir_all(&data)?;
        let mut child = command
            .arg(script)
            .env_remove("NODE_OPTIONS")
            .env_remove("NODE_PATH")
            .env("OSS_BROWSER_DATA", data)
            .env(
                "OSS_BROWSER_RELEASE",
                if cfg!(debug_assertions) { "0" } else { "1" },
            )
            .env(
                "OSS_BROWSER_SIGNED_UPDATES",
                if crate::updates::enabled() { "1" } else { "0" },
            )
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()?;
        let mut input = BufWriter::new(child.stdin.take().unwrap());
        let output = child.stdout.take().unwrap();
        let (tx, rx) = mpsc::channel::<Value>();
        thread::spawn(move || {
            for message in rx {
                if serde_json::to_writer(&mut input, &message).is_err()
                    || input.write_all(b"\n").is_err()
                    || input.flush().is_err()
                {
                    break;
                }
            }
        });
        let service = Self {
            child: Mutex::new(child),
            tx,
            pending: Default::default(),
            sequence: AtomicU64::new(1),
        };
        let pending = service.pending.clone();
        let app = app.clone();
        thread::spawn(move || {
            for line in BufReader::new(output).lines().map_while(Result::ok) {
                let Ok(mut msg) = serde_json::from_str::<Value>(&line) else {
                    continue;
                };
                if let Some(id) = msg["id"].as_u64() {
                    if let Some(sender) = pending.lock().unwrap().remove(&id) {
                        let result = match msg["error"].as_str() {
                            Some(message) => Err(message.to_owned()),
                            None => Ok(msg["result"].take()),
                        };
                        let _ = sender.send(result);
                    }
                } else if let Some(request) = msg["request"].as_u64() {
                    let app = app.clone();
                    tauri::async_runtime::spawn(async move {
                        let action = msg["action"].as_str().unwrap_or_default().to_owned();
                        let data = msg["data"].take();
                        let result = if action.ends_with("-update") {
                            crate::updates::run(&app, &action, data).await
                        } else {
                            let handle = app.clone();
                            tauri::async_runtime::spawn_blocking(move || {
                                crate::native(&handle, &action, data)
                            })
                            .await
                            .unwrap_or_else(|_| Err("系统操作失败".into()))
                        };
                        let response = match result {
                            Ok(value) => json!({"request":request,"result":value}),
                            Err(error) => json!({"request":request,"error":error}),
                        };
                        let _ = app.state::<Self>().tx.send(response);
                    });
                } else if let Some(event) = msg["event"].as_str() {
                    if event == "floating-upload:request" {
                        crate::floating::show_main(&app);
                    }
                    if event == "floating-upload:state" {
                        let _ = app.emit_to("floating", event, &msg["data"]);
                    }
                    let _ = app.emit_to("main", event, &msg["data"]);
                }
            }
            pending.lock().unwrap().clear();
            crate::floating::show_main(&app);
        });
        Ok(service)
    }

    pub async fn call(&self, channel: &str, args: Value) -> Reply {
        let id = self.sequence.fetch_add(1, Ordering::Relaxed);
        let (sender, reply) = oneshot::channel();
        self.pending.lock().unwrap().insert(id, sender);
        if self
            .tx
            .send(json!({"channel":channel,"args":args,"id":id}))
            .is_err()
            || !matches!(self.child.lock().unwrap().try_wait(), Ok(None))
        {
            self.pending.lock().unwrap().remove(&id);
            return Err(STOPPED.into());
        }
        reply.await.map_err(|_| STOPPED.to_owned())?
    }

    pub fn stop(&self) {
        let mut child = self.child.lock().unwrap();
        let _ = child.kill();
        let _ = child.wait();
    }
}
