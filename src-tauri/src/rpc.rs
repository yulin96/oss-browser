use crate::{Reply, cloud::*, oss::marker};
use chrono::Utc;
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashSet};
use uuid::Uuid;
fn denied(e: &str) -> bool {
    [
        "accessdenied",
        "forbidden",
        "nopermission",
        "unauthorized",
        "http 403",
    ]
    .iter()
    .any(|k| e.to_lowercase().contains(k))
}
fn number(v: &Value) -> u64 {
    v.as_u64().unwrap_or_else(|| strv(v).parse().unwrap_or(0))
}
fn string(v: &Value) -> String {
    if v.is_number() {
        v.to_string()
    } else {
        strv(v).into()
    }
}
fn list(v: &Value) -> &[Value] {
    v.as_array().map(Vec::as_slice).unwrap_or_default()
}
fn access_key(v: &Value) -> Value {
    json!({"accessKeyId":v["AccessKeyId"],"status":v["Status"],"createDate":v["CreateDate"]})
}
fn authorize(headers: &mut Fields, params: &str, auth: &Value) -> Result<()> {
    let signed = headers.keys().cloned().collect::<Vec<_>>().join(";");
    let request = format!(
        "POST\n/\n{params}\n{}\n{signed}\n{}",
        canonical(headers),
        headers["x-acs-content-sha256"]
    );
    let algo = "ACS3-HMAC-SHA256";
    let signature = hex::encode(mac(
        required(&auth["accessKeySecret"])?.as_bytes(),
        &format!("{algo}\n{}", sha(&request)),
    ));
    headers.insert(
        "authorization".into(),
        format!(
            "{algo} Credential={},SignedHeaders={signed},Signature={signature}",
            required(&auth["accessKeyId"])?
        ),
    );
    Ok(())
}
fn refresh_paths(domain: &str, paths: &str) -> Result<String> {
    let urls: Vec<_> = paths
        .lines()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect();
    if urls.is_empty() {
        return Err("请输入要刷新的完整 URL".into());
    }
    for path in &urls {
        let url = reqwest::Url::parse(path).map_err(|_| "刷新地址格式错误")?;
        if !matches!(url.scheme(), "http" | "https")
            || url.host_str() != Some(domain)
            || !url.username().is_empty()
            || url.password().is_some()
        {
            return Err("刷新地址必须使用所选 CDN 域名的 HTTP 或 HTTPS URL".into());
        }
    }
    Ok(urls.join("\n"))
}
type Domains = BTreeMap<String, Vec<&'static str>>;
impl Cloud {
    async fn rpc(
        &self,
        service: &str,
        action: &str,
        params: &[(&str, &str)],
        auth: &Value,
    ) -> Reply {
        let version = match service {
            "ram" => "2015-05-01",
            "cdn" => "2018-05-10",
            "sts" => "2015-04-01",
            _ => return Err("未知服务".into()),
        };
        #[cfg(not(test))]
        let (scheme, host) = ("https", format!("{service}.aliyuncs.com"));
        #[cfg(test)]
        let (scheme, host) = {
            // Keep the signed Host and the request URL on the same loopback server.
            let config = self.auth.read().unwrap();
            let addr = required(&config["endpoint"])?
                .parse::<std::net::SocketAddrV4>()
                .ok()
                .filter(|addr| addr.ip().is_loopback())
                .ok_or("expected loopback mock")?;
            ("http", addr.to_string())
        };
        let form = action == "RefreshObjectCaches";
        let mut query_string = query(
            &params
                .iter()
                .map(|(k, v)| (k.to_string(), v.to_string()))
                .collect(),
            false,
        );
        let body = if form {
            std::mem::take(&mut query_string)
        } else {
            String::new()
        };
        let mut headers = Fields::from([
            ("host".into(), host.clone()),
            ("x-acs-action".into(), action.into()),
            ("x-acs-version".into(), version.into()),
            ("x-acs-content-sha256".into(), sha(&body)),
            (
                "x-acs-date".into(),
                Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string(),
            ),
            ("x-acs-signature-nonce".into(), Uuid::new_v4().to_string()),
        ]);
        if form {
            headers.insert(
                "content-type".into(),
                "application/x-www-form-urlencoded".into(),
            );
        }
        let token = strv(&auth["stsToken"]);
        if !token.is_empty() {
            headers.insert("x-acs-security-token".into(), token.into());
        }
        authorize(&mut headers, &query_string, auth)?;
        let mut url = format!("{scheme}://{host}/");
        if !query_string.is_empty() {
            url.push('?');
            url.push_str(&query_string)
        }
        let mut req = self
            .http
            .post(url)
            .timeout(self.timeout())
            .header("accept", "application/json")
            .header("content-length", body.len())
            .body(body);
        for (k, v) in headers {
            req = req.header(k, v)
        }
        let response = tokio::select! {biased;_=self.cancel.cancelled()=>return Err("账号已切换".into()),r=req.send()=>r.map_err(network)?};
        let status = response.status();
        let v: Value = response
            .json()
            .await
            .map_err(|_| format!("{service} HTTP {status} 响应无效"))?;
        if !status.is_success() || v["Code"].is_string() {
            return Err(format!(
                "{action} HTTP {} {}",
                status.as_u16(),
                strv(&v["Code"])
            ));
        }
        Ok(v)
    }
    async fn ram(&self, action: &str, params: &[(&str, &str)]) -> Reply {
        let auth = self.auth.read().unwrap().clone();
        self.rpc("ram", action, params, &auth).await
    }
    async fn keys(&self, name: &str) -> Reply {
        let v = self.ram("ListAccessKeys", &[("UserName", name)]).await?;
        Ok(Value::Array(
            list(&v["AccessKeys"]["AccessKey"])
                .iter()
                .map(access_key)
                .collect(),
        ))
    }
    pub async fn users(&self, ch: &str, a: &Value) -> Reply {
        if ch == "ram:listUsers" {
            let mut users = vec![];
            let mut next = String::new();
            let mut seen = HashSet::new();
            loop {
                let mut p = vec![("MaxItems", "1000")];
                if !next.is_empty() {
                    p.push(("Marker", &next))
                }
                let v = self.ram("ListUsers", &p).await?;
                for u in list(&v["Users"]["User"]) {
                    users.push(json!({"userName":u["UserName"],"displayName":u["DisplayName"],"comments":u["Comments"],"createDate":u["CreateDate"]}));
                }
                if v["IsTruncated"] != true {
                    break;
                }
                next = strv(&v["Marker"]).into();
                marker(&mut seen, &next)?;
            }
            return Ok(Value::Array(users));
        }
        let name = required(&a[0])?;
        let user = ("UserName", name);
        match ch {
            "ram:saveUser" => {
                if strv(&a[3]).is_empty() {
                    self.ram(
                        "CreateUser",
                        &[
                            user,
                            ("DisplayName", strv(&a[1])),
                            ("Comments", strv(&a[2])),
                        ],
                    )
                    .await?;
                } else {
                    self.ram(
                        "UpdateUser",
                        &[
                            ("UserName", strv(&a[3])),
                            ("NewUserName", name),
                            ("NewDisplayName", strv(&a[1])),
                            ("NewComments", strv(&a[2])),
                        ],
                    )
                    .await?;
                }
            }
            "ram:listAccessKeys" => return self.keys(name).await,
            "ram:createAccessKey" => {
                let v = self.ram("CreateAccessKey", &[user]).await?;
                let key = &v["AccessKey"];
                required(&key["AccessKeyId"])?;
                let mut result = access_key(key);
                result["accessKeySecret"] = required(&key["AccessKeySecret"])?.into();
                return Ok(result);
            }
            "ram:removeAccessKey" => {
                self.ram(
                    "DeleteAccessKey",
                    &[user, ("UserAccessKeyId", required(&a[1])?)],
                )
                .await?;
            }
            "ram:removeUser" => {
                let policies = self.ram("ListPoliciesForUser", &[user]).await?;
                for v in list(&policies["Policies"]["Policy"]) {
                    self.ram(
                        "DetachPolicyFromUser",
                        &[
                            user,
                            ("PolicyName", required(&v["PolicyName"])?),
                            ("PolicyType", required(&v["PolicyType"])?),
                        ],
                    )
                    .await?;
                }
                for k in list(&self.keys(name).await?) {
                    self.ram(
                        "DeleteAccessKey",
                        &[user, ("UserAccessKeyId", required(&k["accessKeyId"])?)],
                    )
                    .await?;
                }
                self.ram("DeleteUser", &[user]).await?;
            }
            _ => return Err("无效 RAM 操作".into()),
        }
        Ok(Value::Null)
    }
    async fn domains_for(&self, auth: &Value, probe: bool) -> Result<Vec<String>> {
        let mut names = vec![];
        let mut fetched = 0;
        let mut seen = HashSet::new();
        for page in 1u64.. {
            let v = self
                .rpc(
                    "cdn",
                    "DescribeUserDomains",
                    &[
                        ("PageNumber", &page.to_string()),
                        ("PageSize", if probe { "1" } else { "50" }),
                    ],
                    auth,
                )
                .await?;
            let rows = list(&v["Domains"]["PageData"]);
            for row in rows {
                if row["DomainStatus"] == "online" {
                    names.push(required(&row["DomainName"])?.to_lowercase())
                }
            }
            fetched += rows.len() as u64;
            if probe || fetched >= number(&v["TotalCount"]) {
                break;
            }
            if rows.is_empty() || !seen.insert(rows[0]["DomainName"].clone()) {
                return Err("CDN 返回重复或空白页".into());
            }
        }
        Ok(names)
    }
    async fn domains(&self, auth: &Value, probe: bool) -> Result<Domains> {
        let dedicated = &auth["cdnCredentials"];
        let (primary, other) = tokio::join!(self.domains_for(auth, probe), async {
            if dedicated.is_object() {
                self.domains_for(dedicated, probe).await
            } else {
                Ok(vec![])
            }
        });
        let mut domains = Domains::new();
        let primary = match primary {
            Err(e) if dedicated.is_object() && denied(&e) => vec![],
            v => v?,
        };
        for (source, names) in [("primary", primary), ("dedicated", other?)] {
            for name in names {
                let sources = domains.entry(name).or_default();
                if !sources.contains(&source) {
                    sources.push(source)
                }
            }
        }
        Ok(domains)
    }
    pub async fn cache(&self, ch: &str, a: &Value) -> Reply {
        let auth = self.auth.read().unwrap().clone();
        let domains = self.domains(&auth, false).await?;
        if ch == "cache:domains" {
            return Ok(Value::Array(
                domains
                    .into_iter()
                    .map(|(name, sources)| json!({"domainName":name,"credentialSources":sources}))
                    .collect(),
            ));
        }
        let domain = required(if ch == "cache:refresh" {
            &a[0]["domainName"]
        } else {
            &a[0]
        })?
        .trim()
        .to_lowercase();
        let sources = domains.get(&domain).ok_or("当前凭证无法管理该域名")?;
        if sources.contains(&"dedicated") {
            let result = self
                .cdn_action(&auth["cdnCredentials"], &domain, ch, a)
                .await;
            if !sources.contains(&"primary") || !result.as_ref().is_err_and(|e| denied(e)) {
                return result;
            }
        }
        self.cdn_action(&auth, &domain, ch, a).await
    }
    async fn cdn_action(&self, auth: &Value, domain: &str, ch: &str, a: &Value) -> Reply {
        match ch {
            "cache:refresh" => {
                let urls = refresh_paths(domain, required(&a[0]["objectPath"])?)?;
                let kind = required(&a[0]["objectType"])?;
                if !matches!(kind, "File" | "Directory" | "Regex") {
                    return Err("无效刷新类型".into());
                }
                let v = self
                    .rpc(
                        "cdn",
                        "RefreshObjectCaches",
                        &[("ObjectPath", &urls), ("ObjectType", kind)],
                        auth,
                    )
                    .await?;
                Ok(required(&v["RefreshTaskId"])?.into())
            }
            "cache:quota" => {
                let v = self.rpc("cdn", "DescribeRefreshQuota", &[], auth).await?;
                Ok(
                    json!({"fileQuota":string(&v["UrlQuota"]),"fileRemain":string(&v["UrlRemain"]),"directoryQuota":string(&v["DirQuota"]),"directoryRemain":string(&v["DirRemain"]),"regexQuota":string(&v["RegexQuota"]),"regexRemain":string(&v["RegexRemain"])}),
                )
            }
            "cache:tasks" => {
                let id = strv(&a[1]);
                let mut rows = vec![];
                if !id.is_empty() {
                    let v = self
                        .rpc("cdn", "DescribeRefreshTaskById", &[("TaskId", id)], auth)
                        .await?;
                    rows.extend_from_slice(list(&v["Tasks"]));
                } else {
                    for kind in ["file", "directory", "regex"] {
                        let v = self
                            .rpc(
                                "cdn",
                                "DescribeRefreshTasks",
                                &[
                                    ("DomainName", domain),
                                    ("ObjectType", kind),
                                    ("PageNumber", "1"),
                                    ("PageSize", "100"),
                                ],
                                auth,
                            )
                            .await?;
                        rows.extend_from_slice(list(&v["Tasks"]["CDNTask"]));
                    }
                }
                let mut seen = HashSet::new();
                let mut tasks = vec![];
                for t in rows {
                    let kind = match strv(&t["ObjectType"]).to_lowercase().as_str() {
                        "directory" => "Directory",
                        "regex" => "Regex",
                        _ => "File",
                    };
                    if !seen.insert(json!([t["TaskId"], kind, t["ObjectPath"]])) {
                        continue;
                    }
                    tasks.push(json!({"domainName":domain,"taskId":string(&t["TaskId"]),"objectType":kind,"objectPath":string(&t["ObjectPath"]),"status":t["Status"].as_str().unwrap_or("Pending"),"creationTime":string(&t["CreationTime"]),"description":string(&t["Description"]),"process":string(&t["Process"])}))
                }
                tasks.sort_by(|a, b| strv(&b["creationTime"]).cmp(strv(&a["creationTime"])));
                Ok(Value::Array(tasks))
            }
            _ => Err("无效 CDN 操作".into()),
        }
    }
    pub async fn probe(&self) -> Reply {
        let auth = self.auth.read().unwrap().clone();
        let (oss, cdn, ram, sts) = tokio::join!(
            self.buckets(),
            self.domains(&auth, true),
            self.ram("ListUsers", &[("MaxItems", "1")]),
            self.rpc("sts", "GetCallerIdentity", &[], &auth)
        );
        let row = |service: &str, action: &str, r: Result<String>| {
            let (status, detail) = match r {
                Ok(s) => ("accessible", s),
                Err(e) if denied(&e) => ("denied", e),
                Err(e) => ("error", e),
            };
            json!({"service":service,"permission":format!("{}:{action}",service.to_lowercase()),"status":status,"detail":detail})
        };
        Ok(json!([
            row(
                "OSS",
                "ListBuckets",
                oss.map(|v| list(&v).len().to_string())
            ),
            row("CDN", "DescribeUserDomains", cdn.map(|_| String::new())),
            row(
                "RAM",
                "ListUsers",
                ram.map(|v| list(&v["Users"]["User"]).len().to_string())
            ),
            row(
                "STS",
                "GetCallerIdentity",
                sts.map(|v| v["IdentityType"].as_str().unwrap_or(strv(&v["Arn"])).into())
            )
        ]))
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn validate_refresh() {
        assert!(refresh_paths("a.com", "https://a.com/1\nhttp://a.com/2").is_ok());
        for path in [
            "file:///test",
            "https://a.com@b.com/",
            "https://a.com.evil/",
            "",
        ] {
            assert!(refresh_paths("a.com", path).is_err())
        }
        assert!(denied("Forbidden.RAM"));
        assert!(!denied("Timeout"));
    }
}

#[test]
fn acs3_known_signature() {
    let mut headers = Fields::from([
        ("host".into(), "ram.aliyuncs.com".into()),
        ("x-acs-action".into(), "ListUsers".into()),
        ("x-acs-content-sha256".into(), sha("")),
        ("x-acs-date".into(), "2025-01-01T12:00:00Z".into()),
        ("x-acs-signature-nonce".into(), "1234".into()),
        ("x-acs-version".into(), "2015-05-01".into()),
    ]);
    let params = Fields::from([
        ("Marker".into(), "a b".into()),
        ("MaxItems".into(), "1000".into()),
    ]);
    authorize(
        &mut headers,
        &query(&params, false),
        &json!({"accessKeyId":"ak","accessKeySecret":"sk"}),
    )
    .unwrap();
    assert!(
        headers["authorization"]
            .ends_with("55749e9b631aaacc3b48c0806a997052e286bc86617890b34174485594275c7b")
    );
}
