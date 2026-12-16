use aes_gcm::{
    Aes256Gcm, KeyInit, Nonce,
    aead::{Aead, Payload},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};

const UNAVAILABLE: &str = "系统安全存储不可用，请启用系统密钥环，或关闭“记住登录信息”后连接";

fn cipher(service: &str, create: bool) -> Result<Aes256Gcm, String> {
    let user = if cfg!(debug_assertions) {
        "profiles-dev"
    } else {
        "profiles"
    };
    let entry = keyring::Entry::new(service, user).map_err(|_| UNAVAILABLE)?;
    let key = match entry.get_secret() {
        Ok(value) => value,
        Err(keyring::Error::NoEntry) if create => {
            let mut bytes = vec![0u8; 32];
            getrandom::fill(&mut bytes).map_err(|_| UNAVAILABLE)?;
            entry.set_secret(&bytes).map_err(|_| UNAVAILABLE)?;
            bytes
        }
        Err(_) => return Err(UNAVAILABLE.into()),
    };
    Aes256Gcm::new_from_slice(&key).map_err(|_| UNAVAILABLE.into())
}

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

// Only the SDK service can issue these callbacks. One keyring read covers the whole list.
pub fn handle(service: &str, action: &str, data: Value) -> crate::Reply {
    if action == "seal-profile" {
        let id = data["id"].as_str().ok_or("无效账号")?;
        return seal(&cipher(service, true)?, id, &data["config"]).map(Value::String);
    }
    let cipher = cipher(service, false)?;
    let mut result = Vec::new();
    for profile in data.as_array().ok_or("无效账号")? {
        let id = profile["id"].as_str().ok_or("无效账号")?;
        let label = profile["label"].as_str().ok_or("无效账号")?;
        let encoded = profile["encryptedConfig"].as_str().ok_or("无效密文")?;
        let config = open(&cipher, id, encoded)
            .ok_or_else(|| format!("已保存账号“{label}”无法解密，请检查系统密钥环"))?;
        result.push(json!({"id":id,"label":label,"config":config}))
    }
    Ok(Value::Array(result))
}

#[cfg(test)]
mod tests {
    use super::*;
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
