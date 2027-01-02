use aes_gcm::{
    Aes256Gcm, KeyInit, Nonce,
    aead::{Aead, Payload},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use std::{
    cell::OnceCell,
    fs,
    io::{ErrorKind, Write},
    path::{Path, PathBuf},
};
use uuid::Uuid;

#[cfg(windows)]
mod dpapi;

const KEY_FILE: &str = ".profiles.key";
const KEY_LEN: usize = 32;

const PROFILE_SCOPE: &str = if cfg!(debug_assertions) {
    "profiles-dev"
} else {
    "profiles"
};

const UNAVAILABLE: &str = "系统安全存储不可用，请启用系统密钥环，或关闭“记住登录信息”后连接";

pub fn key_path(root: &Path) -> PathBuf {
    root.join(KEY_FILE)
}

#[cfg(not(windows))]
fn write_local_key(path: &Path, key: &[u8]) -> Result<(), String> {
    let dir = path.parent().ok_or(UNAVAILABLE)?;
    let temp = dir.join(format!(".{}.tmp", Uuid::new_v4()));
    let save = || -> std::io::Result<()> {
        fs::create_dir_all(dir)?;
        let mut options = fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&temp)?;
        file.write_all(key)?;
        file.sync_all()?;
        drop(file);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&temp, fs::Permissions::from_mode(0o600))?;
        }
        fs::rename(&temp, path)
    };
    save().map_err(|_| {
        let _ = fs::remove_file(&temp);
        UNAVAILABLE.to_string()
    })
}

fn read_keyring_secret(service: &str) -> Result<Option<Vec<u8>>, String> {
    let entry = keyring::Entry::new(service, PROFILE_SCOPE).map_err(|_| UNAVAILABLE)?;
    match entry.get_secret() {
        Ok(value) => Ok(Some(value)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(_) => Err(UNAVAILABLE.into()),
    }
}

#[cfg(not(windows))]
fn resolve_local_cipher<F>(
    root: &Path,
    create: bool,
    migrate_from_keyring: bool,
    read_legacy: F,
) -> Result<Aes256Gcm, String>
where
    F: FnOnce() -> Result<Option<Vec<u8>>, String>,
{
    let path = key_path(root);
    match fs::read(&path) {
        Ok(bytes) => {
            if bytes.len() != KEY_LEN {
                return Err(UNAVAILABLE.into());
            }
            return Aes256Gcm::new_from_slice(&bytes).map_err(|_| UNAVAILABLE.into());
        }
        Err(e) if e.kind() == ErrorKind::NotFound => {}
        Err(_) => return Err(UNAVAILABLE.into()),
    }

    if migrate_from_keyring {
        if let Some(legacy_key) = read_legacy()? {
            if legacy_key.len() != KEY_LEN {
                return Err(UNAVAILABLE.into());
            }
            let cipher = Aes256Gcm::new_from_slice(&legacy_key).map_err(|_| UNAVAILABLE)?;
            write_local_key(&path, &legacy_key)?;
            return Ok(cipher);
        }
        if !create {
            return Err(UNAVAILABLE.into());
        }
    }

    if !create {
        return Err(UNAVAILABLE.into());
    }

    let mut bytes = vec![0u8; KEY_LEN];
    getrandom::fill(&mut bytes).map_err(|_| UNAVAILABLE)?;
    let cipher = Aes256Gcm::new_from_slice(&bytes).map_err(|_| UNAVAILABLE)?;
    write_local_key(&path, &bytes)?;
    Ok(cipher)
}

fn cipher(
    root: &Path,
    service: &str,
    create: bool,
    migrate_from_keyring: bool,
) -> Result<Aes256Gcm, String> {
    #[cfg(not(windows))]
    {
        resolve_local_cipher(root, create, migrate_from_keyring, || {
            read_keyring_secret(service)
        })
    }
    #[cfg(windows)]
    {
        let _ = (root, create, migrate_from_keyring);
        let key = read_keyring_secret(service)?.ok_or(UNAVAILABLE)?;
        Aes256Gcm::new_from_slice(&key).map_err(|_| UNAVAILABLE.into())
    }
}

#[cfg(any(not(windows), test))]
fn seal(cipher: &Aes256Gcm, id: &str, config: &Value) -> Result<String, String> {
    let mut nonce = [0u8; 12];
    getrandom::fill(&mut nonce).map_err(|_| UNAVAILABLE)?;
    let mut bytes = nonce.to_vec();
    let ciphertext = cipher
        .encrypt(
            &Nonce::from(nonce),
            Payload {
                msg: config.to_string().as_bytes(),
                aad: id.as_bytes(),
            },
        )
        .map_err(|_| UNAVAILABLE)?;
    bytes.extend_from_slice(&ciphertext);
    Ok(STANDARD.encode(bytes))
}

fn open(cipher: &Aes256Gcm, id: &str, encoded: &str) -> Option<Value> {
    let bytes = STANDARD.decode(encoded).ok()?;
    let (nonce, body) = bytes.split_at_checked(12)?;
    let nonce: [u8; 12] = nonce.try_into().ok()?;
    let plaintext = cipher
        .decrypt(
            &Nonce::from(nonce),
            Payload {
                msg: body,
                aad: id.as_bytes(),
            },
        )
        .ok()?;
    serde_json::from_slice(&plaintext).ok()
}

pub fn seal_profile(
    root: &Path,
    service: &str,
    id: &str,
    config: &Value,
    has_existing: bool,
) -> Result<String, String> {
    #[cfg(windows)]
    {
        let _ = (root, has_existing);
        return dpapi::seal(service, id, config);
    }
    #[cfg(not(windows))]
    seal(&cipher(root, service, true, has_existing)?, id, config)
}

// Share a resolved cipher within a single profile list/read operation.
pub struct ProfileReader {
    root: PathBuf,
    has_existing: bool,
    cipher: OnceCell<Result<Aes256Gcm, String>>,
}

impl ProfileReader {
    pub fn new(root: &Path, has_existing: bool) -> Self {
        Self {
            root: root.to_path_buf(),
            has_existing,
            cipher: OnceCell::new(),
        }
    }

    pub fn read(&self, service: &str, profile: &Value) -> Result<Option<Value>, String> {
        let id = profile["id"].as_str().ok_or("无效账号")?;
        let label = profile["label"].as_str().ok_or("无效账号")?;
        let encoded = profile["encryptedConfig"].as_str().ok_or("无效密文")?;
        Ok(self
            .decrypt(service, id, encoded)?
            .filter(Value::is_object)
            .map(|config| json!({"id":id,"label":label,"config":config})))
    }

    fn decrypt(&self, service: &str, id: &str, encoded: &str) -> Result<Option<Value>, String> {
        #[cfg(windows)]
        if let Some(data) = encoded.strip_prefix(dpapi::PREFIX) {
            return Ok(dpapi::open(service, id, data));
        }
        let key = self
            .cipher
            .get_or_init(|| cipher(&self.root, service, false, self.has_existing))
            .as_ref()
            .map_err(Clone::clone)?;
        Ok(open(key, id, encoded))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn reader_with(result: Result<Aes256Gcm, String>) -> ProfileReader {
        ProfileReader {
            root: PathBuf::new(),
            has_existing: true,
            cipher: OnceCell::from(result),
        }
    }

    #[cfg(windows)]
    #[test]
    fn windows_protection_binds_account_and_app_and_rejects_tampering() {
        let dir = tempfile::tempdir().unwrap();
        let config = json!({"accessKeySecret":"test-only","alias":"测试"});
        let encrypted = seal_profile(dir.path(), "test-app", "account", &config, false).unwrap();
        let data = encrypted.strip_prefix(dpapi::PREFIX).unwrap();
        assert_eq!(dpapi::open("test-app", "account", data), Some(config));
        assert!(dpapi::open("test-app", "other", data).is_none());
        assert!(dpapi::open("other-app", "account", data).is_none());
        let mut bytes = STANDARD.decode(data).unwrap();
        *bytes.last_mut().unwrap() ^= 1;
        assert!(dpapi::open("test-app", "account", &STANDARD.encode(bytes)).is_none());
    }

    #[cfg(not(windows))]
    #[test]
    fn fresh_local_key_is_created_without_touching_keyring() {
        let dir = tempfile::tempdir().unwrap();
        let mut keyring_calls = 0;
        let cipher = resolve_local_cipher(dir.path(), true, false, || {
            keyring_calls += 1;
            Ok(Some(vec![1; KEY_LEN]))
        })
        .unwrap();
        assert_eq!(keyring_calls, 0);
        let path = key_path(dir.path());
        assert_eq!(fs::read(&path).unwrap().len(), KEY_LEN);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        }

        let config = json!({"accessKeySecret":"local-secret"});
        let encrypted = seal(&cipher, "account", &config).unwrap();
        let reopened = resolve_local_cipher(dir.path(), false, true, || {
            keyring_calls += 1;
            Err("must not query keyring once local key exists".into())
        })
        .unwrap();
        assert_eq!(keyring_calls, 0);
        assert_eq!(open(&reopened, "account", &encrypted), Some(config));
    }

    #[cfg(not(windows))]
    #[test]
    fn migrates_existing_keyring_key_once_and_never_prompts_again() {
        let dir = tempfile::tempdir().unwrap();
        let legacy_bytes = vec![42u8; KEY_LEN];
        let legacy_cipher = Aes256Gcm::new_from_slice(&legacy_bytes).unwrap();
        let config = json!({"accessKeyId":"AKIA","accessKeySecret":"migrated-secret"});
        let encrypted = seal(&legacy_cipher, "endpoint|AKIA", &config).unwrap();

        let mut keyring_calls = 0;
        let migrated = resolve_local_cipher(dir.path(), false, true, || {
            keyring_calls += 1;
            Ok(Some(legacy_bytes.clone()))
        })
        .unwrap();
        assert_eq!(keyring_calls, 1);
        assert_eq!(fs::read(key_path(dir.path())).unwrap(), legacy_bytes);
        assert_eq!(open(&migrated, "endpoint|AKIA", &encrypted), Some(config.clone()));

        let cached = resolve_local_cipher(dir.path(), false, true, || {
            keyring_calls += 1;
            Err("should not touch keyring after migration".into())
        })
        .unwrap();
        assert_eq!(keyring_calls, 1);
        assert_eq!(open(&cached, "endpoint|AKIA", &encrypted), Some(config));
    }

    #[cfg(not(windows))]
    #[test]
    fn denied_migration_does_not_overwrite_with_random_key() {
        let dir = tempfile::tempdir().unwrap();
        let err = resolve_local_cipher(dir.path(), true, true, || Err(UNAVAILABLE.into()));
        assert!(err.is_err());
        assert!(!key_path(dir.path()).exists());
    }

    #[cfg(not(windows))]
    #[test]
    fn rejects_corrupted_local_key_file() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(key_path(dir.path()), b"short").unwrap();
        let err = resolve_local_cipher(dir.path(), true, false, || Ok(None));
        assert!(err.is_err());
    }

    #[test]
    fn reads_existing_aes_profiles() {
        let cipher = Aes256Gcm::new_from_slice(&[9; 32]).unwrap();
        let config = json!({"accessKeySecret":"fixture"});
        let encrypted = seal(&cipher, "account", &config).unwrap();
        let reader = reader_with(Ok(cipher));
        let row = json!({"id":"account","label":"test","encryptedConfig":encrypted});
        assert_eq!(
            reader.read("test", &row).unwrap().unwrap()["config"],
            config
        );
    }

    #[test]
    fn unreadable_records_are_isolated_without_hiding_keyring_errors() {
        let cipher = Aes256Gcm::new_from_slice(&[9; 32]).unwrap();
        let config = json!({"accessKeyId":"good","accessKeySecret":"fixture"});
        let encrypted = seal(&cipher, "endpoint|good", &config).unwrap();
        let reader = reader_with(Ok(cipher));
        let rows = [
            json!({"id":"endpoint|bad","label":"locked","encryptedConfig":"invalid"}),
            json!({"id":"endpoint|good","label":"working","encryptedConfig":encrypted}),
        ];
        let profiles = crate::profiles::list(&reader, "test", &rows).unwrap();
        assert_eq!(profiles[0]["needsLogin"], true);
        assert_eq!(profiles[1]["accessKeyId"], "good");
        assert!(!profiles.to_string().contains("fixture"));
        #[cfg(not(windows))]
        {
            let locked = reader_with(Err(UNAVAILABLE.into()));
            assert_eq!(
                crate::profiles::list(&locked, "test", &rows).unwrap_err(),
                UNAVAILABLE
            );
        }
    }

    #[test]
    fn authenticates_account_and_ciphertext() {
        let cipher = Aes256Gcm::new_from_slice(&[7; 32]).unwrap();
        let config = json!({"accessKeySecret":"fixture","alias":"测试"});
        let encrypted = seal(&cipher, "account", &config).unwrap();
        assert_ne!(encrypted, seal(&cipher, "account", &config).unwrap());
        assert_eq!(open(&cipher, "account", &encrypted), Some(config));
        assert_eq!(open(&cipher, "other", &encrypted), None);
        let mut modified = STANDARD.decode(encrypted).unwrap();
        modified[12] ^= 1;
        assert_eq!(open(&cipher, "account", &STANDARD.encode(modified)), None);
        assert_eq!(open(&cipher, "account", "AAAA"), None);
    }
}
