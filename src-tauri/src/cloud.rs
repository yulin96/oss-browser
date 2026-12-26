use chrono::Utc;
use hmac::{Hmac, Mac};
use reqwest::{Client, Response, Url};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashMap},
    sync::{Arc, RwLock},
    time::Duration,
};
use tokio_util::sync::CancellationToken;
pub type Result<T> = std::result::Result<T, String>;
pub type Fields = BTreeMap<String, String>;
pub fn strv(v: &Value) -> &str {
    v.as_str().unwrap_or_default()
}
pub fn required(v: &Value) -> Result<&str> {
    v.as_str()
        .filter(|s| !s.is_empty())
        .ok_or("缺少必要参数".into())
}
pub fn array(v: &Value) -> Result<&[Value]> {
    v.as_array()
        .map(Vec::as_slice)
        .ok_or("参数必须为数组".into())
}
pub fn network(e: reqwest::Error) -> String {
    e.without_url().to_string()
}
pub fn sha(s: &str) -> String {
    hex::encode(Sha256::digest(s.as_bytes()))
}
pub fn mac(key: &[u8], data: &str) -> Vec<u8> {
    let mut h = Hmac::<Sha256>::new_from_slice(key).expect("HMAC key");
    h.update(data.as_bytes());
    h.finalize().into_bytes().to_vec()
}
pub fn encode(s: &str, path: bool) -> String {
    use std::fmt::Write;
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) || path && b == b'/' {
            out.push(b as char)
        } else {
            write!(&mut out, "%{b:02X}").unwrap()
        }
    }
    out
}
pub fn query(fields: &Fields, oss: bool) -> String {
    let mut pairs: Vec<_> = fields
        .iter()
        .map(|(k, v)| (encode(k, false), encode(v, false)))
        .collect();
    pairs.sort();
    pairs
        .into_iter()
        .map(|(k, v)| {
            if v.is_empty() && oss {
                k
            } else {
                format!("{k}={v}")
            }
        })
        .collect::<Vec<_>>()
        .join("&")
}
pub fn canonical(headers: &Fields) -> String {
    headers
        .iter()
        .map(|(k, v)| format!("{k}:{}\n", v.trim()))
        .collect()
}
pub fn client() -> Result<Client> {
    let builder = Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(15))
        .pool_max_idle_per_host(20);
    // Local test servers must not go through system or environment proxies.
    #[cfg(test)]
    let builder = builder.no_proxy();
    builder.build().map_err(network)
}
pub struct Cloud {
    pub http: Client,
    pub auth: RwLock<Value>,
    pub regions: RwLock<HashMap<String, String>>,
    pub settings: Arc<RwLock<Value>>,
    pub cancel: CancellationToken,
    pub edits: tokio::sync::Mutex<()>,
}
pub struct Request {
    method: String,
    resource: String,
    url: String,
    region: String,
    headers: Fields,
    params: Fields,
}
impl Cloud {
    pub fn new(
        http: Client,
        auth: Value,
        settings: Arc<RwLock<Value>>,
        cancel: CancellationToken,
    ) -> Self {
        Self {
            http,
            auth: RwLock::new(auth),
            regions: Default::default(),
            settings,
            cancel,
            edits: Default::default(),
        }
    }
    pub fn setting(&self, key: &str, default: u64) -> usize {
        self.settings.read().unwrap()[key]
            .as_u64()
            .unwrap_or(default) as usize
    }
    pub fn timeout(&self) -> Duration {
        Duration::from_secs(self.setting("timeoutSeconds", 60).clamp(10, 86400) as u64)
    }
    pub fn request(&self, method: &str, bucket: &str, key: &str) -> Result<Request> {
        if !bucket.is_empty()
            && !bucket
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        {
            return Err("无效 Bucket".into());
        }
        if key.split('/').any(|s| matches!(s, "." | "..")) {
            return Err("对象路径含有无法安全发送的相对路径".into());
        }
        let auth = self.auth.read().unwrap();
        let mode = strv(&auth["endpointMode"]);
        let endpoint = required(&auth["endpoint"])?.trim().trim_end_matches('/');
        let host = endpoint.split_once("://").map_or(endpoint, |(_, s)| s);
        if host.contains(['/', '?', '#', '@', '\\']) {
            return Err("无效 Endpoint".into());
        }
        let cached = self.regions.read().unwrap().get(bucket).cloned();
        let region = cached
            .as_deref()
            .or_else(|| auth["region"].as_str().filter(|s| !s.is_empty()))
            .or_else(|| host.split('.').find(|p| p.starts_with("oss-")))
            .unwrap_or("oss-cn-hangzhou")
            .trim_start_matches("oss-")
            .trim_end_matches("-internal")
            .to_owned();
        if !region
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        {
            return Err("无效地域".into());
        }
        let host = if cached.is_some() && matches!(mode, "public" | "private") {
            let suffix = if mode == "private" { "-internal" } else { "" };
            format!("oss-{region}{suffix}.aliyuncs.com")
        } else {
            host.to_owned()
        };
        let scheme = if auth["secure"] == true {
            "https"
        } else {
            "http"
        };
        let key = encode(key, true);
        let resource = if bucket.is_empty() {
            "/".into()
        } else {
            format!("/{bucket}/{key}")
        };
        let base = Url::parse(&format!("{scheme}://{host}")).map_err(|_| "无效 Endpoint")?;
        let url = if bucket.is_empty() || mode == "cname" {
            format!("{scheme}://{host}/{key}")
        } else if base.domain().is_none() || base.domain() == Some("localhost") {
            format!("{scheme}://{host}{resource}")
        } else {
            format!("{scheme}://{bucket}.{host}/{key}")
        };
        Ok(Request {
            method: method.into(),
            resource,
            url,
            region,
            headers: Fields::new(),
            params: Fields::new(),
        })
    }
    pub async fn send(&self, r: Request) -> Result<Response> {
        self.body(r, reqwest::Body::default()).await
    }
    pub async fn body(&self, r: Request, body: impl Into<reqwest::Body>) -> Result<Response> {
        let body = body.into();
        let retries =
            if matches!(r.method.as_str(), "GET" | "HEAD") && !r.headers.contains_key("range") {
                self.setting("retryTimes", 5).min(10)
            } else {
                0
            };
        let (url, headers) = r.sign(
            &self.auth.read().unwrap(),
            &Utc::now().format("%Y%m%dT%H%M%SZ").to_string(),
            None,
        )?;
        let mut builder = self
            .http
            .request(r.method.parse().map_err(|_| "无效请求方法")?, url)
            .timeout(self.timeout());
        if matches!(r.method.as_str(), "PUT" | "POST")
            && !headers.contains_key("content-length")
            && let Some(bytes) = body.as_bytes()
        {
            builder = builder.header("content-length", bytes.len());
        }
        builder = builder.body(body);
        for (k, v) in headers {
            builder = builder.header(k, v)
        }
        for attempt in 0..retries {
            let Some(req) = builder.try_clone() else {
                break;
            };
            let result = self.execute(req).await;
            if !result.as_ref().is_err_and(|e| retryable(e)) {
                return result;
            }
            self.backoff(attempt).await?;
        }
        self.execute(builder).await
    }
    pub async fn backoff(&self, attempt: usize) -> Result<()> {
        tokio::select! {_=self.cancel.cancelled()=>Err("账号已切换".into()),_=tokio::time::sleep(Duration::from_millis(250<<attempt.min(4)))=>Ok(())}
    }
    pub async fn execute(&self, req: reqwest::RequestBuilder) -> Result<Response> {
        let response = tokio::select! {biased;_=self.cancel.cancelled()=>return Err("账号已切换".into()),r=req.send()=>r.map_err(|e|format!("网络请求失败 {}",network(e)))?};
        check(response).await
    }
    pub fn presign(&self, b: &str, key: &str, expires: u64, process: &str) -> Result<String> {
        let limit = if strv(&self.auth.read().unwrap()["stsToken"]).is_empty() {
            604800
        } else {
            43200
        };
        if !(1..=limit).contains(&expires) || key.is_empty() {
            return Err(format!("链接有效期应为 1 至 {limit} 秒"));
        }
        let mut r = self.request("GET", b, key)?;
        if !process.is_empty() {
            r = r.q("x-oss-process", process)
        }
        r.sign(
            &self.auth.read().unwrap(),
            &Utc::now().format("%Y%m%dT%H%M%SZ").to_string(),
            Some(expires),
        )
        .map(|v| v.0)
    }
}
pub fn retryable(e: &str) -> bool {
    [
        "网络请求失败",
        "HTTP 5",
        "HTTP 429",
        "HTTP 408",
        "RequestTimeout",
        "SlowDown",
        "传输中断",
    ]
    .iter()
    .any(|s| e.starts_with(s))
}
pub fn xml(body: &str) -> Result<roxmltree::Document<'_>> {
    roxmltree::Document::parse(body).map_err(|_| "OSS 返回无效 XML".into())
}
pub fn field<'a>(node: roxmltree::Node<'a, '_>, k: &str) -> &'a str {
    node.children()
        .find(|c| c.has_tag_name(k))
        .and_then(|c| c.text())
        .unwrap_or_default()
}
pub async fn check(r: Response) -> Result<Response> {
    let status = r.status();
    if status.is_success() {
        return Ok(r);
    }
    let body = r.text().await.unwrap_or_default();
    let doc = xml(&body).ok();
    let code = doc
        .as_ref()
        .map(|d| field(d.root_element(), "Code"))
        .unwrap_or("");
    Err(format!("HTTP {} {code}", status.as_u16()))
}
impl Request {
    pub fn url(&self) -> &str {
        &self.url
    }
    pub fn q(mut self, k: &str, v: impl ToString) -> Self {
        self.params.insert(k.into(), v.to_string());
        self
    }
    pub fn h(mut self, k: &str, v: impl ToString) -> Self {
        self.headers.insert(k.to_ascii_lowercase(), v.to_string());
        self
    }
    fn sign(&self, auth: &Value, date: &str, expires: Option<u64>) -> Result<(String, Fields)> {
        let id = required(&auth["accessKeyId"])?;
        let secret = required(&auth["accessKeySecret"])?;
        let token = strv(&auth["stsToken"]);
        let short = &date[..8];
        let scope = format!("{short}/{}/oss/aliyun_v4_request", self.region);
        let algorithm = "OSS4-HMAC-SHA256";
        let credential = format!("{id}/{scope}");
        let mut params = self.params.clone();
        let mut headers = self.headers.clone();
        if let Some(ttl) = expires {
            params.insert("x-oss-signature-version".into(), algorithm.into());
            params.insert("x-oss-credential".into(), credential.clone());
            params.insert("x-oss-date".into(), date.into());
            params.insert("x-oss-expires".into(), ttl.to_string());
            if !token.is_empty() {
                params.insert("x-oss-security-token".into(), token.into());
            }
        } else {
            headers.insert("x-oss-date".into(), date.into());
            headers.insert("x-oss-content-sha256".into(), "UNSIGNED-PAYLOAD".into());
            if !token.is_empty() {
                headers.insert("x-oss-security-token".into(), token.into());
            }
        }
        let signed = headers
            .iter()
            .filter(|(k, _)| {
                k.starts_with("x-oss-") || matches!(k.as_str(), "content-type" | "content-md5")
            })
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect();
        let mut query = query(&params, true);
        let canonical = format!(
            "{}\n{}\n{query}\n{}\n\nUNSIGNED-PAYLOAD",
            self.method,
            self.resource,
            canonical(&signed)
        );
        let message = format!("{algorithm}\n{date}\n{scope}\n{}", sha(&canonical));
        let mut key = format!("aliyun_v4{secret}").into_bytes();
        for part in scope.split('/') {
            key = mac(&key, part)
        }
        let signature = hex::encode(mac(&key, &message));
        if expires.is_some() {
            query.push_str(&format!("&x-oss-signature={signature}"))
        } else {
            headers.insert(
                "authorization".into(),
                format!("{algorithm} Credential={credential},Signature={signature}"),
            );
        }
        let url = if query.is_empty() {
            self.url.clone()
        } else {
            format!("{}?{query}", self.url)
        };
        Ok((url, headers))
    }
}
#[cfg(test)]
pub fn fixture(endpoint: &str) -> Cloud {
    Cloud::new(
        client().unwrap(),
        serde_json::json!({"accessKeyId":"ak","accessKeySecret":"sk","endpoint":endpoint,"endpointMode":"custom"}),
        Default::default(),
        Default::default(),
    )
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn oss_sdk_v4_vector() {
        let c = fixture("oss-cn-hangzhou.aliyuncs.com");
        let r = c
            .request("PUT", "bucket", "1234+-/123/1.txt")
            .unwrap()
            .h("x-oss-head1", "value")
            .h("content-type", "text/plain")
            .q("param1", "value1")
            .q("+param1", "value3")
            .q("|param1", "value4")
            .q("+param2", "")
            .q("|param2", "")
            .q("param2", "");
        let time = chrono::DateTime::from_timestamp(1702743657, 0).unwrap();
        let (_, h) = r
            .sign(
                &c.auth.read().unwrap(),
                &time.format("%Y%m%dT%H%M%SZ").to_string(),
                None,
            )
            .unwrap();
        assert!(
            h["authorization"]
                .ends_with("e21d18daa82167720f9b1047ae7e7f1ce7cb77a31e8203a7d5f4624fa0284afe")
        );
    }
    #[test]
    fn presign_preserves_keys() {
        let c = fixture("oss-cn-shanghai.aliyuncs.com");
        c.auth.write().unwrap()["stsToken"] = "a+b".into();
        let url = c.presign("bucket", "中 /%?#", 60, "image/info").unwrap();
        assert!(
            url.contains("/%E4%B8%AD%20/%25%3F%23?")
                && url.contains("x-oss-security-token=a%2Bb")
                && url.contains("cn-shanghai%2Foss")
        );
        assert!(c.presign("bucket", "a", 43201, "").is_err());
        c.auth.write().unwrap()["stsToken"] = Value::Null;
        assert!(c.presign("bucket", "a", 604800, "").is_ok());
        assert!(c.presign("bucket", "a", 604801, "").is_err());
        assert!(c.request("DELETE", "bucket", "a/../b").is_err());
    }
}
