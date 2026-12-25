use super::*;
use tauri_plugin_updater::{Update, UpdaterExt};

const DEFAULT_REPOSITORY: &str = "adam10000423-oss/Auralane";
pub struct UpdateState(pub AsyncMutex<Pending>);
#[derive(Default)]
pub struct Pending { update: Option<Update>, downloaded: bool, auto_check_started: bool }

pub fn repository(value: &str) -> Result<String, String> {
    let value = value.trim().trim_start_matches("https://github.com/").trim_end_matches('/');
    let parts: Vec<_> = value.split('/').collect();
    if parts.len() != 2 || parts.iter().any(|part| part.is_empty() || *part == "." || *part == ".." || !part.bytes().all(|c| c.is_ascii_alphanumeric() || b"-_.".contains(&c))) {
        return Err("Invalid GitHub repository".into());
    }
    Ok(value.into())
}

fn configuration(app: &tauri::AppHandle, repository: &str) -> Result<(String, String), String> {
    #[cfg(any(debug_assertions, feature = "updater-integration-test"))]
    if std::env::var_os("AURALANE_TAURI_TEST_DATA").is_some() {
        let file = data_directory(app)?.join("test-updater.json");
        if file.exists() {
            let config: Value = serde_json::from_slice(&fs::read(file).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
            let endpoint = config["endpoint"].as_str().ok_or("Missing test endpoint")?;
            let url = tauri::Url::parse(endpoint).map_err(|e| e.to_string())?;
            if url.scheme() != "http" || url.host_str() != Some("127.0.0.1") || url.port().is_none() || !url.username().is_empty() || url.password().is_some() { return Err("Test endpoint must be loopback-only".into()); }
            return Ok((config["pubkey"].as_str().ok_or("Missing test public key")?.into(), endpoint.into()));
        }
    }
    let key = include_str!("../updater.pub").trim();
    if key.is_empty() { return Err("Tauri 更新簽章公鑰尚未設定；不會安裝 Electron 或未簽章的更新。".into()); }
    Ok((key.into(), format!("https://github.com/{repository}/releases/download/tauri-updates/latest-tauri.json")))
}

fn event(app: &tauri::AppHandle, value: Value) { let _ = app.emit_to("main", "update-event", value); }
fn available(update: &Update) -> Value {
    json!({"type":"available","version":update.version,"releaseName":format!("Auralane {}", update.version),"releaseNotes":update.body.clone().unwrap_or_default()})
}

async fn prepare_install(app: &tauri::AppHandle) -> Result<(), String> {
    auxiliary::shutdown(app).await?;
    let service = app.state::<Runtime>().service.lock().await.take();
    if let Some(service) = service { service.shutdown().await?; }
    Ok(())
}

pub async fn status(app: &tauri::AppHandle, runtime: &Runtime) -> Result<Value, String> {
    let repo = runtime.store.lock().unwrap().value["updateRepository"].as_str().unwrap_or(DEFAULT_REPOSITORY).to_string();
    let state = app.state::<UpdateState>();
    let mut pending = state.0.lock().await;
    let config = configuration(app, &repo);
    let result = json!({"packaged":true,"version":format!("{}-tauri-preview", app.package_info().version),"repository":repo,
        "configured":config.is_ok(),"configurationError":config.as_ref().err(),"availableRelease":pending.update.as_ref().map(|update| if pending.downloaded { json!({"type":"downloaded","version":update.version}) } else { available(update) }),"downloaded":pending.downloaded});
    if config.is_ok() && !pending.auto_check_started {
        pending.auto_check_started = true;
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_secs(2)).await;
            let runtime = app.state::<Runtime>();
            let _ = check(&app, &runtime, &json!(repo)).await;
        });
    }
    Ok(result)
}

pub async fn check(app: &tauri::AppHandle, runtime: &Runtime, value: &Value) -> Result<Value, String> {
    let repo = repository(value.as_str().unwrap_or(DEFAULT_REPOSITORY))?;
    let state = app.state::<UpdateState>();
    let mut pending = state.0.try_lock().map_err(|_| "An update operation is already running")?;
    runtime.store.lock().unwrap().set("updateRepository", json!(repo))?;
    pending.update = None;
    pending.downloaded = false;
    event(app, json!({"type":"checking"}));
    let outcome = async {
        let (key, endpoint) = configuration(app, &repo)?;
        let updater = app.updater_builder().pubkey(key).endpoints(vec![endpoint.parse().map_err(|_| "Invalid update endpoint")?]).map_err(|e| e.to_string())?
            .timeout(std::time::Duration::from_secs(30)).build().map_err(|e| e.to_string())?;
        let mut update = updater.check().await.map_err(|e| format!("Tauri update check failed: {e}"))?;
        if let Some(update) = &mut update { update.timeout = Some(std::time::Duration::from_secs(120)); }
        pending.downloaded = false;
        if let Some(update) = &update {
            validate_download(update, &repo)?;
            let cache = data_directory(app)?.join("verified-update.bin");
            if fs::metadata(&cache).is_ok_and(|meta| meta.len() <= 512 * 1024 * 1024) {
                if let Ok(bytes) = fs::read(cache) { pending.downloaded = update.verify(&bytes).is_ok(); }
            }
            event(app, available(update));
            if pending.downloaded { event(app, json!({"type":"downloaded","version":update.version})); }
        } else {
            let _ = fs::remove_file(data_directory(app)?.join("verified-update.bin"));
            event(app, json!({"type":"current","version":app.package_info().version.to_string()}));
        }
        pending.update = update;
        Ok(json!({"packaged":true,"repository":repo,"availableRelease":pending.update.as_ref().map(available)}))
    }.await;
    if let Err(error) = &outcome { event(app, json!({"type":"error","message":error})); }
    outcome
}

fn validate_download(update: &Update, repo: &str) -> Result<(), String> {
    let url = &update.download_url;
    #[cfg(any(debug_assertions, feature = "updater-integration-test"))]
    if std::env::var_os("AURALANE_TAURI_TEST_DATA").is_some() && url.scheme() == "http" && url.host_str() == Some("127.0.0.1") { return Ok(()); }
    let prefix = format!("/{repo}/releases/download/tauri-");
    if url.scheme() != "https" || url.host_str() != Some("github.com") || !url.username().is_empty() || url.password().is_some() || !url.path().starts_with(&prefix)
        || !url.path_segments().and_then(|s| s.last()).is_some_and(|name| name.starts_with("Auralane-Tauri-") && name.ends_with(".exe")) {
        return Err("Rejected non-Tauri update asset".into());
    }
    Ok(())
}

pub async fn download(app: &tauri::AppHandle, install_after: bool) -> Result<Value, String> {
    let state = app.state::<UpdateState>();
    let mut pending = state.0.try_lock().map_err(|_| "An update operation is already running")?;
    let update = pending.update.clone().ok_or("Check for a signed Tauri update first")?;
    let result = async {
        let mut received = 0u64;
        let mut last = std::time::Instant::now();
        let bytes = update.download(|size, total| {
            received += size as u64;
            if last.elapsed().as_millis() >= 150 {
                event(app, json!({"type":"progress","percent":total.filter(|v| *v > 0).map(|n| (received as f64 / n as f64 * 100.).min(100.)).unwrap_or(0.),"transferred":received,"total":total}));
                last = std::time::Instant::now();
            }
        }, || {}).await.map_err(|e| format!("Update download or signature verification failed: {e}"))?;
        let path = data_directory(app)?.join("verified-update.bin");
        fs::write(path.with_extension("tmp"), &bytes).map_err(|e| e.to_string())?;
        fs::rename(path.with_extension("tmp"), path).map_err(|e| e.to_string())?;
        pending.downloaded = true;
        event(app, json!({"type":"downloaded","version":update.version}));
        if install_after {
            if cfg!(debug_assertions) { return Err("Debug preview: signature verified and download ready; installation is enabled only in packaged release builds.".into()); }
            prepare_install(app).await?;
            update.install(&bytes).map_err(|e| e.to_string())?;
        }
        Ok(json!({"downloaded":true,"version":update.version}))
    }.await;
    if let Err(error) = &result { event(app, json!({"type":"error","message":error})); }
    result
}

pub async fn install(app: &tauri::AppHandle) -> Result<Value, String> {
    if cfg!(debug_assertions) { return Err("Use an installed release build to install updates".into()); }
    let state = app.state::<UpdateState>();
    let pending = state.0.try_lock().map_err(|_| "An update operation is already running")?;
    let update = pending.update.as_ref().ok_or("Check for updates first")?;
    if !pending.downloaded { return Err("Download and verify the update first".into()); }
    let bytes = fs::read(data_directory(app)?.join("verified-update.bin")).map_err(|e| e.to_string())?;
    update.verify(&bytes).map_err(|e| e.to_string())?;
    prepare_install(app).await?;
    update.install(&bytes).map_err(|e| e.to_string())?;
    Ok(json!({"installing":true}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn repository_input_is_not_an_endpoint_or_path() {
        assert_eq!(repository("https://github.com/adam10000423-oss/Auralane/").unwrap(), DEFAULT_REPOSITORY);
        for value in ["a/..", "a/b/c", "https://evil.test/a/b", "a/b?x=1", "a\\b"] { assert!(repository(value).is_err()); }
    }
}
