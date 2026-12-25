use super::*;

pub fn open_target(target: &str) -> Result<(), String> {
    #[cfg(windows)]
    {
        let explorer = PathBuf::from(std::env::var_os("WINDIR").ok_or("Windows directory unavailable")?).join("explorer.exe");
        std::process::Command::new(explorer).arg(target).spawn().map_err(|e| e.to_string())?;
        Ok(())
    }
    #[cfg(not(windows))]
    { let _ = target; Err("Native opener is not configured on this platform".into()) }
}

pub fn lastfm_url(value: &str) -> Result<String, String> {
    let url = tauri::Url::parse(value).map_err(|e| e.to_string())?;
    if url.origin().ascii_serialization() != "https://www.last.fm" || url.path() != "/api/auth/"
        || !url.username().is_empty() || url.password().is_some() || url.fragment().is_some()
        || url.query_pairs().any(|(key, _)| key != "api_key" && key != "token") {
        return Err("Invalid authorization URL".into());
    }
    Ok(url.into())
}

pub fn drive_url(value: &str) -> Result<String, String> {
    let url = tauri::Url::parse(value).map_err(|_| "Invalid Drive authorization URL")?;
    let query: HashMap<_, _> = url.query_pairs().into_owned().collect();
    let redirect = query.get("redirect_uri").and_then(|v| tauri::Url::parse(v).ok()).ok_or("Invalid Drive callback")?;
    if value.len() > 4096 || url.origin().ascii_serialization() != "https://accounts.google.com" || url.path() != "/o/oauth2/v2/auth"
        || !url.username().is_empty() || url.password().is_some() || url.fragment().is_some()
        || redirect.scheme() != "http" || redirect.host_str() != Some("127.0.0.1") || redirect.port().is_none() || redirect.path() != "/oauth/drive"
        || !redirect.username().is_empty() || redirect.password().is_some() || redirect.query().is_some() || redirect.fragment().is_some()
        || query.get("scope").map(String::as_str) != Some("https://www.googleapis.com/auth/drive.appdata")
        || query.get("response_type").map(String::as_str) != Some("code") || query.get("code_challenge_method").map(String::as_str) != Some("S256")
        || url.query_pairs().any(|(key, _)| !["client_id", "redirect_uri", "response_type", "scope", "state", "code_challenge", "code_challenge_method", "access_type", "prompt"].contains(&key.as_ref())) {
        return Err("Invalid Drive authorization URL".into());
    }
    Ok(url.into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn drive_authorization_has_a_fixed_provider_scope_and_loopback_callback() {
        let valid = "https://accounts.google.com/o/oauth2/v2/auth?client_id=test.apps.googleusercontent.com&redirect_uri=http%3A%2F%2F127.0.0.1%3A4567%2Foauth%2Fdrive&response_type=code&scope=https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fdrive.appdata&code_challenge_method=S256&state=test&code_challenge=test";
        assert!(drive_url(valid).is_ok());
        assert!(drive_url(&valid.replace("accounts.google.com", "accounts.google.com.evil.test")).is_err());
        assert!(drive_url(&valid.replace("127.0.0.1", "192.168.1.1")).is_err());
        assert!(drive_url(&valid.replace("drive.appdata", "drive")).is_err());
        assert!(drive_url(&(valid.to_owned() + "&other=bad")).is_err());
    }
    #[test]
    fn external_opener_only_accepts_lastfm_authorization() {
        assert!(lastfm_url("https://www.last.fm/api/auth/?api_key=test&token=test").is_ok());
        for url in ["file:///C:/Windows", "https://www.last.fm.evil.test/api/auth/", "https://www.last.fm/api/auth/?other=1", "https://user@www.last.fm/api/auth/"] {
            assert!(lastfm_url(url).is_err());
        }
    }
}
