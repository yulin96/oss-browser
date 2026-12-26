use crate::{
    Reply,
    cloud::*,
    media::{Media, Source},
    oss::marker,
};
use futures_util::{StreamExt, TryStreamExt, stream};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicUsize, Ordering::SeqCst},
    },
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter};
use tokio::sync::{Notify, watch};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;
mod data;

#[derive(Clone)]
struct Entry {
    name: String,
    path: PathBuf,
    relative: String,
    replace: Option<Value>,
    forbid_overwrite: bool,
}
struct Preparation {
    args: Value,
    entries: Vec<Entry>,
    urls: Vec<String>,
}
struct Batch {
    id: String,
    bucket: String,
    upload: bool,
    total: usize,
    done: AtomicUsize,
    root: PathBuf,
}
#[derive(Default)]
struct Meter {
    size: u64,
    resumed: u64,
    // Track each active range independently so a retried part cannot inflate progress.
    positions: HashMap<u64, u64>,
}
impl Meter {
    fn fraction(&self) -> f64 {
        if self.size == 0 {
            return 0.0;
        }
        (self.resumed + self.positions.values().sum::<u64>()) as f64 / self.size as f64
    }
}
struct Job {
    id: String,
    batch: Arc<Batch>,
    entry: Entry,
    failed: AtomicBool,
    cancel: CancellationToken,
    progress: Mutex<(f64, Instant)>,
    meter: Arc<Mutex<Meter>>,
}
impl Job {
    fn reset_meter(&self, size: u64, pending: u64) {
        *self.meter.lock().unwrap() = Meter {
            size,
            resumed: size.saturating_sub(pending),
            positions: HashMap::new(),
        };
    }
    fn direction(&self) -> &'static str {
        if self.batch.upload {
            "upload"
        } else {
            "download"
        }
    }
    fn target(&self) -> String {
        if self.batch.upload {
            format!("oss://{}/{}", self.batch.bucket, self.entry.name)
        } else {
            target_path(&self.entry.path)
        }
    }
}
#[derive(Default)]
struct Gate {
    count: AtomicUsize,
    wake: Notify,
    paused: watch::Sender<bool>,
}
struct Slot<'a>(&'a Gate);
impl Drop for Slot<'_> {
    fn drop(&mut self) {
        self.0.count.fetch_sub(1, SeqCst);
        self.0.wake.notify_one()
    }
}
impl Gate {
    async fn acquire(&self, limit: usize) -> Slot<'_> {
        loop {
            let ready = self.wake.notified();
            if self
                .count
                .try_update(SeqCst, SeqCst, |n| (n < limit).then_some(n + 1))
                .is_ok()
            {
                return Slot(self);
            }
            ready.await
        }
    }
}
pub struct Transfers {
    pub cloud: Arc<Cloud>,
    root: PathBuf,
    media: Arc<Media>,
    app: Option<AppHandle>,
    preparations: Mutex<HashMap<String, Preparation>>,
    jobs: Mutex<HashMap<String, Arc<Job>>>,
    gates: [Gate; 2],
    targets: Mutex<HashSet<String>>,
    pending: Arc<Mutex<HashMap<String, Value>>>,
}
fn target_path(p: &Path) -> String {
    let s = p.to_string_lossy().into_owned();
    if cfg!(windows) { s.to_lowercase() } else { s }
}
fn io(e: std::io::Error) -> String {
    e.to_string()
}
fn local_file(path: &Path) -> Result<std::fs::Metadata> {
    let meta = path.symlink_metadata().map_err(io)?;
    if !meta.is_file() {
        return Err("不支持符号链接或特殊文件".into());
    }
    Ok(meta)
}
fn safe_path(root: &Path, relative: &str) -> Result<PathBuf> {
    let mut path = root.to_owned();
    for segment in relative.split('/') {
        if matches!(segment, "" | "." | "..")
            || segment.contains(['\\', ':', '\0'])
            || cfg!(windows) && segment.ends_with([' ', '.'])
        {
            return Err("下载路径无效或越界".into());
        }
        path.push(segment);
        match path.symlink_metadata() {
            Ok(m) if m.is_symlink() || !path.canonicalize().map_err(io)?.starts_with(root) => {
                return Err("下载目录存在越界链接".into());
            }
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(io(e)),
            _ => {}
        }
    }
    Ok(path)
}
fn walk(paths: Vec<PathBuf>, prefix: String) -> Result<Vec<Entry>> {
    let mut files = vec![];
    let mut names = HashSet::new();
    let mut pending = vec![];
    for path in paths {
        let relative = path
            .file_name()
            .and_then(|p| p.to_str())
            .ok_or("无效文件名")?
            .to_owned();
        pending.push((path, relative))
    }
    while let Some((path, mut relative)) = pending.pop() {
        let meta = path.symlink_metadata().map_err(io)?;
        if meta.is_symlink() {
            return Err("请直接选择文件或文件夹，不支持符号链接".into());
        }
        if meta.is_dir() {
            let before = pending.len();
            for child in path.read_dir().map_err(io)? {
                let child = child.map_err(io)?;
                let name = child.file_name().into_string().map_err(|_| "无效文件名")?;
                pending.push((child.path(), format!("{relative}/{name}")));
            }
            if pending.len() > before {
                continue;
            }
            relative.push('/');
        } else if !meta.is_file() {
            return Err("不支持特殊文件".into());
        }
        let name = format!("{prefix}{relative}");
        if !names.insert(name.clone()) {
            return Err(format!("上传目标重复 {name}"));
        }
        files.push(Entry {
            name,
            path,
            relative,
            replace: None,
            forbid_overwrite: false,
        });
    }
    Ok(files)
}
impl Transfers {
    pub fn new(
        cloud: Arc<Cloud>,
        root: PathBuf,
        media: Arc<Media>,
        app: impl Into<Option<AppHandle>>,
    ) -> Self {
        Self {
            cloud,
            root,
            media,
            app: app.into(),
            preparations: Default::default(),
            jobs: Default::default(),
            gates: Default::default(),
            targets: Default::default(),
            pending: Default::default(),
        }
    }
    fn report(&self, job: &Job, status: &str, progress: Option<f64>, error: Option<String>) {
        let mut last = job.progress.lock().unwrap();
        if let Some(p) = progress {
            last.0 = p.clamp(0., 1.);
            if status == "running" && last.1.elapsed() < Duration::from_millis(80) {
                return;
            }
        }
        last.1 = Instant::now();
        let b = &job.batch;
        let item = json!({"id":job.id,"batchId":b.id,"direction":job.direction(),"name":job.entry.name,"batchDone":b.done.load(SeqCst),"batchTotal":b.total,"progress":last.0,"status":status,"error":error});
        let Some(app) = self.app.clone() else { return };
        let mut queue = self.pending.lock().unwrap();
        let schedule = queue.is_empty();
        queue.insert(job.id.clone(), item);
        if schedule {
            let pending = self.pending.clone();
            let token = self.cloud.cancel.clone();
            tokio::spawn(async move {
                tokio::time::sleep(Duration::from_millis(16)).await;
                let items: Vec<_> = pending.lock().unwrap().drain().map(|(_, v)| v).collect();
                if !token.is_cancelled() {
                    let _ = app.emit_to("main", "transfer:progress", items);
                }
            });
        }
    }
    async fn execute(&self, job: &Job, mut restart: bool) -> bool {
        let gate = &self.gates[job.batch.upload as usize];
        let limit = self
            .cloud
            .setting(
                if job.batch.upload {
                    "maxUploadJobs"
                } else {
                    "maxDownloadJobs"
                },
                3,
            )
            .clamp(1, 10);
        let mut paused = gate.paused.subscribe();
        let target = job.target();
        let reserved = self.targets.lock().unwrap().insert(target.clone());
        let work = async {
            if !reserved {
                return Err("目标已有传输任务".into());
            }
            loop {
                if *paused.borrow_and_update() {
                    self.report(job, "paused", None, None);
                    paused.wait_for(|v| !*v).await.map_err(|_| "传输已停止")?;
                }
                self.report(job, "running", None, None);
                tokio::select! {
                    biased;
                    _=paused.changed()=>continue,
                    result=async{
                        let _slot=gate.acquire(limit).await;
                        let transfer=async{
                            if job.batch.upload{self.upload(job,std::mem::take(&mut restart)).await}else{self.download(job).await}
                        };
                        tokio::pin!(transfer);
                        let mut previous=0.;
                        loop{
                            tokio::select!{
                                done=&mut transfer=>break done,
                                _=tokio::time::sleep(Duration::from_millis(100))=>{
                                    let fraction=job.meter.lock().unwrap().fraction();
                                    if fraction!=previous{
                                        self.report(job,"running",Some(fraction),None);
                                        previous=fraction;
                                    }
                                }
                            }
                        }
                    }=>return result
                }
            }
        };
        let result = tokio::select! {
            biased;
            _=self.cloud.cancel.cancelled()=>None,
            _=job.cancel.cancelled()=>None,
            r=work=>Some(r)
        };
        if reserved {
            self.targets.lock().unwrap().remove(&target);
        }
        match result {
            Some(Err(e)) => {
                job.failed.store(true, SeqCst);
                self.report(job, "error", None, Some(e));
                return false;
            }
            Some(Ok(())) => {
                job.batch.done.fetch_add(1, SeqCst);
                self.report(job, "done", Some(1.), None)
            }
            None => self.report(job, "cancelled", None, None),
        }
        self.jobs.lock().unwrap().remove(&job.id);
        result.is_some()
    }
    async fn run(&self, bucket: &str, upload: bool, root: PathBuf, entries: Vec<Entry>) -> Reply {
        let batch = Arc::new(Batch {
            id: Uuid::new_v4().to_string(),
            bucket: bucket.into(),
            upload,
            total: entries.len(),
            done: AtomicUsize::new(0),
            root,
        });
        let jobs: Vec<_> = entries
            .into_iter()
            .map(|entry| {
                Arc::new(Job {
                    id: Uuid::new_v4().to_string(),
                    entry,
                    batch: batch.clone(),
                    failed: AtomicBool::new(false),
                    cancel: CancellationToken::new(),
                    meter: Default::default(),
                    progress: Mutex::new((0., Instant::now())),
                })
            })
            .collect();
        self.jobs
            .lock()
            .unwrap()
            .extend(jobs.iter().map(|j| (j.id.clone(), j.clone())));
        Ok(json!(self.schedule(jobs, false).await))
    }
    async fn schedule(&self, jobs: Vec<Arc<Job>>, restart: bool) -> bool {
        // Keep queued files lightweight. The direction gate also caps work across batches.
        let mut tasks = stream::iter(jobs.into_iter().map(|job| async move {
            if job.cancel.is_cancelled() || self.cloud.cancel.is_cancelled() {
                return false;
            }
            self.execute(&job, restart).await
        }))
        .buffer_unordered(10);
        let mut success = true;
        while let Some(done) = tasks.next().await {
            success &= done;
        }
        success
    }
    async fn control(&self, ch: &str, arg: &str) -> Reply {
        let gate = &self.gates[usize::from(arg == "upload")];
        if matches!(ch, "transfers:pauseAll" | "transfers:resumeAll") {
            let next = ch == "transfers:pauseAll";
            gate.paused
                .send_if_modified(|value| std::mem::replace(value, next) != next);
            return Ok(Value::Null);
        }
        let mut retries = vec![];
        {
            let mut jobs = self.jobs.lock().unwrap();
            match ch {
                "transfers:cancel" => {
                    if let Some(j) = jobs.remove(arg) {
                        j.cancel.cancel()
                    }
                }
                "transfers:cancelAll" => {
                    jobs.retain(|_, j| {
                        if j.direction() == arg {
                            j.cancel.cancel();
                            false
                        } else {
                            true
                        }
                    });
                    gate.paused.send_replace(false);
                }
                "transfers:retry" | "transfers:restartUpload" | "transfers:retryFailed" => {
                    for j in jobs.values() {
                        let eligible = if ch == "transfers:retryFailed" {
                            j.direction() == arg
                        } else {
                            j.id == arg && (ch != "transfers:restartUpload" || j.batch.upload)
                        };
                        if eligible && j.failed.swap(false, SeqCst) {
                            retries.push(j.clone())
                        }
                    }
                }
                _ => return Err("未知传输操作".into()),
            }
        }
        self.schedule(retries, ch == "transfers:restartUpload")
            .await;
        Ok(Value::Null)
    }
    async fn conflicts(&self, b: &str, p: &str, entries: &[Entry]) -> Result<HashSet<String>> {
        let mut groups: HashMap<String, HashSet<String>> = HashMap::new();
        let mut direct = vec![];
        for e in entries {
            if e.name.ends_with('/') {
                continue;
            }
            if let Some((root, _)) = e.relative.split_once('/') {
                groups
                    .entry(format!("{p}{root}/"))
                    .or_default()
                    .insert(e.name.clone());
            } else {
                direct.push(e.name.clone())
            }
        }
        let mut found = HashSet::new();
        let mut checks = stream::iter(direct.into_iter().map(|name| async move {
            let r = self.cloud.request("HEAD", b, &name)?;
            match self.cloud.send(r).await {
                Ok(_) => Ok(Some(name)),
                Err(e) if e.starts_with("HTTP 404") => Ok(None),
                Err(e) => Err(e),
            }
        }))
        .buffer_unordered(8);
        while let Some(name) = checks.try_next().await? {
            if let Some(name) = name {
                found.insert(name);
            }
        }
        for (prefix, mut wanted) in groups {
            let mut m = String::new();
            let mut seen = HashSet::new();
            loop {
                let v = self.cloud.page(b, &prefix, &m, 1000, true).await?;
                for item in array(&v["objects"])? {
                    let name = required(&item["name"])?;
                    if wanted.remove(name) {
                        found.insert(name.into());
                    }
                }
                if wanted.is_empty() || v["isTruncated"] != true {
                    break;
                }
                m = strv(&v["nextMarker"]).into();
                marker(&mut seen, &m)?;
            }
        }
        Ok(found)
    }
    fn discard(&self, id: &str) -> Option<Preparation> {
        let prep = self.preparations.lock().unwrap().remove(id)?;
        for url in &prep.urls {
            self.media.discard(url)
        }
        Some(prep)
    }
    async fn uploads(&self, ch: &str, a: &Value) -> Reply {
        let b = required(&a[0])?;
        let p = strv(&a[1]).to_owned();
        let args = json!([b, p, a[2]]);
        let mut entries = if let Some(id) = a[3]["preparationId"].as_str() {
            let prep = self
                .discard(id)
                .filter(|v| v.args == args)
                .ok_or("上传准备已失效")?;
            prep.entries
        } else {
            let paths = array(&a[2])?
                .iter()
                .map(|v| required(v).map(PathBuf::from))
                .collect::<Result<_>>()?;
            let prefix = p.clone();
            tokio::task::spawn_blocking(move || walk(paths, prefix))
                .await
                .map_err(|e| e.to_string())??
        };
        if ch == "files:findUploadConflicts" {
            let conflicts = self.conflicts(b, &p, &entries).await?;
            let mut rows = vec![];
            let mut urls = vec![];
            for entry in &mut entries {
                if !conflicts.contains(&entry.name) {
                    // An object may appear after the conflict scan, even on a later retry.
                    entry.forbid_overwrite = true;
                    continue;
                }
                let mut row = json!({"name":entry.name,"displayName":entry.relative});
                let kind = match entry
                    .name
                    .rsplit('.')
                    .next()
                    .unwrap_or("")
                    .to_lowercase()
                    .as_str()
                {
                    "jpg" | "jpeg" | "png" | "webp" | "gif" | "bmp" => "image",
                    "mp4" | "webm" | "mov" | "avi" | "mkv" | "flv" | "wmv" | "mpeg" | "mpg"
                    | "m4v" => "video",
                    _ => "",
                };
                if !kind.is_empty() {
                    let image = kind == "image";
                    row["previewType"] = kind.into();
                    row["existingPreviewUrl"] = self
                        .cloud
                        .presign(
                            b,
                            &entry.name,
                            if image { 300 } else { 3600 },
                            if image {
                                "image/resize,m_lfit,w_480,h_320/quality,q_80"
                            } else {
                                ""
                            },
                        )?
                        .into();
                    let url = self
                        .media
                        .add(&self.cloud, Source::Local(entry.path.clone()));
                    row["incomingPreviewUrl"] = json!(url);
                    urls.push(url);
                }
                rows.push(row);
            }
            let id = Uuid::new_v4().to_string();
            self.preparations.lock().unwrap().insert(
                id.clone(),
                Preparation {
                    args,
                    entries,
                    urls,
                },
            );
            return Ok(json!({"id":id,"conflicts":rows}));
        }
        if let Some(skip) = a[3]["skipNames"].as_array() {
            let set: HashSet<_> = skip.iter().map(strv).collect();
            entries.retain(|v| !set.contains(v.name.as_str()))
        }
        self.run(b, true, PathBuf::new(), entries).await
    }
    async fn downloads(&self, a: &Value, labels: Value) -> Reply {
        let b = required(&a[0])?;
        let root = Path::new(required(&a[2])?).canonicalize().map_err(io)?;
        let mut entries = vec![];
        let mut dirs = vec![];
        let mut overwrite = vec![];
        let mut targets = HashSet::new();
        for item in array(&a[1])? {
            let source = required(&item["name"])?;
            let base = required(&item["displayName"])?.trim_end_matches('/');
            if source.ends_with('/') {
                dirs.push(base.to_owned())
            }
            for name in self.cloud.names(b, source).await? {
                let relative = if source.ends_with('/') {
                    format!("{base}/{}", &name[source.len()..])
                } else {
                    base.to_string()
                };
                if name.ends_with('/') {
                    dirs.push(relative.trim_end_matches('/').to_owned());
                    continue;
                }
                let path = safe_path(&root, &relative)?;
                if !targets.insert(target_path(&path)) {
                    return Err("多个对象指向同一本地文件".into());
                }
                let replace = if path.try_exists().map_err(io)? {
                    overwrite.push(path.display().to_string());
                    Some(data::signature(&path)?)
                } else {
                    None
                };
                entries.push(Entry {
                    path,
                    name,
                    relative,
                    replace,
                    forbid_overwrite: false,
                });
            }
        }
        if !overwrite.is_empty() {
            let app = self.app.clone().ok_or("需要确认覆盖")?;
            let text = labels["message"]
                .as_str()
                .unwrap_or("下载目录中已有 {count} 个同名文件，是否覆盖？")
                .replace("{count}", &overwrite.len().to_string());
            let dialog = json!({"title":labels["title"],"message":format!("{text}\n{}",overwrite.iter().take(10).cloned().collect::<Vec<_>>().join("\n"))});
            if tokio::task::spawn_blocking(move || crate::native(&app, "confirm", dialog))
                .await
                .map_err(|e| e.to_string())??
                != true
            {
                return Ok(false.into());
            }
        }
        if self.cloud.cancel.is_cancelled() {
            return Ok(false.into());
        }
        for d in dirs {
            tokio::fs::create_dir_all(safe_path(&root, &d)?)
                .await
                .map_err(io)?
        }
        self.run(b, false, root, entries).await
    }
    pub async fn handle(&self, ch: &str, args: Value, labels: Value) -> Reply {
        match ch {
            "files:findUploadConflicts" | "files:upload" => self.uploads(ch, &args).await,
            "files:discardUploadPreparation" => {
                self.discard(required(&args[0])?);
                Ok(Value::Null)
            }
            "files:download" => self.downloads(&args, labels).await,
            _ => self.control(ch, required(&args[0])?).await,
        }
    }
}
