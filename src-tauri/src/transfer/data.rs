use super::*;
use crate::{
    oss::{escape, etag},
    profiles::atomic,
};
use std::collections::BTreeMap;
use tokio::{
    fs::{self, File},
    io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt},
};
use tokio_util::io::ReaderStream;

async fn read(path: &Path) -> Value {
    match fs::read(path).await {
        Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or_default(),
        Err(_) => Value::Null,
    }
}
async fn store(path: &Path, value: Value) -> Result<()> {
    let path = path.to_owned();
    tokio::task::spawn_blocking(move || atomic(&path, &value))
        .await
        .map_err(|e| e.to_string())?
}
pub(super) fn signature(path: &Path) -> Result<Value> {
    let m = local_file(path)?;
    Ok(json!([
        m.len(),
        m.modified()
            .map_err(io)?
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos() as u64,
        m.created()
            .ok()
            .and_then(|d| d.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_nanos() as u64)
    ]))
}
fn owned_partial(parent: &Path, saved: &Value) -> Option<PathBuf> {
    let id = Uuid::parse_str(strv(&saved["id"])).ok()?;
    let path = parent.join(format!(".oss-{id}.part"));
    let m = local_file(&path).ok()?;
    if m.len() != saved["size"].as_u64()? || saved["stamp"] != signature(&path).ok()?[2] {
        return None;
    }
    Some(path)
}
impl Transfers {
    fn parallel(&self) -> usize {
        self.cloud.setting("multipartParallel", 5).clamp(1, 10)
    }
    fn chunk(&self, size: u64) -> u64 {
        let configured = self.cloud.setting("partSizeMb", 10).clamp(1, 1024) as u64 * 1024 * 1024;
        configured.max(size.div_ceil(10000))
    }
    fn checkpoint(&self, j: &Job) -> PathBuf {
        let auth = self.cloud.auth.read().unwrap();
        let id = sha(&json!([
            auth["endpoint"],
            auth["accessKeyId"],
            j.batch.bucket,
            j.entry.name,
            target_path(&j.entry.path)
        ])
        .to_string());
        self.root
            .join(format!("{}-checkpoints", j.direction()))
            .join(format!("{id}.json"))
    }
    async fn retry<F, T, Fut>(&self, mut op: F) -> Result<T>
    where
        F: FnMut() -> Fut,
        Fut: Future<Output = Result<T>> + Send,
    {
        let retries = self.cloud.setting("retryTimes", 5).min(10);
        for i in 0..retries {
            match op().await {
                Err(e) if retryable(&e) => self.cloud.backoff(i).await?,
                r => return r,
            }
        }
        op().await
    }
    async fn put(
        &self,
        j: &Job,
        start: u64,
        length: u64,
        part: Option<(&str, u64)>,
    ) -> Result<String> {
        let mut r = self
            .cloud
            .request("PUT", &j.batch.bucket, &j.entry.name)?
            .h("content-length", length);
        if let Some((id, n)) = part {
            r = r.q("uploadId", id).q("partNumber", n)
        } else {
            if j.entry.forbid_overwrite {
                r = r.h("x-oss-forbid-overwrite", "true");
            }
            r = r.h(
                "content-type",
                mime_guess::from_path(&j.entry.path).first_or_octet_stream(),
            )
        }
        let mut f = File::open(&j.entry.path).await.map_err(io)?;
        f.seek(std::io::SeekFrom::Start(start)).await.map_err(io)?;
        let meter = j.meter.clone();
        let mut sent = 0;
        let stream =
            ReaderStream::with_capacity(f.take(length), 128 * 1024).inspect_ok(move |chunk| {
                sent += chunk.len() as u64;
                meter.lock().unwrap().positions.insert(start, sent);
            });
        let response = self
            .cloud
            .body(r, reqwest::Body::wrap_stream(stream))
            .await?;
        etag(&response)
    }
    pub(super) async fn upload(&self, j: &Job, restart: bool) -> Result<()> {
        let b = &j.batch.bucket;
        let key = &j.entry.name;
        if key.ends_with('/') {
            let r = self.cloud.request("PUT", b, key)?;
            if j.entry.forbid_overwrite {
                match self.cloud.send(r.h("x-oss-forbid-overwrite", "true")).await {
                    Err(e) if e == "HTTP 409 FileAlreadyExists" => return Ok(()),
                    result => result?,
                };
            } else {
                self.cloud.send(r).await?;
            }
            return Ok(());
        }
        let stamp = signature(&j.entry.path)?;
        let size = stamp[0].as_u64().unwrap();
        let chunk = self.chunk(size);
        if size <= chunk {
            j.reset_meter(size, size);
            self.retry(|| self.put(j, 0, size, None)).await?;
            if stamp != signature(&j.entry.path)? {
                return Err("上传期间本地文件已修改，请核对远端内容".into());
            }
            return Ok(());
        }
        let path = self.checkpoint(j);
        let mut saved = read(&path).await;
        if restart || saved["stamp"] != stamp || saved["chunk"] != chunk {
            if let Some(id) = saved["uploadId"].as_str() {
                match self.cloud.abort(b, key, id).await {
                    Err(e) if !e.contains("NoSuchUpload") => return Err(e),
                    _ => {}
                }
            }
            saved = Value::Null;
        }
        for attempt in 0..2 {
            let resumed = saved["uploadId"].is_string();
            let id = if resumed {
                required(&saved["uploadId"])?.to_owned()
            } else {
                let r = self.cloud.request("POST", b, key)?.q("uploads", "").h(
                    "content-type",
                    mime_guess::from_path(&j.entry.path).first_or_octet_stream(),
                );
                let body = self.cloud.text(r).await?;
                let id = field(xml(&body)?.root_element(), "UploadId").to_owned();
                if id.is_empty() {
                    return Err("OSS 未返回上传 ID".into());
                }
                saved = json!({"stamp":stamp,"chunk":chunk,"uploadId":id,"parts":{}});
                store(&path, saved.clone()).await?;
                id
            };
            let count = size.div_ceil(chunk);
            let mut parts: BTreeMap<u64, String> =
                serde_json::from_value(saved["parts"].clone()).unwrap_or_default();
            parts.retain(|n, t| *n > 0 && *n <= count && !t.is_empty());
            let pending: Vec<_> = (1..=count).filter(|n| !parts.contains_key(n)).collect();
            j.reset_meter(
                size,
                pending
                    .iter()
                    .map(|n| chunk.min(size - (*n - 1) * chunk))
                    .sum(),
            );
            let mut requests = stream::iter(pending.into_iter().map(|n| {
                let id = &id;
                async move {
                    let start = (n - 1) * chunk;
                    let length = (size - start).min(chunk);
                    self.retry(|| self.put(j, start, length, Some((id, n))))
                        .await
                        .map(|tag| (n, tag))
                }
            }))
            .buffer_unordered(self.parallel());
            let mut stale = false;
            while let Some(r) = requests.next().await {
                let (n, tag) = match r {
                    Err(e) if resumed && attempt == 0 && e.contains("NoSuchUpload") => {
                        stale = true;
                        break;
                    }
                    result => result?,
                };
                parts.insert(n, tag);
                saved["parts"] = json!(parts);
                store(&path, saved.clone()).await?;
            }
            if stale {
                saved = Value::Null;
                continue;
            }
            if signature(&j.entry.path)? != stamp {
                return Err("上传期间本地文件已修改，已停止合并分片".into());
            }
            let mut body = String::from("<CompleteMultipartUpload>");
            for (n, tag) in parts {
                body.push_str(&format!(
                    "<Part><PartNumber>{n}</PartNumber><ETag>{}</ETag></Part>",
                    escape(&tag)
                ))
            }
            body.push_str("</CompleteMultipartUpload>");
            let mut r = self
                .cloud
                .request("POST", b, key)?
                .q("uploadId", &id)
                .h("content-type", "application/xml");
            if j.entry.forbid_overwrite {
                r = r.h("x-oss-forbid-overwrite", "true");
            }
            let response = self
                .cloud
                .body(r, body)
                .await
                .map_err(|e| {
                    if e.contains("NoSuchUpload") {
                        "上传会话已失效，请核对远端对象后再重新上传".into()
                    } else {
                        e
                    }
                })?
                .text()
                .await
                .map_err(network)?;
            if !xml(&response)?
                .root_element()
                .has_tag_name("CompleteMultipartUploadResult")
            {
                return Err("合并结果未确认，请检查远端文件".into());
            }
            let _ = fs::remove_file(&path).await;
            return Ok(());
        }
        Err("上传会话失效".into())
    }
    async fn get_range(
        &self,
        j: &Job,
        temp: &Path,
        tag: &str,
        size: u64,
        start: u64,
        end: u64,
    ) -> Result<()> {
        let r = self
            .cloud
            .request("GET", &j.batch.bucket, &j.entry.name)?
            .h("if-match", tag)
            .h("range", format!("bytes={start}-{end}"));
        let response = self.cloud.send(r).await?;
        let expected = format!("bytes {start}-{end}/{size}");
        let full = start == 0 && end + 1 == size && response.status() == 200;
        let partial = response.status() == 206
            && response
                .headers()
                .get("content-range")
                .and_then(|s| s.to_str().ok())
                == Some(&expected);
        if etag(&response)? != tag || !(full || partial) {
            return Err("下载分段或 ETag 与远端对象不一致".into());
        }
        local_file(temp)?;
        let mut file = File::options().write(true).open(temp).await.map_err(io)?;
        file.seek(std::io::SeekFrom::Start(start))
            .await
            .map_err(io)?;
        let mut bytes = response.bytes_stream();
        let mut left = end - start + 1;
        while let Some(part) = bytes.next().await {
            let part = part.map_err(|_| "传输中断")?;
            left = left
                .checked_sub(part.len() as u64)
                .ok_or("下载分段长度越界")?;
            file.write_all(&part).await.map_err(io)?;
            j.meter
                .lock()
                .unwrap()
                .positions
                .insert(start, end - start + 1 - left);
        }
        if left != 0 {
            return Err("传输中断，分段不完整".into());
        }
        file.flush().await.map_err(io)?;
        file.sync_data().await.map_err(io)
    }
    pub(super) async fn download(&self, j: &Job) -> Result<()> {
        let target = safe_path(&j.batch.root, &j.entry.relative)?;
        let parent = target.parent().ok_or("无效路径")?;
        fs::create_dir_all(parent).await.map_err(io)?;
        safe_path(&j.batch.root, &j.entry.relative)?;
        let response = self
            .cloud
            .send(self.cloud.request("HEAD", &j.batch.bucket, &j.entry.name)?)
            .await?;
        let size = response
            .headers()
            .get("content-length")
            .and_then(|v| v.to_str().ok()?.parse::<u64>().ok())
            .ok_or("OSS 返回的对象大小无效")?;
        let tag = etag(&response)?;
        let chunk = self.chunk(size);
        // One-range downloads have no intermediate ranges to checkpoint.
        if size <= chunk {
            j.reset_meter(size, size);
            let temp = tempfile::Builder::new()
                .prefix(".oss-")
                .suffix(".part")
                .tempfile_in(parent)
                .map_err(io)?
                .into_temp_path();
            if size != 0 {
                self.retry(|| self.get_range(j, &temp, &tag, size, 0, size - 1))
                    .await?;
            }
            return commit(j, temp, false);
        }
        let path = self.checkpoint(j);
        let mut saved = read(&path).await;
        let partial = owned_partial(parent, &saved);
        let count = size.div_ceil(chunk);
        let mut done =
            serde_json::from_value::<HashSet<u64>>(saved["done"].clone()).unwrap_or_default();
        let temp = if let Some(path) = partial.as_ref().filter(|_| {
            saved["size"] == size
                && saved["etag"] == tag
                && saved["chunk"] == chunk
                && done.iter().all(|i| *i < count)
        }) {
            path.clone()
        } else {
            done.clear();
            let id = Uuid::new_v4();
            let temp = parent.join(format!(".oss-{id}.part"));
            let file = File::create_new(&temp).await.map_err(io)?;
            file.set_len(size).await.map_err(io)?;
            drop(file);
            saved = json!({"id":id.to_string(),"size":size,"etag":tag,"chunk":chunk,"done":[],"stamp":signature(&temp)?[2]});
            store(&path, saved.clone()).await?;
            if let Some(old) = partial {
                let _ = fs::remove_file(old).await;
            }
            temp
        };
        let pending: Vec<_> = (0..count).filter(|n| !done.contains(n)).collect();
        j.reset_meter(
            size,
            pending.iter().map(|n| chunk.min(size - *n * chunk)).sum(),
        );
        let mut requests = stream::iter(pending.into_iter().map(|n| {
            let tag = &tag;
            let temp = &temp;
            async move {
                let start = n * chunk;
                let end = (start + chunk).min(size) - 1;
                self.retry(|| self.get_range(j, temp, tag, size, start, end))
                    .await
                    .map(|_| n)
            }
        }))
        .buffer_unordered(self.parallel());
        while let Some(n) = requests.try_next().await? {
            done.insert(n);
            saved["done"] = json!(done);
            store(&path, saved.clone()).await?;
        }
        safe_path(&j.batch.root, &j.entry.relative)?;
        if owned_partial(parent, &saved).as_ref() != Some(&temp) {
            return Err("临时文件已被替换".into());
        }
        let part = tempfile::TempPath::try_from_path(&temp).map_err(io)?;
        commit(j, part, true)?;
        let _ = fs::remove_file(&path).await;
        Ok(())
    }
}

fn commit(j: &Job, part: tempfile::TempPath, resumable: bool) -> Result<()> {
    let target = safe_path(&j.batch.root, &j.entry.relative)?;
    let result = if let Some(before) = &j.entry.replace {
        if signature(&target)? != *before {
            if resumable {
                let _ = part.keep();
            }
            return Err("本地文件已在确认后发生变化，未覆盖".into());
        }
        part.persist(&target)
    } else {
        part.persist_noclobber(&target)
    };
    result.map_err(|e| {
        if resumable {
            let _ = e.path.keep();
        }
        io(e.error)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    fn job(root: &Path) -> Job {
        let root = root.canonicalize().unwrap();
        Job {
            batch: Arc::new(Batch {
                root: root.clone(),
                upload: false,
                total: 1,
                done: AtomicUsize::new(0),
                id: "batch".into(),
                bucket: "bucket".into(),
            }),
            entry: Entry {
                path: root.join("file"),
                name: "file".into(),
                relative: "file".into(),
                replace: None,
                forbid_overwrite: false,
            },
            id: "job".into(),
            cancel: Default::default(),
            meter: Default::default(),
            failed: AtomicBool::new(false),
            progress: Mutex::new((0., Instant::now())),
        }
    }
    #[test]
    fn protect_new_and_changed_destinations() {
        let root = tempfile::tempdir().unwrap();
        let mut j = job(root.path());
        let target = &j.entry.path;
        let part = || {
            let path = tempfile::NamedTempFile::new_in(root.path())
                .unwrap()
                .into_temp_path();
            std::fs::write(&path, b"downloaded").unwrap();
            path
        };
        std::fs::write(target, "new").unwrap();
        assert!(commit(&j, part(), false).is_err());
        assert_eq!(std::fs::read_to_string(target).unwrap(), "new");
        j.entry.replace = Some(signature(target).unwrap());
        std::fs::write(target, "changed").unwrap();
        assert!(commit(&j, part(), false).is_err());
        assert_eq!(std::fs::read_to_string(target).unwrap(), "changed");
        j.entry.replace = Some(signature(target).unwrap());
        commit(&j, part(), false).unwrap();
        assert_eq!(std::fs::read_to_string(target).unwrap(), "downloaded");
    }
    #[test]
    fn invalid_partial_is_never_owned() {
        let root = tempfile::tempdir().unwrap();
        let id = Uuid::new_v4();
        let path = root.path().join(format!(".oss-{id}.part"));
        std::fs::write(&path, "other").unwrap();
        for owner in [
            json!({"id":"../file","size":5}),
            json!({"id":id.to_string(),"size":5,"stamp":"invalid"}),
            json!({"id":id.to_string(),"size":6}),
        ] {
            assert!(owned_partial(root.path(), &owner).is_none());
        }
        assert_eq!(std::fs::read_to_string(path).unwrap(), "other")
    }
    #[test]
    fn byte_progress_tracks_resumed_and_retried_ranges() {
        let root = tempfile::tempdir().unwrap();
        let j = job(root.path());
        j.reset_meter(100, 80);
        let mut meter = j.meter.lock().unwrap();
        meter.positions.insert(20, 25);
        meter.positions.insert(60, 30);
        assert_eq!(meter.fraction(), 0.75);
        meter.positions.insert(60, 5);
        assert_eq!(meter.fraction(), 0.5);
    }
}
