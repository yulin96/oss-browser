use crate::{Reply, cloud::*, credentials};
use serde_json::{Value, json};
use std::{
    fs,
    io::{ErrorKind, Write},
    path::Path,
    sync::Mutex,
};
use uuid::Uuid;
static STORE: Mutex<()> = Mutex::new(());

pub fn atomic(path: &Path, data: &Value) -> Result<()> {
    let dir = path.parent().ok_or("存储路径无效")?;
    let temp = dir.join(format!(".{}.tmp", Uuid::new_v4()));
    let save = || -> std::io::Result<()> {
        fs::create_dir_all(dir)?;
        let mut f = fs::File::create_new(&temp)?;
        f.write_all(data.to_string().as_bytes())?;
        f.sync_all()?;
        drop(f);
        fs::rename(&temp, path)
    };
    save().map_err(|e| {
        let _ = fs::remove_file(&temp);
        e.to_string()
    })
}
pub fn summary(profile: &Value) -> Value {
    let config = &profile["config"];
    let mut v = json!({"id":profile["id"],"label":profile["label"],"hasStsToken":!strv(&config["stsToken"]).is_empty(),"hasCdnCredentials":config["cdnCredentials"].is_object()});
    for key in [
        "endpoint",
        "endpointMode",
        "accessKeyId",
        "secure",
        "remember",
        "alias",
        "presetPath",
        "region",
    ] {
        if !config[key].is_null() {
            v[key] = config[key].clone()
        }
    }
    if let Some(id) = config["cdnCredentials"]["accessKeyId"].as_str() {
        v["cdnAccessKeyId"] = id.into()
    }
    v
}
pub(crate) fn list(reader: &credentials::ProfileReader, service: &str, entries: &[Value]) -> Reply {
    let mut profiles = Vec::with_capacity(entries.len());
    for entry in entries {
        match reader.read(service, entry) {
            Ok(Some(profile)) => profiles.push(summary(&profile)),
            Err(e) if !cfg!(windows) => return Err(e),
            Ok(None) | Err(_) => {
                // Keep inaccessible records in place. The ID already contains
                // the endpoint and public key ID, but no secret or token.
                let (endpoint, access_key) =
                    strv(&entry["id"]).rsplit_once('|').unwrap_or_default();
                profiles.push(json!({
                        "id":entry["id"], "label":entry["label"], "needsLogin":true,
                        "endpoint":endpoint, "accessKeyId":access_key, "secure":true,
                        "endpointMode":if endpoint=="oss-cn-hangzhou.aliyuncs.com" {"public"} else {"custom"},
                        "remember":true, "hasCdnCredentials":false
                    }));
            }
        }
    }
    Ok(Value::Array(profiles))
}

pub fn run(root: &Path, service: &str, ch: &str, args: &Value) -> Reply {
    let _guard = STORE.lock().unwrap();
    let path = root.join("profiles-v2.json");
    if ch == "profiles:clear" {
        let removed = match fs::remove_file(path) {
            Ok(()) => Ok(Value::Null),
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(Value::Null),
            Err(e) => Err(e.to_string()),
        };
        let _ = fs::remove_file(credentials::key_path(root));
        return removed;
    }
    let mut entries: Vec<Value> = match fs::read(&path) {
        Ok(v) => serde_json::from_slice(&v).map_err(|_| "已保存账号文件损坏")?,
        Err(e) if e.kind() == ErrorKind::NotFound => vec![],
        Err(e) => return Err(e.to_string()),
    };
    for v in &entries {
        for k in ["id", "label", "encryptedConfig"] {
            v[k].as_str().ok_or("已保存账号文件损坏")?;
        }
    }
    if ch == "profiles:list" {
        if entries.is_empty() {
            return Ok(Value::Array(vec![]));
        }
        return list(&credentials::ProfileReader::new(root, true), service, &entries);
    }
    let id = required(if ch == "profiles:save" {
        &args[0]["id"]
    } else {
        &args[0]
    })?;
    let index = entries.iter().position(|p| p["id"] == id);
    if ch == "profiles:remove" {
        entries.retain(|p| p["id"] != id)
    } else {
        let has_existing = !entries.is_empty();
        let profile = if ch == "profiles:save" {
            args[0].clone()
        } else {
            let stored = &entries[index.ok_or("未找到已保存账号")?];
            let mut p = credentials::ProfileReader::new(root, true)
                .read(service, stored)?
                .ok_or("无法解密此账号，请重新输入登录信息。")?;
            match ch {
                "profiles:connect" => return Ok(p),
                "profiles:setSecure" => p["config"]["secure"] = args[1].clone(),
                "profiles:setCdnCredentials" => p["config"]["cdnCredentials"] = args[1].clone(),
                _ => return Err("未知账号操作".into()),
            }
            p
        };
        let label = profile["label"].as_str().ok_or("无效账号")?;
        let sealed = credentials::seal_profile(root, service, id, &profile["config"], has_existing)?;
        let record = json!({"id":id,"label":label,"encryptedConfig":sealed});
        if let Some(i) = index {
            entries[i] = record
        } else {
            entries.insert(0, record)
        }
    }
    atomic(&path, &Value::Array(entries))?;
    Ok(Value::Null)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(windows)]
    #[test]
    fn windows_account_round_trip_with_inaccessible_record() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let path = root.join("profiles-v2.json");
        let locked =
            json!({"id":"oss.example|old","label":"old","encryptedConfig":"dpapi-v1:broken"});
        atomic(&path, &json!([locked])).unwrap();
        let id = "oss.example|new";
        let config = json!({
            "endpoint":"oss.example","accessKeyId":"new","accessKeySecret":"test-primary-secret",
            "stsToken":"test-session-token","secure":true,"remember":true,
            "cdnCredentials":{"accessKeyId":"cdn","accessKeySecret":"test-cdn-secret"}
        });
        let call = |ch, args| run(root, "test-app", ch, &args).unwrap();
        call(
            "profiles:save",
            json!([{"id":id,"label":"测试","config":config}]),
        );
        let stored = fs::read_to_string(&path).unwrap();
        let records: Value = serde_json::from_str(&stored).unwrap();
        assert!(strv(&records[0]["encryptedConfig"]).starts_with("dpapi-v1:"));
        assert_eq!(records[1], locked);
        let list = call("profiles:list", json!([]));
        assert_eq!(list[0]["cdnAccessKeyId"], "cdn");
        assert_eq!(list[1]["needsLogin"], true);
        assert_eq!(list[1]["accessKeyId"], "old");
        assert_eq!(fs::read_to_string(&path).unwrap(), stored);
        for secret in [
            "test-primary-secret",
            "test-session-token",
            "test-cdn-secret",
        ] {
            assert!(!stored.contains(secret));
            assert!(!list.to_string().contains(secret));
        }
        assert_eq!(call("profiles:connect", json!([id]))["config"], config);
        call("profiles:setSecure", json!([id, false]));
        call("profiles:setCdnCredentials", json!([id, null]));
        let updated = call("profiles:connect", json!([id]));
        assert_eq!(updated["config"]["secure"], false);
        assert!(updated["config"]["cdnCredentials"].is_null());
        call(
            "profiles:save",
            json!([{"id":locked["id"],"label":"old","config":{"accessKeyId":"old"}}]),
        );
        let list = call("profiles:list", json!([]));
        assert_eq!(list.as_array().unwrap().len(), 2);
        assert!(list[1]["needsLogin"].is_null());
    }

    #[cfg(not(windows))]
    #[test]
    fn local_key_account_round_trip_without_keyring() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let id = "oss.example|new";
        let config = json!({
            "endpoint":"oss.example","accessKeyId":"new","accessKeySecret":"test-primary-secret",
            "stsToken":"test-session-token","secure":true,"remember":true,
            "cdnCredentials":{"accessKeyId":"cdn","accessKeySecret":"test-cdn-secret"}
        });
        let call = |ch, args| run(root, "test-app", ch, &args).unwrap();
        assert_eq!(call("profiles:list", json!([])), json!([]));
        assert!(!credentials::key_path(root).exists());

        call(
            "profiles:save",
            json!([{"id":id,"label":"测试","config":config}]),
        );
        assert!(credentials::key_path(root).exists());
        let list = call("profiles:list", json!([]));
        assert_eq!(list[0]["accessKeyId"], "new");
        assert_eq!(list[0]["cdnAccessKeyId"], "cdn");
        assert!(!list.to_string().contains("test-primary-secret"));
        assert_eq!(call("profiles:connect", json!([id]))["config"], config);

        call("profiles:setSecure", json!([id, false]));
        assert_eq!(call("profiles:connect", json!([id]))["config"]["secure"], false);

        call("profiles:clear", json!([]));
        assert!(!credentials::key_path(root).exists());
        assert_eq!(call("profiles:list", json!([])), json!([]));
    }

    #[test]
    fn summary_excludes_secrets() {
        let v = summary(
            &json!({"id":"test","config":{"accessKeySecret":"secret","stsToken":"secret","cdnCredentials":{"accessKeyId":"cdn","accessKeySecret":"secret"}}}),
        );
        assert!(!v.to_string().contains("secret"));
        assert_eq!(v["cdnAccessKeyId"], "cdn");
    }
    #[test]
    fn preserve_invalid_file() {
        let dir = std::env::temp_dir().join(Uuid::new_v4().to_string());
        let path = dir.join("profiles-v2.json");
        atomic(&path, &json!([])).unwrap();
        atomic(&path, &json!([{}])).unwrap();
        assert!(run(&dir, "", "profiles:remove", &json!(["a"])).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), "[{}]");
        fs::remove_dir_all(dir).unwrap();
    }
}
