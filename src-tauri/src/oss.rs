use crate::{Reply, cloud::*};
use base64::{Engine, engine::general_purpose::STANDARD};
use chrono::{DateTime, Local, TimeZone, Utc};
use futures_util::{StreamExt, stream};
use md5::{Digest, Md5};
use serde_json::{Value, json};
use std::collections::HashSet;

pub fn escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('\r', "&#13;")
}
pub fn path(s: &str) -> Result<(&str, &str)> {
    let s = s
        .trim()
        .strip_prefix("oss://")
        .ok_or("OSS 路径格式不正确")?;
    let (b, p) = s.split_once('/').unwrap_or((s, ""));
    if b.is_empty() {
        return Err("Bucket 不能为空".into());
    }
    Ok((b, p))
}
pub fn marker(seen: &mut HashSet<String>, next: &str) -> Result<()> {
    if next.is_empty() || !seen.insert(next.to_owned()) {
        return Err("分页标记缺失或重复".into());
    }
    Ok(())
}
pub fn etag(r: &reqwest::Response) -> Result<String> {
    r.headers()
        .get("etag")
        .and_then(|v| v.to_str().ok())
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .ok_or("OSS 未返回对象 ETag".into())
}
fn editable(k: &str) -> bool {
    matches!(
        k,
        "content-type"
            | "content-encoding"
            | "content-language"
            | "content-disposition"
            | "cache-control"
            | "expires"
    ) || k.starts_with("x-oss-meta-")
}
fn group(item: &Value) -> String {
    if item["isDirectory"] == true {
        return "directories".into();
    }
    DateTime::parse_from_rfc3339(strv(&item["lastModified"]))
        .ok()
        .and_then(|d| {
            Local
                .from_local_datetime(&d.with_timezone(&Local).date_naive().and_hms_opt(0, 0, 0)?)
                .earliest()
        })
        .map(|t| t.timestamp_millis().to_string())
        .unwrap_or_else(|| "without-date".into())
}
fn scan(page: Value, keyword: &str) -> Reply {
    let keyword = keyword.trim().to_lowercase();
    let mut matched = vec![];
    let mut counts = FieldsCount::new();
    let mut dirs = 0;
    let entries = array(&page["objects"])?;
    for item in entries {
        if item["isDirectory"] == true {
            dirs += 1
        }
        if keyword.is_empty() {
            *counts.entry(group(item)).or_default() += 1;
        } else if strv(&item["displayName"]).to_lowercase().contains(&keyword) {
            matched.push(item)
        }
    }
    let mut result = json!({"matches":matched,"directories":dirs,"files":entries.len()-dirs,"nextMarker":page["nextMarker"],"isTruncated":page["isTruncated"]});
    if keyword.is_empty() {
        result["groupCounts"] = json!(counts)
    }
    Ok(result)
}
type FieldsCount = std::collections::HashMap<String, usize>;
fn parse_objects(body: &str, prefix: &str, previous: &str, flat: bool) -> Reply {
    let doc = xml(body)?;
    let root = doc.root_element();
    if !root.has_tag_name("ListBucketResult") {
        return Err("OSS 未返回对象列表".into());
    }
    let mut objects = vec![];
    for tag in ["CommonPrefixes", "Contents"] {
        for row in root.children().filter(|n| n.has_tag_name(tag)) {
            let name = field(row, if tag == "Contents" { "Key" } else { "Prefix" });
            let suffix = name.strip_prefix(prefix).ok_or("OSS 返回越界的对象路径")?;
            if name.is_empty() || (!flat && suffix.is_empty()) {
                continue;
            }
            let mut item = json!({"name":name,"displayName":suffix.trim_end_matches('/'),"size":field(row,"Size").parse::<u64>().unwrap_or(0),"isDirectory":name.ends_with('/')});
            for (from, to) in [
                ("LastModified", "lastModified"),
                ("ETag", "etag"),
                ("StorageClass", "storageClass"),
            ] {
                let v = field(row, from);
                if !v.is_empty() {
                    item[to] = v.into()
                }
            }
            let restore = field(row, "RestoreInfo");
            if !restore.is_empty() {
                let expiry = restore
                    .split_once("expiry-date=\"")
                    .and_then(|(_, s)| s.split_once('"'))
                    .map(|(s, _)| s);
                item["restoreInfo"] = json!({"ongoingRequest":restore.contains("ongoing-request=\"true\""),"expiryDate":expiry});
            }
            objects.push(item);
        }
    }
    let truncated = field(root, "IsTruncated") == "true";
    let next = field(root, "NextMarker");
    if truncated && (next.is_empty() || next == previous) {
        return Err("分页标记缺失或重复".into());
    }
    Ok(json!({"objects":objects,"isTruncated":truncated,"nextMarker":next}))
}
fn storage(body: &str) -> Reply {
    let doc = xml(body)?;
    let root = doc.root_element();
    let mut result = json!({});
    for k in [
        "Storage",
        "ObjectCount",
        "LastModifiedTime",
        "StandardStorage",
        "StandardObjectCount",
        "InfrequentAccessStorage",
        "InfrequentAccessObjectCount",
        "ArchiveStorage",
        "ArchiveObjectCount",
        "ColdArchiveStorage",
        "ColdArchiveObjectCount",
        "DeepColdArchiveStorage",
        "DeepColdArchiveObjectCount",
    ] {
        let key = format!("{}{}", k[..1].to_lowercase(), &k[1..]);
        let v = field(root, &k.replace("Storage", "RealStorage"))
            .parse::<u64>()
            .or_else(|_| field(root, k).parse())
            .unwrap_or_default();
        result[key] = v.into()
    }
    Ok(result)
}
impl Cloud {
    pub async fn text(&self, r: Request) -> Result<String> {
        self.send(r).await?.text().await.map_err(network)
    }
    pub async fn connect(&self) -> Reply {
        let auth = self.auth.read().unwrap().clone();
        let preset = strv(&auth["presetPath"]);
        if preset.is_empty() {
            return self.buckets().await;
        }
        let (b, p) = path(preset)?;
        if auth["endpointMode"] == "public" && self.buckets().await.is_err() {
            if self.cancel.is_cancelled() {
                return Err("账号已切换".into());
            }
            let r = self.request("GET", b, "")?;
            if let Ok(resp) = self
                .http
                .get(format!("{}?location", r.url()))
                .timeout(self.timeout())
                .send()
                .await
                && let Ok(body) = resp.text().await
                && let Ok(doc) = xml(&body)
            {
                let root = doc.root_element();
                let region = field(root, "Endpoint").trim_end_matches(".aliyuncs.com");
                let region = if root.has_tag_name("LocationConstraint") {
                    root.text().unwrap_or_default()
                } else {
                    region
                };
                if region.starts_with("oss-") {
                    self.regions
                        .write()
                        .unwrap()
                        .insert(b.into(), region.into());
                }
            }
        }
        self.page(b, p, "", 1, true).await?;
        Ok(
            json!([{"name":b,"region":self.regions.read().unwrap().get(b).cloned().unwrap_or_default()}]),
        )
    }
    pub async fn buckets(&self) -> Reply {
        let mut seen = HashSet::new();
        let mut next = String::new();
        let mut entries = vec![];
        loop {
            let mut r = self.request("GET", "", "")?;
            if !next.is_empty() {
                r = r.q("marker", &next)
            }
            let body = self.text(r).await?;
            let doc = xml(&body)?;
            let root = doc.root_element();
            if !root.has_tag_name("ListAllMyBucketsResult") {
                return Err("OSS 未返回 Bucket 列表，请检查 Endpoint 或预设路径".into());
            }
            for n in root.descendants().filter(|n| n.has_tag_name("Bucket")) {
                let name = field(n, "Name");
                let region = field(n, "Location");
                if !region.is_empty() {
                    self.regions
                        .write()
                        .unwrap()
                        .insert(name.into(), region.into());
                }
                entries.push(json!({"name":name,"region":region,"creationDate":field(n,"CreationDate"),"storageClass":field(n,"StorageClass")}));
            }
            if field(root, "IsTruncated") != "true" {
                break;
            }
            next = field(root, "NextMarker").into();
            marker(&mut seen, &next)?;
        }
        Ok(Value::Array(entries))
    }
    pub async fn page(&self, b: &str, p: &str, m: &str, size: usize, flat: bool) -> Reply {
        let mut r = self
            .request("GET", b, "")?
            .q("prefix", p)
            .q("max-keys", size);
        if !flat {
            r = r.q("delimiter", "/")
        }
        if !m.is_empty() {
            r = r.q("marker", m)
        }
        parse_objects(&self.text(r).await?, p, m, flat)
    }
    pub async fn names(&self, b: &str, p: &str) -> Result<Vec<String>> {
        if !p.ends_with('/') {
            return Ok(vec![p.into()]);
        }
        let mut names = vec![];
        let mut seen = HashSet::new();
        let mut m = String::new();
        loop {
            let page = self.page(b, p, &m, 1000, true).await?;
            for v in array(&page["objects"])? {
                names.push(required(&v["name"])?.into());
            }
            if page["isTruncated"] != true {
                break;
            }
            m = required(&page["nextMarker"])?.into();
            marker(&mut seen, &m)?;
        }
        Ok(names)
    }
    async fn delete(&self, b: &str, names: &[String]) -> Reply {
        for group in names.chunks(1000) {
            let mut body = String::from("<Delete><Quiet>false</Quiet>");
            for name in group {
                body.push_str(&format!("<Object><Key>{}</Key></Object>", escape(name)))
            }
            body.push_str("</Delete>");
            let digest = STANDARD.encode(Md5::digest(body.as_bytes()));
            let r = self
                .request("POST", b, "")?
                .q("delete", "")
                .h("Content-MD5", digest)
                .h("Content-Type", "application/xml");
            let response = self.body(r, body).await?.text().await.map_err(network)?;
            let doc = xml(&response)?;
            if doc
                .descendants()
                .filter(|n| n.has_tag_name("Deleted"))
                .count()
                != group.len()
            {
                return Err("部分对象未删除，请刷新后检查".into());
            }
        }
        Ok(Value::Null)
    }
    async fn move_items(
        &self,
        b: &str,
        target: &str,
        items: Vec<(&str, String)>,
        remove: bool,
    ) -> Reply {
        if target == b
            && items
                .iter()
                .any(|(from, to)| *from == to || from.ends_with('/') && to.starts_with(from))
        {
            return Err("目标路径不能与源路径相同或位于源目录内部".into());
        }
        let mut copied = vec![];
        for (from, to) in items {
            for name in self.names(b, from).await? {
                let destination = format!("{to}{}", &name[from.len()..]);
                let r = self
                    .request("PUT", target, &destination)?
                    .h("x-oss-copy-source", format!("/{b}/{}", encode(&name, true)))
                    .h("x-oss-forbid-overwrite", "true");
                let body = self.text(r).await.map_err(|e| {
                    if e.contains("FileAlreadyExists") {
                        "目标对象已存在，不能覆盖".into()
                    } else {
                        e
                    }
                })?;
                if !xml(&body)?.root_element().has_tag_name("CopyObjectResult") {
                    return Err("复制未确认，保留源对象".into());
                }
                copied.push(name);
            }
        }
        if remove {
            return self.delete(b, &copied).await;
        }
        Ok(Value::Null)
    }
    async fn multipart(&self, b: &str) -> Reply {
        let mut seen = HashSet::new();
        let mut key = String::new();
        let mut id = String::new();
        let mut uploads = vec![];
        loop {
            let mut r = self
                .request("GET", b, "")?
                .q("uploads", "")
                .q("max-uploads", 1000);
            if !key.is_empty() {
                r = r.q("key-marker", &key)
            }
            if !id.is_empty() {
                r = r.q("upload-id-marker", &id)
            }
            let body = self.text(r).await?;
            let doc = xml(&body)?;
            let root = doc.root_element();
            for n in root.children().filter(|n| n.has_tag_name("Upload")) {
                uploads.push(json!({"name":field(n,"Key"),"uploadId":field(n,"UploadId"),"initiated":field(n,"Initiated")}));
            }
            if field(root, "IsTruncated") != "true" {
                break;
            }
            key = field(root, "NextKeyMarker").into();
            id = field(root, "NextUploadIdMarker").into();
            if key.is_empty() && id.is_empty() {
                return Err("缺少分页标记".into());
            }
            marker(&mut seen, &json!([key, id]).to_string())?;
        }
        Ok(Value::Array(uploads))
    }
    pub async fn abort(&self, b: &str, key: &str, id: &str) -> Reply {
        self.send(self.request("DELETE", b, key)?.q("uploadId", id))
            .await?;
        Ok(Value::Null)
    }
    async fn abort_batch(&self, b: &str, items: &[Value]) -> Reply {
        let wanted: HashSet<_> = items
            .iter()
            .map(|v| json!([v["name"], v["uploadId"]]))
            .collect();
        let cutoff = Utc::now() - chrono::Duration::hours(1);
        let current = self.multipart(b).await?;
        let eligible = array(&current)?
            .iter()
            .filter(|v| {
                wanted.contains(&json!([v["name"], v["uploadId"]]))
                    && DateTime::parse_from_rfc3339(strv(&v["initiated"])).is_ok_and(|d| d < cutoff)
            })
            .cloned()
            .collect::<Vec<_>>();
        let mut aborted = 0usize;
        let mut failed = vec![];
        let mut jobs = stream::iter(eligible.into_iter().map(|v| async move {
            let r = self.abort(b, strv(&v["name"]), strv(&v["uploadId"])).await;
            (v, r)
        }))
        .buffer_unordered(3);
        while let Some((v, r)) = jobs.next().await {
            match r {
                Ok(_) => aborted += 1,
                Err(e) if e.contains("NoSuchUpload") => {}
                Err(e) => {
                    let mut row = v.clone();
                    row["error"] = e.into();
                    failed.push(row)
                }
            }
        }
        Ok(
            json!({"aborted":aborted,"failed":failed,"skipped":wanted.len().saturating_sub(aborted+failed.len())}),
        )
    }
    async fn edit(&self, ch: &str, b: &str, key: &str, a: &Value) -> Reply {
        let _guard = self.edits.lock().await;
        let current = self.send(self.request("HEAD", b, key)?).await?;
        let mut headers = Fields::new();
        let mut metadata = Fields::new();
        for (k, v) in current.headers() {
            let v = String::from_utf8_lossy(v.as_bytes()).into_owned();
            if ch == "objects:details"
                && let Some(s) = k.as_str().strip_prefix("x-oss-meta-")
            {
                metadata.insert(s.into(), v);
                continue;
            }
            headers.insert(k.to_string(), v);
        }
        if ch == "objects:details" {
            return Ok(json!({"headers":headers,"metadata":metadata}));
        }
        let tag = etag(&current)?;
        let mut r = self.request("PUT", b, key)?;
        headers.retain(|k, _| editable(k));
        if ch == "objects:setHeaders" {
            for (k, v) in a[2].as_object().ok_or("无效 HTTP 头")? {
                let k = k.to_lowercase();
                if !editable(&k) {
                    return Err("不支持的 HTTP 头".into());
                }
                if v.is_null() {
                    headers.remove(&k);
                } else {
                    headers.insert(k, v.as_str().ok_or("无效 HTTP 头")?.into());
                }
            }
            r = r
                .h("x-oss-copy-source", format!("/{b}/{}", encode(key, true)))
                .h("x-oss-copy-source-if-match", tag)
                .h("x-oss-metadata-directive", "REPLACE");
            for (k, v) in headers {
                r = r.h(&k, v)
            }
            let body = self.text(r).await?;
            if !xml(&body)?.root_element().has_tag_name("CopyObjectResult") {
                return Err("修改 HTTP 头失败".into());
            }
            return Ok(Value::Null);
        }
        if a[3] != tag {
            return Err("对象已被其他位置修改，请重新打开后再保存".into());
        }
        for (k, v) in headers {
            r = r.h(&k, v)
        }
        let saved = self
            .body(
                r.h("if-match", tag),
                a[2].as_str().ok_or("无效文本")?.to_owned(),
            )
            .await?;
        Ok(etag(&saved)?.into())
    }
    pub async fn oss(&self, ch: &str, a: &Value) -> Reply {
        if ch == "buckets:list" {
            return self.buckets().await;
        }
        let b = required(&a[0])?;
        let key = strv(&a[1]);
        let arg = strv(&a[2]);
        match ch {
            "buckets:getStorageStat" => {
                return storage(&self.text(self.request("GET", b, "")?.q("stat", "")).await?);
            }
            "buckets:getAcl" => {
                let body = self.text(self.request("GET", b, "")?.q("acl", "")).await?;
                return Ok(xml(&body)?
                    .descendants()
                    .find(|n| n.has_tag_name("Grant"))
                    .and_then(|n| n.text())
                    .ok_or("缺少 ACL")?
                    .into());
            }
            "buckets:create" => {
                let region = required(&a[1])?;
                self.regions
                    .write()
                    .unwrap()
                    .insert(b.into(), region.into());
                let r = self
                    .send(self.request("PUT", b, "")?.h("x-oss-acl", arg))
                    .await;
                if r.is_err() {
                    self.regions.write().unwrap().remove(b);
                }
                r?;
            }
            "buckets:remove" => {
                self.send(self.request("DELETE", b, "")?).await?;
                self.regions.write().unwrap().remove(b);
            }
            "buckets:setAcl" => {
                self.send(self.request("PUT", b, "")?.q("acl", "").h("x-oss-acl", key))
                    .await?;
            }
            "buckets:listMultipart" => return self.multipart(b).await,
            "buckets:abortMultipart" => {
                return self.abort(b, required(&a[1])?, required(&a[2])?).await;
            }
            "buckets:abortMultipartBatch" => return self.abort_batch(b, array(&a[1])?).await,
            "objects:list" => {
                return self
                    .page(
                        b,
                        key,
                        arg,
                        self.setting("listPageSize", 500).clamp(10, 1000),
                        false,
                    )
                    .await;
            }
            "objects:scan" => return scan(self.page(b, key, arg, 1000, false).await?, strv(&a[3])),
            "objects:createFolder" => {
                let mut folder = required(&a[1])?.to_owned();
                if !folder.ends_with('/') {
                    folder.push('/');
                }
                self.send(
                    self.request("PUT", b, &folder)?
                        .h("x-oss-forbid-overwrite", "true"),
                )
                .await?;
            }
            "objects:remove" => {
                let mut names = vec![];
                for v in array(&a[1])? {
                    names.extend(self.names(b, required(v)?).await?)
                }
                names.sort();
                names.dedup();
                return self.delete(b, &names).await;
            }
            "objects:copy" | "objects:move" => {
                return self
                    .move_items(
                        b,
                        b,
                        vec![(required(&a[1])?, required(&a[2])?.to_owned())],
                        ch == "objects:move",
                    )
                    .await;
            }
            "objects:transfer" => {
                let (target, p) = path(arg)?;
                let mut items = vec![];
                for v in array(&a[1])? {
                    let name = required(&v["name"])?;
                    let root = format!(
                        "{p}{}{}{}",
                        if p.is_empty() || p.ends_with('/') {
                            ""
                        } else {
                            "/"
                        },
                        required(&v["displayName"])?.trim_end_matches('/'),
                        if name.ends_with('/') { "/" } else { "" }
                    );
                    items.push((name, root));
                }
                return self.move_items(b, target, items, a[3] == true).await;
            }
            "objects:setAcl" => {
                self.send(
                    self.request("PUT", b, required(&a[1])?)?
                        .q("acl", "")
                        .h("x-oss-object-acl", arg),
                )
                .await?;
            }
            "objects:isPublic" => {
                let r = self.request("HEAD", b, key)?;
                return Ok(json!(
                    self.http
                        .head(r.url())
                        .header("cache-control", "no-cache")
                        .timeout(self.timeout())
                        .send()
                        .await
                        .is_ok_and(|r| r.status().is_success())
                ));
            }
            "objects:details" | "objects:setHeaders" | "objects:saveText" => {
                return self.edit(ch, b, required(&a[1])?, a).await;
            }
            "objects:signedUrl" => {
                return self
                    .presign(b, key, a[2].as_u64().unwrap_or(0), strv(&a[3]))
                    .map(Value::String);
            }
            "objects:signedUrls" => {
                let names = array(&a[1])?;
                if names.is_empty() {
                    return Err("请选择文件".into());
                }
                return names
                    .iter()
                    .map(|n| {
                        self.presign(b, required(n)?, a[2].as_u64().unwrap_or(0), "")
                            .map(Value::String)
                    })
                    .collect::<Result<Vec<_>>>()
                    .map(Value::Array);
            }
            "objects:defaultBaseUrl" => {
                return Ok(self.request("GET", b, "")?.url().into());
            }
            "objects:readText" => {
                const LIMIT: usize = 5 * 1024 * 1024;
                const TOO_LARGE: &str = "文本预览最大支持 5 MB，请下载后查看。";
                let mut response = self.send(self.request("GET", b, required(&a[1])?)?).await?;
                let tag = etag(&response)?;
                if response.content_length().is_some_and(|n| n > LIMIT as u64) {
                    return Err(TOO_LARGE.into());
                }
                let mut bytes = Vec::new();
                while let Some(chunk) = response.chunk().await.map_err(network)? {
                    if chunk.len() > LIMIT - bytes.len() {
                        return Err(TOO_LARGE.into());
                    }
                    bytes.extend_from_slice(&chunk);
                }
                let content = String::from_utf8(bytes)
                    .map_err(|_| "文件不是有效的 UTF-8 文本，请下载后查看。")?;
                return Ok(json!({"content":content,"etag":tag}));
            }
            "objects:imageDimensions" => {
                let v: Value = self
                    .send(
                        self.request("GET", b, key)?
                            .q("x-oss-process", "image/info"),
                    )
                    .await?
                    .json()
                    .await
                    .map_err(network)?;
                let dimension = |k: &str| {
                    strv(&v[k]["value"])
                        .parse::<u64>()
                        .ok()
                        .filter(|s| *s > 0)
                        .ok_or("无效图片尺寸")
                };
                return Ok(
                    json!({"width":dimension("ImageWidth")?,"height":dimension("ImageHeight")?}),
                );
            }
            "objects:createSymlink" => {
                self.send(
                    self.request("PUT", b, required(&a[1])?)?
                        .q("symlink", "")
                        .h("x-oss-forbid-overwrite", "true")
                        .h("x-oss-symlink-target", encode(required(&a[2])?, true)),
                )
                .await?;
            }
            "objects:restore" => {
                let days = a[2].as_u64().ok_or("无效天数")?;
                for v in array(&a[1])? {
                    let name = required(v)?;
                    if !name.ends_with('/') {
                        self.body(
                            self.request("POST", b, name)?
                                .q("restore", "")
                                .h("content-type", "application/xml"),
                            format!("<RestoreRequest><Days>{days}</Days></RestoreRequest>"),
                        )
                        .await?;
                    }
                }
            }
            "objects:domains" => {
                let body = self
                    .text(self.request("GET", b, "")?.q("cname", ""))
                    .await?;
                return Ok(json!(
                    xml(&body)?
                        .descendants()
                        .filter(|n| n.has_tag_name("Cname"))
                        .map(|n| field(n, "Domain"))
                        .filter(|s| !s.is_empty())
                        .collect::<Vec<_>>()
                ));
            }
            _ => return Err("不支持的 OSS 操作".into()),
        }
        Ok(Value::Null)
    }
}
