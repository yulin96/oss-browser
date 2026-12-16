use crate::cloud::Cloud;
use axum::{
    Router,
    body::Body,
    extract::{Path, State},
    http::{HeaderMap, Method, StatusCode, header::*},
    response::{IntoResponse, Response},
    routing::get,
};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Arc, Mutex, Weak},
    time::{Duration, Instant},
};
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio_util::io::ReaderStream;
use uuid::Uuid;

#[derive(Clone)]
pub enum Source {
    Object(String, String),
    Local(PathBuf),
}
#[derive(Clone)]
struct Preview {
    cloud: Weak<Cloud>,
    source: Source,
    expires: Instant,
}
pub struct Media {
    host: String,
    entries: Mutex<HashMap<String, Preview>>,
}
impl Media {
    pub fn start() -> std::io::Result<Arc<Self>> {
        let socket = std::net::TcpListener::bind(("127.0.0.1", 0))?;
        socket.set_nonblocking(true)?;
        let media = Arc::new(Self {
            host: socket.local_addr()?.to_string(),
            entries: Default::default(),
        });
        let router = Router::new()
            .route("/{kind}/{token}", get(serve).options(serve))
            .with_state(media.clone());
        tauri::async_runtime::spawn(async move {
            if let Ok(listener) = tokio::net::TcpListener::from_std(socket) {
                let _ = axum::serve(listener, router).await;
            }
        });
        Ok(media)
    }
    pub fn add(&self, cloud: &Arc<Cloud>, source: Source) -> String {
        let (kind, ttl) = match source {
            Source::Local(_) => ("upload", 3600),
            Source::Object(..) => ("object", 900),
        };
        let url = format!("http://{}/{kind}/{}", self.host, Uuid::new_v4());
        let mut entries = self.entries.lock().unwrap();
        let now = Instant::now();
        if entries.len().is_multiple_of(256) {
            entries.retain(|_, v| v.expires > now && v.cloud.strong_count() > 0);
        }
        entries.insert(
            url.clone(),
            Preview {
                cloud: Arc::downgrade(cloud),
                source,
                expires: now + Duration::from_secs(ttl),
            },
        );
        url
    }
    pub fn discard(&self, url: &str) {
        self.entries.lock().unwrap().remove(url);
    }
    pub fn clear(&self) {
        self.entries.lock().unwrap().clear()
    }
}
fn range(header: &str, size: u64) -> Option<(u64, u64)> {
    let (start, end) = header.strip_prefix("bytes=")?.split_once('-')?;
    let last = size.checked_sub(1)?;
    if start.is_empty() {
        let n = end.parse::<u64>().ok()?;
        return (n > 0).then_some((size.saturating_sub(n), last));
    }
    let a = start.parse().ok()?;
    let b = if end.is_empty() {
        last
    } else {
        last.min(end.parse().ok()?)
    };
    (a <= b).then_some((a, b))
}
async fn stream(
    preview: Preview,
    method: Method,
    headers: &HeaderMap,
) -> Result<Response, StatusCode> {
    let missing = StatusCode::NOT_FOUND;
    let cloud = preview.cloud.upgrade().ok_or(missing)?;
    if preview.expires <= Instant::now() || cloud.cancel.is_cancelled() {
        return Err(missing);
    }
    if method == Method::OPTIONS {
        return Ok(StatusCode::NO_CONTENT.into_response());
    }
    let head = method == Method::HEAD;
    let mut builder = Response::builder()
        .header(ACCEPT_RANGES, "bytes")
        .header(CACHE_CONTROL, "no-store")
        .header("x-content-type-options", "nosniff")
        .header("content-security-policy", "default-src 'none'; sandbox");
    match preview.source {
        Source::Local(path) => {
            let mut file = tokio::fs::File::open(&path).await.map_err(|_| missing)?;
            let size = file.metadata().await.map_err(|_| missing)?.len();
            let mut length = size;
            if let Some(v) = headers.get(RANGE) {
                let Some((a, b)) = range(v.to_str().unwrap_or_default(), size) else {
                    return Ok(builder
                        .status(416)
                        .header(CONTENT_RANGE, format!("bytes */{size}"))
                        .body(Body::empty())
                        .unwrap());
                };
                length = b - a + 1;
                file.seek(std::io::SeekFrom::Start(a))
                    .await
                    .map_err(|_| missing)?;
                builder = builder
                    .status(206)
                    .header(CONTENT_RANGE, format!("bytes {a}-{b}/{size}"));
            }
            let body = if head {
                Body::empty()
            } else {
                Body::from_stream(ReaderStream::new(file.take(length)))
            };
            Ok(builder
                .header(CONTENT_LENGTH, length)
                .header(
                    CONTENT_TYPE,
                    mime_guess::from_path(path).first_or_octet_stream().as_ref(),
                )
                .body(body)
                .unwrap())
        }
        Source::Object(b, key) => {
            let mut r = cloud
                .request(method.as_str(), &b, &key)
                .map_err(|_| missing)?;
            if let Some(v) = headers.get(RANGE) {
                r = r.h("range", v.to_str().map_err(|_| StatusCode::BAD_REQUEST)?)
            }
            let response = cloud.send(r).await.map_err(|e| {
                if e.contains("HTTP 416") {
                    StatusCode::RANGE_NOT_SATISFIABLE
                } else {
                    StatusCode::BAD_GATEWAY
                }
            })?;
            builder = builder.status(response.status());
            for k in [
                CONTENT_TYPE,
                CONTENT_LENGTH,
                CONTENT_RANGE,
                CONTENT_ENCODING,
                ETAG,
                LAST_MODIFIED,
            ] {
                if let Some(v) = response.headers().get(&k) {
                    builder = builder.header(k, v)
                }
            }
            use futures_util::StreamExt;
            let body = if head {
                Body::empty()
            } else {
                Body::from_stream(
                    response
                        .bytes_stream()
                        .take_until(cloud.cancel.clone().cancelled_owned()),
                )
            };
            Ok(builder.body(body).unwrap())
        }
    }
}
async fn serve(
    State(media): State<Arc<Media>>,
    Path((kind, token)): Path<(String, String)>,
    method: Method,
    headers: HeaderMap,
) -> Response {
    if headers.get(HOST).and_then(|v| v.to_str().ok()) != Some(&media.host) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let origin = headers.get(ORIGIN);
    if let Some(o) = origin {
        let o = o.to_str().unwrap_or_default();
        let trusted = if cfg!(debug_assertions) {
            o == "http://127.0.0.1:1420"
        } else {
            matches!(o, "tauri://localhost" | "http://tauri.localhost")
        };
        if !trusted {
            return StatusCode::FORBIDDEN.into_response();
        }
    }
    let url = format!("http://{}/{kind}/{token}", media.host);
    let preview = media.entries.lock().unwrap().get(&url).cloned();
    let Some(preview) = preview else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let mut response = stream(preview, method, &headers)
        .await
        .unwrap_or_else(IntoResponse::into_response);
    if let Some(o) = origin {
        let h = response.headers_mut();
        h.insert(ACCESS_CONTROL_ALLOW_ORIGIN, o.clone());
        h.insert(
            ACCESS_CONTROL_ALLOW_METHODS,
            "GET, HEAD, OPTIONS".parse().unwrap(),
        );
        h.insert(ACCESS_CONTROL_ALLOW_HEADERS, "Range".parse().unwrap());
        h.insert(
            ACCESS_CONTROL_EXPOSE_HEADERS,
            "Content-Length, Content-Range, Accept-Ranges, ETag"
                .parse()
                .unwrap(),
        );
    }
    response
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn range_edges() {
        assert_eq!(range("bytes=-2", 10), Some((8, 9)));
        assert_eq!(range("bytes=5-", 10), Some((5, 9)));
        for s in ["bytes=10-", "bytes=5-3", "bytes=0-1,3-4", "bytes=-0"] {
            assert_eq!(range(s, 10), None)
        }
        assert_eq!(range("bytes=0-", 0), None)
    }
}
