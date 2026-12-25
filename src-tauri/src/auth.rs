use super::*;

pub(super) fn allowed(url: &tauri::Url) -> bool {
    let host = url.host_str().unwrap_or("");
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() || url.port().is_some() { return false; }
    if ["youtube.com", "music.youtube.com", "accounts.youtube.com", "www.youtube.com"].contains(&host) { return true; }
    let source: Value = serde_json::from_str(include_str!("../../src/config/google-login-domains.json")).unwrap_or(Value::Null);
    source["domains"].as_str().unwrap_or("").split_whitespace().any(|domain| {
        let domain = domain.trim_start_matches('.');
        host == domain || host.ends_with(&format!(".{domain}"))
    })
}

fn valid_profile(id: &str) -> bool { !id.is_empty() && id.len() <= 40 && id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-') }

pub fn active_id(runtime: &Runtime) -> String {
    runtime.store.lock().unwrap().value["activeProfile"].as_str().filter(|id| valid_profile(id)).unwrap_or("default").to_owned()
}

pub fn summary(runtime: &Runtime) -> Value {
    let mut summary = runtime.auth.lock().unwrap().clone();
    summary["profiles"] = runtime.store.lock().unwrap().value["profiles"].as_array().cloned().unwrap_or_default().into();
    summary
}

async fn refresh(app: tauri::AppHandle, window: WebviewWindow, profile: String) -> Result<Value, String> {
    let epoch = {
        let runtime = app.state::<Runtime>();
        if *runtime.auth_intent.lock().unwrap() != profile { return Err("Account selection changed".into()); }
        runtime.auth_epoch.load(Ordering::SeqCst)
    };
    let cookies = tauri::async_runtime::spawn_blocking(move || {
        window.cookies_for_url("https://music.youtube.com/".parse().unwrap())
    }).await.map_err(|e| e.to_string())?.map_err(|e| e.to_string())?;
    let signed = cookies.iter().any(|cookie| ["SAPISID", "__Secure-3PAPISID", "__Secure-1PAPISID"].contains(&cookie.name()) && !cookie.value().is_empty());
    let runtime = app.state::<Runtime>();
    if !signed { return Err("Authentication has not completed".into()); }
    let _update = runtime.auth_updates.lock().await;
    if runtime.auth_epoch.load(Ordering::SeqCst) != epoch { return Err("Account selection changed".into()); }
    let cookie = cookies.iter().map(|cookie| format!("{}={}", cookie.name(), cookie.value())).collect::<Vec<_>>().join("; ");
    let mut configuration = runtime.youtube_configs.lock().unwrap().get(&profile).cloned().unwrap_or(json!({}));
    configuration["cookie"] = json!(cookie);
    let value = service_for(&app, &runtime).await?.request("native:auth".into(), vec![configuration]).await?;
    if runtime.auth_epoch.load(Ordering::SeqCst) != epoch {
        service_for(&app, &runtime).await?.request("native:auth".into(), vec![json!({})]).await?;
        return Err("Account selection changed".into());
    }
    if value["signedIn"] != true { return Err("Authentication has not completed".into()); }
    {
        let mut store = runtime.store.lock().unwrap();
        let mut profiles = store.value["profiles"].as_array().cloned().unwrap_or_default();
        profiles.retain(|entry| entry["id"] != profile);
        profiles.push(json!({"id":profile,"account":value["account"],"name":value["account"]["name"],"active":true}));
        for entry in &mut profiles { entry["active"] = json!(entry["id"] == profile); }
        store.set("profiles", json!(profiles))?;
        store.set("activeProfile", json!(profile))?;
    }
    *runtime.auth.lock().unwrap() = value;
    let value = summary(&runtime);
    let _ = app.emit_to("main", "auth-changed", &value);
    Ok(value)
}

pub fn open(app: &tauri::AppHandle, profile: &str, visible: bool) -> Result<(), String> {
    if !valid_profile(profile) { return Err("Invalid account profile".into()); }
    {
        let runtime = app.state::<Runtime>();
        let mut intent = runtime.auth_intent.lock().unwrap();
        if visible || intent.is_empty() {
            *intent = profile.to_owned();
            runtime.auth_epoch.fetch_add(1, Ordering::SeqCst);
        }
    }
    let label = format!("youtube-auth-{profile}");
    if let Some(window) = app.get_webview_window(&label) {
        if visible {
            window.navigate("https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fmusic.youtube.com%2F".parse().unwrap()).map_err(|e| e.to_string())?;
            window.show().map_err(|e| e.to_string())?; window.set_focus().map_err(|e| e.to_string())?;
        }
        let handle = app.clone(); let id = profile.to_owned();
        tauri::async_runtime::spawn(async move { let _ = refresh(handle, window, id).await; });
        return Ok(());
    }
    let profile = profile.to_owned();
    let data = data_directory(app)?.join("youtube-profiles").join(&profile);
    let destination = if visible { "https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fmusic.youtube.com%2F" } else { "https://music.youtube.com/" };
    let window = WebviewWindowBuilder::new(app, &label, WebviewUrl::External(destination.parse().unwrap()))
        .title("YouTube Music sign in").inner_size(1060.0, 780.0).visible(visible)
        .data_directory(data)
        .initialization_script(include_str!("../../src/tauri/youtube-capture.js"))
        .on_navigation(allowed)
        .on_new_window(|url, _| if allowed(&url) { tauri::webview::NewWindowResponse::Allow } else { tauri::webview::NewWindowResponse::Deny })
        .on_page_load(move |window, page| {
            if page.url().host_str() != Some("music.youtube.com") { return; }
            let handle = window.app_handle().clone(); let id = profile.clone();
            tauri::async_runtime::spawn(async move {
                if let Ok(value) = refresh(handle, window.clone(), id).await {
                    if value["signedIn"] == true { let _ = window.hide(); }
                }
            });
        }).build().map_err(|e| e.to_string())?;
    if visible { window.set_focus().map_err(|e| e.to_string())?; }
    Ok(())
}

#[tauri::command]
pub async fn youtube_capture(window: WebviewWindow, runtime: tauri::State<'_, Runtime>, payload: Value) -> Result<Value, String> {
    let profile = window.label().strip_prefix("youtube-auth-").filter(|id| valid_profile(id)).ok_or("Invalid account window")?.to_owned();
    if window.url().map_err(|e| e.to_string())?.origin().ascii_serialization() != "https://music.youtube.com" { return Err("Invalid account origin".into()); }
    let mut configuration = json!({});
    for key in ["visitorData", "dataSyncId", "webClientVersion"] {
        let value = payload[key].as_str().unwrap_or("");
        if value.len() > 8192 || value.chars().any(char::is_control) { return Err("Invalid account configuration".into()); }
        configuration[key] = json!(value);
    }
    runtime.youtube_configs.lock().unwrap().insert(profile.clone(), configuration);
    let result = refresh(window.app_handle().clone(), window.clone(), profile).await?;
    if result["signedIn"] == true { let _ = window.hide(); }
    Ok(json!({"accepted":true}))
}

pub async fn logout(app: &tauri::AppHandle, runtime: &Runtime) -> Result<Value, String> {
    runtime.auth_epoch.fetch_add(1, Ordering::SeqCst);
    runtime.auth_intent.lock().unwrap().clear();
    let _update = runtime.auth_updates.lock().await;
    let id = active_id(runtime);
    if let Some(window) = app.get_webview_window(&format!("youtube-auth-{id}")) {
        tauri::async_runtime::spawn_blocking(move || window.clear_all_browsing_data()).await.map_err(|e| e.to_string())?.map_err(|e| e.to_string())?;
    }
    service_for(app, runtime).await?.request("native:auth".into(), vec![json!({})]).await?;
    *runtime.auth.lock().unwrap() = json!({"signedIn":false,"account":null,"profiles":[]});
    let value = summary(runtime);
    let _ = app.emit_to("main", "auth-changed", &value);
    Ok(value)
}

pub async fn switch(app: &tauri::AppHandle, runtime: &Runtime, id: &str) -> Result<Value, String> {
    runtime.auth_epoch.fetch_add(1, Ordering::SeqCst);
    *runtime.auth_intent.lock().unwrap() = id.to_owned();
    {
        let _update = runtime.auth_updates.lock().await;
        service_for(app, runtime).await?.request("native:auth".into(), vec![json!({})]).await?;
        *runtime.auth.lock().unwrap() = json!({"signedIn":false,"account":null});
    }
    open(app, id, false)?;
    let window = app.get_webview_window(&format!("youtube-auth-{id}")).ok_or("Account window not available")?;
    refresh(app.clone(), window, id.to_owned()).await
}

pub async fn delete_profile(app: &tauri::AppHandle, runtime: &Runtime, id: &str) -> Result<Value, String> {
    if !valid_profile(id) { return Err("Invalid account profile".into()); }
    if active_id(runtime) == id { logout(app, runtime).await?; }
    erase_profile(app, id).await?;
    {
        let mut store = runtime.store.lock().unwrap();
        let profiles: Vec<Value> = store.value["profiles"].as_array().cloned().unwrap_or_default().into_iter().filter(|profile| profile["id"] != id).collect();
        store.set("profiles", json!(profiles))?;
        if store.value["activeProfile"] == id { store.set("activeProfile", json!("default"))?; }
    }
    let value = summary(runtime);
    let _ = app.emit_to("main", "auth-changed", &value);
    Ok(value["profiles"].clone())
}

async fn erase_profile(app: &tauri::AppHandle, id: &str) -> Result<(), String> {
    if !valid_profile(id) { return Err("Invalid account profile".into()); }
    let label = format!("youtube-auth-{id}");
    let window = if let Some(window) = app.get_webview_window(&label) { window } else {
        WebviewWindowBuilder::new(app, &label, WebviewUrl::External("about:blank".parse().unwrap()))
            .visible(false).data_directory(data_directory(app)?.join("youtube-profiles").join(id)).build().map_err(|e| e.to_string())?
    };
    let contents = window.clone();
    tauri::async_runtime::spawn_blocking(move || contents.clear_all_browsing_data()).await.map_err(|e| e.to_string())?.map_err(|e| e.to_string())?;
    window.close().map_err(|e| e.to_string())
}

pub async fn clear_all(app: &tauri::AppHandle, runtime: &Runtime) -> Result<(), String> {
    logout(app, runtime).await?;
    let mut ids: Vec<String> = runtime.store.lock().unwrap().value["profiles"].as_array().cloned().unwrap_or_default().iter()
        .filter_map(|profile| profile["id"].as_str().map(str::to_owned)).collect();
    ids.push(active_id(runtime)); ids.sort(); ids.dedup();
    for id in ids { erase_profile(app, &id).await?; }
    runtime.auth_epoch.fetch_add(1, Ordering::SeqCst);
    runtime.auth_intent.lock().unwrap().clear();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn authentication_navigation_and_profile_ids_are_scoped() {
        assert!(allowed(&"https://accounts.google.com/signin".parse().unwrap()));
        assert!(allowed(&"https://music.youtube.com/".parse().unwrap()));
        assert!(!allowed(&"https://accounts.google.com.evil.example/".parse().unwrap()));
        assert!(!allowed(&"http://accounts.google.com/".parse().unwrap()));
        assert!(!valid_profile("../outside"));
    }
}
