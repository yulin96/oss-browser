use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::Value;
use std::ptr::{null, null_mut};
use windows_sys::Win32::{
    Foundation::LocalFree,
    Security::Cryptography::{
        CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN, CryptProtectData, CryptUnprotectData,
    },
};
use zeroize::{Zeroize, Zeroizing};

pub const PREFIX: &str = "dpapi-v1:";
const UNAVAILABLE: &str = "Windows 无法保护登录信息，请关闭“记住登录信息”后重试。";

fn blob(bytes: &[u8]) -> Option<CRYPT_INTEGER_BLOB> {
    Some(CRYPT_INTEGER_BLOB {
        cbData: bytes.len().try_into().ok()?,
        pbData: bytes.as_ptr().cast_mut(),
    })
}

fn transform(service: &str, id: &str, bytes: &[u8], protect: bool) -> Option<Zeroizing<Vec<u8>>> {
    let context = format!("{service}\0{}\0{id}", super::PROFILE_SCOPE);
    let entropy = blob(context.as_bytes())?;
    let input = blob(bytes)?;
    let mut output = CRYPT_INTEGER_BLOB::default();
    // DPAPI only reads the borrowed input buffers. Omitting LOCAL_MACHINE binds
    // the ciphertext to the signed-in Windows user.
    let ok = unsafe {
        if protect {
            CryptProtectData(
                &input,
                null(),
                &entropy,
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        } else {
            CryptUnprotectData(
                &input,
                null_mut(),
                &entropy,
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        }
    };
    if ok == 0 || output.pbData.is_null() {
        return None;
    }
    // DPAPI allocates the output with LocalAlloc. Wipe its copy before freeing it.
    unsafe {
        let data = std::slice::from_raw_parts_mut(output.pbData, output.cbData as usize);
        let result = Zeroizing::new(data.to_vec());
        data.zeroize();
        LocalFree(output.pbData.cast());
        Some(result)
    }
}

pub fn seal(service: &str, id: &str, config: &Value) -> Result<String, String> {
    let plain = Zeroizing::new(serde_json::to_vec(config).map_err(|_| UNAVAILABLE)?);
    let encrypted = transform(service, id, &plain, true).ok_or(UNAVAILABLE)?;
    Ok(format!("{PREFIX}{}", STANDARD.encode(&*encrypted)))
}

pub fn open(service: &str, id: &str, encoded: &str) -> Option<Value> {
    let encrypted = STANDARD.decode(encoded).ok()?;
    let plain = transform(service, id, &encrypted, false)?;
    serde_json::from_slice(&plain).ok()
}
