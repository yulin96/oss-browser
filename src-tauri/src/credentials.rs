use aes_gcm::{
    Aes256Gcm, KeyInit, Nonce,
    aead::{Aead, Payload},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use std::cell::OnceCell;

#[cfg(windows)]
mod dpapi;

const PROFILE_SCOPE: &str = if cfg!(debug_assertions) {
    "profiles-dev"
} else {
    "profiles"
};

const UNAVAILABLE: &str = "系统安全存储不可用，请启用系统密钥环，或关闭“记住登录信息”后连接";

fn cipher(service: &str, create: bool) -> Result<Aes256Gcm, String> {
    let entry = keyring::Entry::new(service, PROFILE_SCOPE).map_err(|_| UNAVAILABLE)?;
    let key = match entry.get_secret() {
        Ok(value) => value,
        Err(keyring::Error::NoEntry) if create && !cfg!(windows) => {
            let mut bytes = vec![0u8; 32];
            getrandom::fill(&mut bytes).map_err(|_| UNAVAILABLE)?;
            entry.set_secret(&bytes).map_err(|_| UNAVAILABLE)?;
            bytes
        }
        Err(_) => return Err(UNAVAILABLE.into()),
    };
    Aes256Gcm::new_from_slice(&key).map_err(|_| UNAVAILABLE.into())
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

pub fn seal_profile(service: &str, id: &str, config: &Value) -> Result<String, String> {
    #[cfg(windows)]
    return dpapi::seal(service, id, config);
    #[cfg(not(windows))]
    seal(&cipher(service, true)?, id, config)
}

// Only older Windows entries need a keyring read. Share it within a single list.
#[derive(Default)]
pub struct ProfileReader(OnceCell<Result<Aes256Gcm, String>>);

impl ProfileReader {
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
            .0
            .get_or_init(|| cipher(service, false))
            .as_ref()
            .map_err(Clone::clone)?;
        Ok(open(key, id, encoded))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(windows)]
    #[test]
    fn windows_protection_binds_account_and_app_and_rejects_tampering() {
        let config = json!({"accessKeySecret":"test-only","alias":"测试"});
        let encrypted = seal_profile("test-app", "account", &config).unwrap();
        let data = encrypted.strip_prefix(dpapi::PREFIX).unwrap();
        assert_eq!(dpapi::open("test-app", "account", data), Some(config));
        assert!(dpapi::open("test-app", "other", data).is_none());
        assert!(dpapi::open("other-app", "account", data).is_none());
        let mut bytes = STANDARD.decode(data).unwrap();
        *bytes.last_mut().unwrap() ^= 1;
        assert!(dpapi::open("test-app", "account", &STANDARD.encode(bytes)).is_none());
    }

    #[test]
    fn reads_existing_aes_profiles() {
        let cipher = Aes256Gcm::new_from_slice(&[9; 32]).unwrap();
        let config = json!({"accessKeySecret":"fixture"});
        let encrypted = seal(&cipher, "account", &config).unwrap();
        let reader = ProfileReader(OnceCell::from(Ok(cipher)));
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
        let reader = ProfileReader(OnceCell::from(Ok(cipher)));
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
            let locked = ProfileReader(OnceCell::from(Err(UNAVAILABLE.into())));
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
