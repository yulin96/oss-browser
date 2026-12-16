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
pub fn run(root: &Path, service: &str, ch: &str, args: &Value) -> Reply {
    let _guard = STORE.lock().unwrap();
    let path = root.join("profiles-v2.json");
    if ch == "profiles:clear" {
        return match fs::remove_file(path) {
            Ok(()) => Ok(Value::Null),
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(Value::Null),
            Err(e) => Err(e.to_string()),
        };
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
            return Ok(json!([]));
        }
        return Ok(Value::Array(
            credentials::open_profiles(service, &entries)?
                .iter()
                .map(summary)
                .collect(),
        ));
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
        let profile = if ch == "profiles:save" {
            args[0].clone()
        } else {
            let stored = &entries[index.ok_or("未找到已保存账号")?];
            let mut p = credentials::open_profiles(service, std::slice::from_ref(stored))?
                .pop()
                .ok_or("未找到已保存账号")?;
            match ch {
                "profiles:connect" => return Ok(p),
                "profiles:setSecure" => p["config"]["secure"] = args[1].clone(),
                "profiles:setCdnCredentials" => p["config"]["cdnCredentials"] = args[1].clone(),
                _ => return Err("未知账号操作".into()),
            }
            p
        };
        let label = profile["label"].as_str().ok_or("无效账号")?;
        let sealed = credentials::seal_profile(service, id, &profile["config"])?;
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
