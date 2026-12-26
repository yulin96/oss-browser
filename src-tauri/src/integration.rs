use crate::{
    cloud::*,
    media::{Media, Source},
    transfer::Transfers,
};
use axum::{
    Router,
    body::Bytes,
    extract::State,
    http::{HeaderMap, Method, StatusCode, Uri},
    response::{IntoResponse, Response},
};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use tokio::time::{Duration, timeout};

const MB: usize = 1024 * 1024;
struct Call {
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    body: Bytes,
}
type Handler = fn(&Call) -> Response;
struct Mock {
    calls: Mutex<Vec<Call>>,
    handler: Handler,
}
async fn serve(
    State(mock): State<Arc<Mock>>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let call = Call {
        method,
        uri,
        headers,
        body,
    };
    let response = (mock.handler)(&call);
    mock.calls.lock().unwrap().push(call);
    response
}
struct Fixture {
    mock: Arc<Mock>,
    cloud: Arc<Cloud>,
    files: Arc<Transfers>,
    media: Arc<Media>,
    dir: tempfile::TempDir,
    task: tokio::task::JoinHandle<()>,
}
impl Drop for Fixture {
    fn drop(&mut self) {
        self.task.abort();
        self.cloud.cancel.cancel()
    }
}
impl Fixture {
    async fn new(handler: Handler) -> Self {
        let mock = Arc::new(Mock {
            calls: Default::default(),
            handler,
        });
        let socket = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let endpoint = socket.local_addr().unwrap().to_string();
        let app = Router::new().fallback(serve).with_state(mock.clone());
        let task = tokio::spawn(async move { axum::serve(socket, app).await.unwrap() });
        let cloud = Arc::new(fixture(&endpoint));
        *cloud.settings.write().unwrap() =
            json!({"retryTimes":0,"partSizeMb":1,"multipartParallel":1});
        let dir = tempfile::tempdir().unwrap();
        let media = Media::start().unwrap();
        let files = Arc::new(Transfers::new(
            cloud.clone(),
            dir.path().join("state"),
            media.clone(),
            None,
        ));
        Self {
            mock,
            cloud,
            files,
            media,
            dir,
            task,
        }
    }
    async fn file(&self, ch: &str, args: Value) -> Value {
        timeout(
            Duration::from_secs(8),
            self.files.handle(ch, args, Value::Null),
        )
        .await
        .unwrap()
        .unwrap()
    }
    fn download(&self, name: &str) -> Value {
        json!(["bucket",[{"name":name,"displayName":name}],self.dir.path()])
    }
}
fn missing(_: &Call) -> Response {
    StatusCode::NOT_FOUND.into_response()
}
#[tokio::test]
async fn list_login_pagination_unicode_and_scan() {
    let f=Fixture::new(|c|{
        let q=c.uri.query().unwrap_or_default();
        if c.uri.path()=="/"{
            let (bucket,more)=if q=="marker=more"{("b","false")}else{("a","true")};
            format!("<ListAllMyBucketsResult><IsTruncated>{more}</IsTruncated><NextMarker>more</NextMarker><Buckets><Bucket><Name>{bucket}</Name><Location>oss-cn-shanghai</Location></Bucket></Buckets></ListAllMyBucketsResult>").into_response()
        }else{"<ListBucketResult><IsTruncated>false</IsTruncated><Contents><Key>目录/</Key></Contents><CommonPrefixes><Prefix>目录/sub/</Prefix></CommonPrefixes><Contents><Key>目录/X&amp;Y.txt</Key><Size>17</Size><RestoreInfo>ongoing-request=&quot;false&quot;, expiry-date=&quot;Thu, 24 Sep 2020 12:40:33 GMT&quot;</RestoreInfo></Contents></ListBucketResult>".into_response()}
    }).await;
    let rows = f.cloud.connect().await.unwrap();
    assert_eq!(rows[1]["name"], "b");
    let page = f
        .cloud
        .oss("objects:list", &json!(["a", "目录/"]))
        .await
        .unwrap();
    assert_eq!(page["objects"][1]["displayName"], "X&Y.txt");
    let scan = f
        .cloud
        .oss("objects:scan", &json!(["a", "目录/", null, "x&y"]))
        .await
        .unwrap();
    assert_eq!(scan["matches"][0]["size"], 17);
    assert_eq!(
        scan["matches"][0]["restoreInfo"]["expiryDate"],
        "Thu, 24 Sep 2020 12:40:33 GMT"
    );
    assert_eq!(scan["directories"], 1);
    let calls = f.mock.calls.lock().unwrap();
    assert!(
        calls[2].headers["authorization"]
            .to_str()
            .unwrap()
            .contains("/cn-shanghai/oss/")
    );
    assert!(
        calls[2]
            .uri
            .to_string()
            .contains("prefix=%E7%9B%AE%E5%BD%95%2F")
    )
}
#[tokio::test]
async fn invalid_page_never_triggers_delete() {
    let f=Fixture::new(|_|"<ListBucketResult><IsTruncated>true</IsTruncated><NextMarker>repeat</NextMarker></ListBucketResult>".into_response()).await;
    assert!(
        f.cloud
            .oss("objects:remove", &json!(["bucket", ["dir/"]]))
            .await
            .is_err()
    );
    let calls = f.mock.calls.lock().unwrap();
    assert_eq!(calls.len(), 2);
    assert!(calls.iter().all(|c| c.method == Method::GET))
}
#[tokio::test]
async fn failed_move_keeps_source() {
    let f = Fixture::new(|c| {
        if c.uri.path().ends_with("/x") {
            "<CopyObjectResult/>".into_response()
        } else {
            StatusCode::CONFLICT.into_response()
        }
    })
    .await;
    let items = json!([{"name":"x","displayName":"x"},{"name":"y","displayName":"y"}]);
    assert!(
        f.cloud
            .oss(
                "objects:transfer",
                &json!(["bucket", items, "oss://other/dir", true])
            )
            .await
            .is_err()
    );
    let calls = f.mock.calls.lock().unwrap();
    assert_eq!(calls.len(), 2);
    for c in calls.iter() {
        assert_eq!(c.method, Method::PUT);
        assert_eq!(c.headers["x-oss-forbid-overwrite"], "true")
    }
}
#[tokio::test]
async fn metadata_and_etag_are_preserved() {
    let f = Fixture::new(|c| match c.method {
        Method::HEAD => [
            ("etag", "original"),
            ("x-oss-meta-id", "123"),
            ("content-type", "text/plain"),
        ]
        .into_response(),
        _ => [("etag", "next")].into_response(),
    })
    .await;
    assert!(
        f.cloud
            .oss("objects:saveText", &json!(["bucket", "a", "data", "old"]))
            .await
            .is_err()
    );
    assert_eq!(
        f.cloud
            .oss(
                "objects:saveText",
                &json!(["bucket", "a", "data", "original"])
            )
            .await
            .unwrap(),
        "next"
    );
    let calls = f.mock.calls.lock().unwrap();
    assert_eq!(calls.len(), 3);
    assert_eq!(calls[2].headers["if-match"], "original");
    assert_eq!(calls[2].headers["x-oss-meta-id"], "123");
    assert_eq!(calls[2].body, "data")
}
#[tokio::test]
async fn abort_only_requested_old_uploads() {
    let f=Fixture::new(|c|if c.method==Method::GET{"<ListMultipartUploadsResult><Upload><Key>a</Key><UploadId>old</UploadId><Initiated>2020-01-01T00:00:00Z</Initiated></Upload><Upload><Key>b</Key><UploadId>new</UploadId><Initiated>2099-01-01T00:00:00Z</Initiated></Upload></ListMultipartUploadsResult>".into_response()}else{StatusCode::NO_CONTENT.into_response()}).await;
    let result = f
        .cloud
        .oss(
            "buckets:abortMultipartBatch",
            &json!(["bucket",[{"name":"a","uploadId":"old"},{"name":"b","uploadId":"new"}]]),
        )
        .await
        .unwrap();
    assert_eq!(result, json!({"skipped":1,"aborted":1,"failed":[]}));
    assert_eq!(
        f.mock.calls.lock().unwrap()[1].uri.query(),
        Some("uploadId=old")
    );
}
#[tokio::test]
async fn ram_pagination_and_sts_probe() {
    let f=Fixture::new(|c|{
        let json=match c.headers.get("x-acs-action").and_then(|v|v.to_str().ok()){
            Some("GetCallerIdentity")=>json!({"IdentityType":"RAMUser"}),
            Some("ListUsers")=>{let more=!c.uri.to_string().contains("Marker=next");json!({"Users":{"User":[{"UserName":if more{"one"}else{"two"}}]},"IsTruncated":more,"Marker":"next"})}
            Some(_)=>json!({}),
            None=>return "<ListAllMyBucketsResult/>".into_response()
        };
        axum::Json(json).into_response()
    }).await;
    f.cloud.auth.write().unwrap()["stsToken"] = "session".into();
    let users = f.cloud.users("ram:listUsers", &json!([])).await.unwrap();
    assert_eq!(users[1]["userName"], "two");
    let probes = f.cloud.probe().await.unwrap();
    assert_eq!(probes[3]["detail"], "RAMUser");
    let endpoint = strv(&f.cloud.auth.read().unwrap()["endpoint"]).to_owned();
    let calls = f.mock.calls.lock().unwrap();
    assert_eq!(calls[0].headers["host"], endpoint);
    assert_eq!(calls[0].headers["x-acs-security-token"], "session");
    assert!(
        calls[0].headers["authorization"]
            .to_str()
            .unwrap()
            .starts_with("ACS3-HMAC-SHA256 Credential=ak,")
    )
}
#[tokio::test]
async fn dedicated_cdn_only_falls_back_on_denial() {
    let f=Fixture::new(|c|{
        if c.headers["x-acs-action"]=="DescribeUserDomains"{return axum::Json(json!({"Domains":{"PageData":[{"DomainStatus":"online","DomainName":"cdn.test"}]},"TotalCount":1})).into_response()}
        if c.headers["authorization"].to_str().unwrap().contains("Credential=dedicated,"){return (StatusCode::FORBIDDEN,axum::Json(json!({"Code":"Forbidden"}))).into_response()}
        axum::Json(json!({"RefreshTaskId":"123"})).into_response()
    }).await;
    f.cloud.auth.write().unwrap()["cdnCredentials"] =
        json!({"accessKeyId":"dedicated","accessKeySecret":"key"});
    let id=f.cloud.cache("cache:refresh",&json!([{"domainName":"cdn.test","objectPath":"https://cdn.test/a+b","objectType":"File"}])).await.unwrap();
    assert_eq!(id, "123");
    let calls = f.mock.calls.lock().unwrap();
    assert_eq!(calls.len(), 4);
    assert_eq!(
        calls[2].body,
        "ObjectPath=https%3A%2F%2Fcdn.test%2Fa%2Bb&ObjectType=File"
    );
    assert_eq!(calls[3].body, calls[2].body)
}
#[tokio::test]
async fn conflict_preview_is_scoped_and_revocable() {
    let f = Fixture::new(|_| StatusCode::OK.into_response()).await;
    let p = f.dir.path().join("test.jpg");
    std::fs::write(&p, b"hello").unwrap();
    let prep = f
        .file("files:findUploadConflicts", json!(["bucket", "", [p]]))
        .await;
    let url = required(&prep["conflicts"][0]["incomingPreviewUrl"]).unwrap();
    let http = &f.cloud.http;
    let r = http
        .get(url)
        .header("Range", "bytes=1-3")
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 206);
    assert_eq!(r.text().await.unwrap(), "ell");
    assert_eq!(
        http.get(url)
            .header("Origin", "https://example.org")
            .send()
            .await
            .unwrap()
            .status(),
        403
    );
    f.file("files:discardUploadPreparation", json!([prep["id"]]))
        .await;
    assert_eq!(http.get(url).send().await.unwrap().status(), 404)
}
#[tokio::test]
async fn remote_preview_forwards_range_without_exposing_credentials() {
    let f = Fixture::new(|_| {
        (
            StatusCode::PARTIAL_CONTENT,
            [("content-range", "bytes 1-3/5")],
            "ell",
        )
            .into_response()
    })
    .await;
    let url = f
        .media
        .add(&f.cloud, Source::Object("bucket".into(), "file".into()));
    assert!(!url.contains('?'));
    let response = f
        .cloud
        .http
        .get(&url)
        .header("Range", "bytes=1-3")
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 206);
    assert_eq!(response.text().await.unwrap(), "ell");
    assert_eq!(
        f.mock.calls.lock().unwrap()[0].headers["range"],
        "bytes=1-3"
    );
    f.cloud.cancel.cancel();
    assert_eq!(f.cloud.http.head(url).send().await.unwrap().status(), 404)
}
#[tokio::test]
async fn queued_pause_cancel_resume_and_empty_upload() {
    let f = Fixture::new(|_| [("etag", "ok")].into_response()).await;
    let p = f.dir.path().join("empty.txt");
    std::fs::write(&p, "").unwrap();
    f.file("transfers:pauseAll", json!(["upload"])).await;
    let files = f.files.clone();
    let args = json!(["bucket", "", [p]]);
    let task = tokio::spawn(async move { files.handle("files:upload", args, Value::Null).await });
    tokio::time::sleep(Duration::from_millis(40)).await;
    assert!(f.mock.calls.lock().unwrap().is_empty());
    assert!(!task.is_finished());
    f.file("transfers:cancelAll", json!(["upload"])).await;
    assert_eq!(
        timeout(Duration::from_secs(2), task)
            .await
            .unwrap()
            .unwrap()
            .unwrap(),
        false
    );
    assert_eq!(
        f.file("files:upload", json!(["bucket", "", [p]])).await,
        true
    )
}
#[tokio::test]
async fn multipart_retries_only_missing_bytes() {
    use std::sync::atomic::{AtomicBool, Ordering};
    static FAIL: AtomicBool = AtomicBool::new(true);
    let f = Fixture::new(|c| match c.method {
        Method::POST if c.uri.query() == Some("uploads") => {
            "<InitiateMultipartUploadResult><UploadId>id</UploadId></InitiateMultipartUploadResult>"
                .into_response()
        }
        Method::PUT
            if c.uri.to_string().contains("partNumber=2") && FAIL.swap(false, Ordering::SeqCst) =>
        {
            StatusCode::BAD_GATEWAY.into_response()
        }
        Method::PUT => [("etag", "part")].into_response(),
        _ => "<CompleteMultipartUploadResult/>".into_response(),
    })
    .await;
    let file = f.dir.path().join("file");
    let mut data = vec![1; MB];
    data.extend_from_slice(b"end");
    std::fs::write(&file, &data).unwrap();
    assert_eq!(
        f.file("files:upload", json!(["bucket", "", [file]])).await,
        false
    );
    f.file("transfers:retryFailed", json!(["upload"])).await;
    let calls = f.mock.calls.lock().unwrap();
    assert_eq!(calls.len(), 5);
    assert_eq!(calls[1].body.len(), MB);
    assert_eq!(calls[2].body, "end");
    assert_eq!(calls[3].body, "end");
    assert!(
        std::str::from_utf8(&calls[4].body)
            .unwrap()
            .contains("<PartNumber>2</PartNumber>")
    )
}
#[tokio::test]
async fn invalid_download_never_writes_outside_or_overwrites() {
    let f = Fixture::new(missing).await;
    let p = f.dir.path().join("a");
    std::fs::write(&p, "original").unwrap();
    for name in ["a", "../escape", "dir/../escape", "C:\\test", "/absolute"] {
        assert!(
            f.files
                .handle("files:download", f.download(name), Value::Null)
                .await
                .is_err()
        );
    }
    assert_eq!(std::fs::read_to_string(p).unwrap(), "original");
    assert!(f.mock.calls.lock().unwrap().is_empty())
}
#[tokio::test]
async fn range_resume_checks_etag_and_commits_complete_file() {
    use std::sync::atomic::{AtomicBool, Ordering};
    static FAIL: AtomicBool = AtomicBool::new(true);
    let f = Fixture::new(|c| {
        if c.method == Method::HEAD {
            return [("content-length", "1048579"), ("etag", "version")].into_response();
        }
        if c.headers["range"] == "bytes=0-1048575" {
            return (
                StatusCode::PARTIAL_CONTENT,
                [
                    ("content-range", "bytes 0-1048575/1048579"),
                    ("etag", "version"),
                ],
                vec![42u8; MB],
            )
                .into_response();
        }
        let tag = if FAIL.swap(false, Ordering::SeqCst) {
            "changed"
        } else {
            "version"
        };
        (
            StatusCode::PARTIAL_CONTENT,
            [
                ("content-range", "bytes 1048576-1048578/1048579"),
                ("etag", tag),
            ],
            "end",
        )
            .into_response()
    })
    .await;
    let file = f.dir.path().join("name");
    assert_eq!(f.file("files:download", f.download("name")).await, false);
    assert!(!file.exists());
    f.file("transfers:retryFailed", json!(["download"])).await;
    let data = std::fs::read(file).unwrap();
    assert_eq!(data.len(), MB + 3);
    assert_eq!(&data[MB..], b"end");
    let calls = f.mock.calls.lock().unwrap();
    assert_eq!(calls.len(), 5);
    assert_eq!(calls[4].headers["if-match"], "version")
}

#[tokio::test]
async fn direct_download_handles_empty_and_full_responses() {
    let f = Fixture::new(|c| {
        let data = if c.uri.path().ends_with("empty") {
            ""
        } else {
            "abc"
        };
        (
            [
                ("etag", "v"),
                ("content-length", if data.is_empty() { "0" } else { "3" }),
            ],
            data,
        )
            .into_response()
    })
    .await;
    for name in ["empty", "file"] {
        assert_eq!(f.file("files:download", f.download(name)).await, true);
    }
    assert_eq!(std::fs::read(f.dir.path().join("file")).unwrap(), b"abc");
    assert!(
        std::fs::read(f.dir.path().join("empty"))
            .unwrap()
            .is_empty()
    );
    assert_eq!(f.mock.calls.lock().unwrap().len(), 3);
    assert!(!f.dir.path().join("state").exists())
}
#[tokio::test]
async fn download_rejects_overlong_or_short_response() {
    let f = Fixture::new(|c| {
        if c.method == Method::HEAD {
            return [("etag", "v"), ("content-length", "3")].into_response();
        }
        let data = if c.uri.path().ends_with("short") {
            "ab"
        } else {
            "abcd"
        };
        ([("etag", "v")], data).into_response()
    })
    .await;
    for name in ["short", "long"] {
        assert_eq!(f.file("files:download", f.download(name)).await, false);
        assert!(!f.dir.path().join(name).exists());
    }
    assert_eq!(std::fs::read_dir(f.dir.path()).unwrap().count(), 0)
}
#[tokio::test]
async fn directory_conflicts_stop_after_all_names_and_skip_selected_files() {
    let f=Fixture::new(|c|{
        if c.method==Method::GET{return "<ListBucketResult><IsTruncated>true</IsTruncated><NextMarker>more</NextMarker><Contents><Key>base/folder/name</Key></Contents></ListBucketResult>".into_response()}
        [("etag","ok")].into_response()
    }).await;
    let folder = f.dir.path().join("folder");
    std::fs::create_dir_all(folder.join("empty")).unwrap();
    std::fs::write(folder.join("name"), b"content").unwrap();
    let prep = f
        .file(
            "files:findUploadConflicts",
            json!(["bucket", "base/", [folder]]),
        )
        .await;
    assert_eq!(prep["conflicts"][0]["name"], "base/folder/name");
    let args = json!(["bucket","base/",[folder],{"preparationId":prep["id"],"skipNames":["base/folder/name"]}]);
    assert_eq!(f.file("files:upload", args.clone()).await, true);
    assert!(
        f.files
            .handle("files:upload", args, Value::Null)
            .await
            .is_err()
    );
    let calls = f.mock.calls.lock().unwrap();
    assert_eq!(calls.len(), 2);
    assert_eq!(calls[1].uri.path(), "/bucket/base/folder/empty/");
}
#[tokio::test]
async fn account_switch_cancels_pending_requests() {
    let f = Fixture::new(missing).await;
    f.cloud.cancel.cancel();
    assert!(
        f.cloud
            .oss("objects:createFolder", &json!(["bucket", "folder"]))
            .await
            .is_err()
    );
    assert!(f.cloud.users("ram:listUsers", &json!([])).await.is_err());
    assert!(f.mock.calls.lock().unwrap().is_empty())
}
#[tokio::test]
async fn repeated_ram_marker_aborts_paging() {
    let f =
        Fixture::new(|_| axum::Json(json!({"IsTruncated":true,"Marker":"same"})).into_response())
            .await;
    assert!(f.cloud.users("ram:listUsers", &json!([])).await.is_err());
    assert_eq!(f.mock.calls.lock().unwrap().len(), 2)
}
#[tokio::test]
async fn storage_real_bytes_preferred_over_billable_bytes() {
    let f=Fixture::new(|_|"<BucketStat><Storage>200</Storage><ArchiveStorage>100</ArchiveStorage><ArchiveRealStorage>10</ArchiveRealStorage><ObjectCount>2</ObjectCount></BucketStat>".into_response()).await;
    let r = f
        .cloud
        .oss("buckets:getStorageStat", &json!(["bucket"]))
        .await
        .unwrap();
    assert_eq!(r["storage"], 200);
    assert_eq!(r["archiveStorage"], 10);
    assert_eq!(r["objectCount"], 2);
}
#[tokio::test]
async fn ram_removal_stops_on_policy_failure() {
    let f = Fixture::new(|c| {
        if c.headers["x-acs-action"] == "ListPoliciesForUser" {
            axum::Json(
                json!({"Policies":{"Policy":[{"PolicyName":"example","PolicyType":"Custom"}]}}),
            )
            .into_response()
        } else {
            (
                StatusCode::FORBIDDEN,
                axum::Json(json!({"Code":"AccessDenied"})),
            )
                .into_response()
        }
    })
    .await;
    assert!(
        f.cloud
            .users("ram:removeUser", &json!(["example"]))
            .await
            .is_err()
    );
    let calls = f.mock.calls.lock().unwrap();
    assert_eq!(calls.len(), 2);
    assert_eq!(calls[1].headers["x-acs-action"], "DetachPolicyFromUser");
}

#[tokio::test]
async fn text_preview_checks_actual_bytes_before_editing() {
    let f = Fixture::new(|c| {
        let bytes = match c.uri.path() {
            "/bucket/large" => vec![b'x'; 5 * MB + 1],
            "/bucket/full" => vec![b'x'; 5 * MB],
            "/bucket/invalid" => vec![0xff, 0xfe],
            _ => "文本".as_bytes().to_vec(),
        };
        let body = axum::body::Body::from_stream(futures_util::stream::iter(
            bytes
                .chunks(MB)
                .map(|s| Ok::<_, std::io::Error>(Bytes::copy_from_slice(s)))
                .collect::<Vec<_>>(),
        ));
        ([("etag", "v1")], body).into_response()
    })
    .await;
    for name in ["large", "invalid", "full", "unicode"] {
        let result = f
            .cloud
            .oss("objects:readText", &json!(["bucket", name]))
            .await;
        match name {
            "full" => assert_eq!(result.unwrap()["content"].as_str().unwrap().len(), 5 * MB),
            "unicode" => assert_eq!(result.unwrap(), json!({"content":"文本","etag":"v1"})),
            _ => assert!(result.is_err(), "{name} must not become editable"),
        }
    }
}

#[tokio::test]
async fn folder_creation_preserves_repeated_slashes() {
    let f = Fixture::new(|_| StatusCode::OK.into_response()).await;
    f.cloud
        .oss("objects:createFolder", &json!(["bucket", "a//"]))
        .await
        .unwrap();
    assert_eq!(f.mock.calls.lock().unwrap()[0].uri.path(), "/bucket/a//");
}

#[tokio::test]
async fn details_do_not_duplicate_metadata() {
    let f =
        Fixture::new(|_| [("x-oss-meta-owner", "tester"), ("etag", "v1")].into_response()).await;
    let details = f
        .cloud
        .oss("objects:details", &json!(["bucket", "file"]))
        .await
        .unwrap();
    assert_eq!(details["metadata"]["owner"], "tester");
    assert!(details["headers"]["x-oss-meta-owner"].is_null());
    assert_eq!(details["headers"]["etag"], "v1");
}

#[tokio::test]
async fn prepared_uploads_only_replace_confirmed_conflicts() {
    let f = Fixture::new(|c| match c.method {
        Method::HEAD if c.uri.path().ends_with("/existing") => StatusCode::OK.into_response(),
        Method::HEAD => StatusCode::NOT_FOUND.into_response(),
        Method::POST if c.uri.query() == Some("uploads") => {
            "<InitiateMultipartUploadResult><UploadId>id</UploadId></InitiateMultipartUploadResult>"
                .into_response()
        }
        Method::PUT if c.uri.query().is_some() => [("etag", "part")].into_response(),
        _ if c.headers.contains_key("x-oss-forbid-overwrite") => (
            StatusCode::CONFLICT,
            "<Error><Code>FileAlreadyExists</Code></Error>",
        )
            .into_response(),
        Method::POST => "<CompleteMultipartUploadResult/>".into_response(),
        _ => [("etag", "written")].into_response(),
    })
    .await;
    for (name, size) in [("existing", 1), ("small", 1), ("large", MB + 1)] {
        let path = f.dir.path().join(name);
        std::fs::write(&path, vec![0; size]).unwrap();
        let prep = f
            .file("files:findUploadConflicts", json!(["bucket", "", [path]]))
            .await;
        let result = f
            .file(
                "files:upload",
                json!(["bucket","",[path],{"preparationId":prep["id"]}]),
            )
            .await;
        assert_eq!(result, name == "existing", "{name}");
    }
}

#[tokio::test]
async fn empty_put_and_post_requests_send_content_length_zero() {
    let f = Fixture::new(|c| {
        if matches!(c.method, Method::PUT | Method::POST)
            && c.headers.get("content-length").and_then(|v| v.to_str().ok()) != Some("0")
        {
            return (
                StatusCode::LENGTH_REQUIRED,
                "<Error><Code>MissingContentLength</Code></Error>",
            )
                .into_response();
        }
        if c.method == Method::HEAD {
            return (StatusCode::OK, [("etag", "\"e1\"")]).into_response();
        }
        if c.uri.query() == Some("uploads") {
            return "<InitiateMultipartUploadResult><UploadId>u1</UploadId></InitiateMultipartUploadResult>"
                .into_response();
        }
        (StatusCode::OK, [("etag", "\"e2\"")]).into_response()
    })
    .await;
    f.cloud
        .oss("objects:createFolder", &json!(["bucket", "name123"]))
        .await
        .unwrap();
    f.cloud
        .oss("objects:createSymlink", &json!(["bucket", "link", "target.txt"]))
        .await
        .unwrap();
    f.cloud
        .oss("objects:saveText", &json!(["bucket", "empty.txt", "", "\"e1\""]))
        .await
        .unwrap();
    let r = f.cloud.request("POST", "bucket", "big.bin").unwrap().q("uploads", "");
    f.cloud.text(r).await.unwrap();
}

#[tokio::test]
async fn creates_never_overwrite_existing_objects() {
    let f = Fixture::new(|c| {
        if c.headers.contains_key("x-oss-forbid-overwrite") {
            (
                StatusCode::CONFLICT,
                "<Error><Code>FileAlreadyExists</Code></Error>",
            )
                .into_response()
        } else {
            StatusCode::OK.into_response()
        }
    })
    .await;
    for ch in ["objects:createSymlink", "objects:createFolder"] {
        assert!(
            f.cloud
                .oss(ch, &json!(["bucket", "name", "file"]))
                .await
                .is_err(),
            "{ch}"
        );
    }
}

#[tokio::test]
async fn public_share_base_includes_path_style_bucket() {
    let f = Fixture::new(missing).await;
    let base = f
        .cloud
        .oss("objects:defaultBaseUrl", &json!(["bucket"]))
        .await
        .unwrap();
    let url = f.cloud.request("GET", "bucket", "file.txt").unwrap();
    assert_eq!(format!("{}file.txt", strv(&base)), url.url());
}

#[tokio::test]
async fn invalid_last_move_target_prevents_all_writes() {
    let f = Fixture::new(|_| "<CopyObjectResult/>".into_response()).await;
    let items = json!([{"name":"x","displayName":"x"},{"name":"dir/","displayName":"dir"}]);
    assert!(
        f.cloud
            .oss(
                "objects:transfer",
                &json!(["bucket", items, "oss://bucket/dir/", true])
            )
            .await
            .is_err()
    );
    assert!(f.mock.calls.lock().unwrap().is_empty());
}
