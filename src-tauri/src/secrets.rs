use std::{fs, path::Path};

#[cfg(windows)]
fn protect(input: &[u8], decrypt: bool) -> Result<Vec<u8>, String> {
    use windows_sys::Win32::{Foundation::LocalFree, Security::Cryptography::{CryptProtectData, CryptUnprotectData, CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN}};
    let source = CRYPT_INTEGER_BLOB { cbData: input.len().try_into().map_err(|_| "Secret too large")?, pbData: input.as_ptr() as *mut u8 };
    let mut output = CRYPT_INTEGER_BLOB { cbData: 0, pbData: std::ptr::null_mut() };
    // DPAPI owns the output allocation. No passwords or unwrapped key are written to disk.
    let ok = unsafe {
        if decrypt {
            CryptUnprotectData(&source, std::ptr::null_mut(), std::ptr::null(), std::ptr::null(), std::ptr::null(), CRYPTPROTECT_UI_FORBIDDEN, &mut output)
        } else {
            CryptProtectData(&source, std::ptr::null(), std::ptr::null(), std::ptr::null(), std::ptr::null(), CRYPTPROTECT_UI_FORBIDDEN, &mut output)
        }
    };
    if ok == 0 { return Err(format!("Windows secret protection failed: {}", std::io::Error::last_os_error())); }
    let result = unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec() };
    unsafe { LocalFree(output.pbData as *mut std::ffi::c_void); }
    Ok(result)
}

#[cfg(not(windows))]
fn protect(_input: &[u8], _decrypt: bool) -> Result<Vec<u8>, String> {
    Err("Native secret storage is not yet implemented on this platform".into())
}

pub fn load_key(directory: &Path) -> Result<String, String> {
    fs::create_dir_all(directory).map_err(|e| e.to_string())?;
    let file = directory.join("service-key.dpapi");
    let key = if file.exists() {
        protect(&fs::read(&file).map_err(|e| e.to_string())?, true)?
    } else {
        let mut key = vec![0; 32];
        getrandom::fill(&mut key).map_err(|e| e.to_string())?;
        let wrapped = protect(&key, false)?;
        let temporary = file.with_extension("tmp");
        fs::write(&temporary, wrapped).map_err(|e| e.to_string())?;
        fs::rename(&temporary, file).map_err(|e| e.to_string())?;
        key
    };
    if key.len() != 32 { return Err("Invalid protected service key".into()); }
    Ok(key.iter().map(|byte| format!("{byte:02x}")).collect())
}
