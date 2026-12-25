use super::*;

fn allowed(url: &tauri::Url) -> bool {
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() || url.port().is_some() { return false; }
    let host = url.host_str().unwrap_or("");
    auth::allowed(url) || ["spotify.com", "scdn.co", "gstatic.com", "facebook.com", "apple.com"].iter().any(|domain| host == *domain || host.ends_with(&format!(".{domain}")))
}

pub fn open(app: &tauri::AppHandle, visible: bool) -> Result<(), String> {
    let destination = if visible { "https://accounts.spotify.com/login?continue=https%3A%2F%2Fopen.spotify.com%2Fcollection%2Fplaylists" } else { "https://open.spotify.com/collection/playlists" };
    if let Some(window) = app.get_webview_window("spotify-auth") {
        if visible { window.show().map_err(|e| e.to_string())?; window.set_focus().map_err(|e| e.to_string())?; }
        window.navigate(destination.parse().unwrap()).map_err(|e| e.to_string())?;
        return Ok(());
    }
    let popup_app = app.clone();
    WebviewWindowBuilder::new(app, "spotify-auth", WebviewUrl::External(destination.parse().unwrap()))
        .title("Spotify sign in").inner_size(1060.0, 780.0).visible(visible)
        .data_directory(data_directory(app)?.join("spotify-profile"))
        .initialization_script(include_str!("../../src/tauri/spotify-capture.js"))
        .on_navigation(allowed)
        .on_new_window(move |url, features| {
            if !allowed(&url) { return tauri::webview::NewWindowResponse::Deny; }
            let mut bytes = [0u8; 8];
            if getrandom::fill(&mut bytes).is_err() { return tauri::webview::NewWindowResponse::Deny; }
            let label = format!("spotify-oauth-{}", bytes.iter().map(|byte| format!("{byte:02x}")).collect::<String>());
            let Ok(directory) = data_directory(&popup_app) else { return tauri::webview::NewWindowResponse::Deny; };
            let popup = WebviewWindowBuilder::new(&popup_app, label, WebviewUrl::External("about:blank".parse().unwrap()))
                .window_features(features).title("Spotify sign in").inner_size(980.0, 760.0)
                .data_directory(directory.join("spotify-profile"))
                .initialization_script(include_str!("../../src/tauri/spotify-capture.js"))
                .on_navigation(allowed)
                .on_page_load(official_page_loaded)
                .build();
            match popup { Ok(window) => tauri::webview::NewWindowResponse::Create { window }, Err(_) => tauri::webview::NewWindowResponse::Deny }
        })
        .on_page_load(official_page_loaded)
        .build().map_err(|e| e.to_string())?;
    Ok(())
}

fn official_page_loaded(window: WebviewWindow, page: tauri::webview::PageLoadPayload<'_>) {
    if page.url().origin().ascii_serialization() != "https://open.spotify.com" { return; }
    tauri::async_runtime::spawn(async move {
        let handle = window.app_handle().clone();
        let runtime = handle.state::<Runtime>();
        if accept_session(&window, &runtime, json!({})).await.is_ok() { finish_login(&window); }
    });
}

fn session_window(window: &WebviewWindow) -> bool {
    window.label() == "spotify-auth" || window.label().starts_with("spotify-oauth-")
}

fn finish_login(window: &WebviewWindow) {
    let app = window.app_handle();
    if window.label() != "spotify-auth" {
        if let Some(main) = app.get_webview_window("spotify-auth") {
            if main.url().ok().is_none_or(|url| url.origin().ascii_serialization() != "https://open.spotify.com") {
                let _ = main.navigate("https://open.spotify.com/collection/playlists".parse().unwrap());
            }
            let _ = main.hide();
        }
        let _ = window.close();
    } else { let _ = window.hide(); }
    for (label, popup) in app.webview_windows() {
        if label.starts_with("spotify-oauth-") && label != window.label() { let _ = popup.close(); }
    }
}

async fn accept_session(window: &WebviewWindow, runtime: &Runtime, payload: Value) -> Result<Value, String> {
    if !session_window(window) || window.url().map_err(|e| e.to_string())?.origin().ascii_serialization() != "https://open.spotify.com" {
        return Err("Invalid Spotify session window".into());
    }
    let contents = window.clone();
    let signed_in = tauri::async_runtime::spawn_blocking(move || {
        contents.cookies_for_url("https://open.spotify.com/".parse().unwrap()).map(|cookies| cookies.iter().any(|cookie| cookie.name() == "sp_dc" && !cookie.value().is_empty()))
    }).await.map_err(|e| e.to_string())?.map_err(|e| e.to_string())?;
    if !signed_in { return Err("Spotify user has not signed in".into()); }
    let mut diagnostics = json!({});
    if cfg!(debug_assertions) && payload["diagnostics"].is_object() {
        for key in ["sessionElement", "sessionAccessToken"] { diagnostics[key] = json!(payload["diagnostics"][key].as_bool().unwrap_or(false)); }
        for key in ["apiTokenStatus", "accessTokenStatus"] { diagnostics[key] = json!(payload["diagnostics"][key].as_u64().filter(|status| (100..=599).contains(status))); }
    }
    service_for(window.app_handle(), runtime).await?.request("native:spotify-session".into(), vec![json!({"displayName":payload["displayName"].as_str().unwrap_or("").chars().take(200).collect::<String>(),"diagnostics":diagnostics})]).await
}

pub async fn restore(app: &tauri::AppHandle, runtime: &Runtime) -> Result<(), String> {
    let Some(window) = app.get_webview_window("spotify-auth") else { return Ok(()); };
    let signed_in = tauri::async_runtime::spawn_blocking(move || {
        window.cookies_for_url("https://open.spotify.com/".parse().unwrap()).map(|cookies| cookies.iter().any(|cookie| cookie.name() == "sp_dc" && !cookie.value().is_empty()))
    }).await.map_err(|e| e.to_string())?.map_err(|e| e.to_string())?;
    if signed_in { service_for(app, runtime).await?.request("native:spotify-session".into(), vec![json!({})]).await?; }
    Ok(())
}

#[tauri::command]
pub async fn spotify_session(window: WebviewWindow, runtime: tauri::State<'_, Runtime>, payload: Value) -> Result<Value, String> {
    let result = accept_session(&window, &runtime, payload).await?;
    finish_login(&window);
    Ok(result)
}

pub async fn disconnect(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window("spotify-auth") {
        tauri::async_runtime::spawn_blocking(move || window.clear_all_browsing_data()).await.map_err(|e| e.to_string())?.map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn spotify_capture(window: WebviewWindow, runtime: tauri::State<'_, Runtime>, payload: Value) -> Result<Value, String> {
    if !session_window(&window) || window.url().map_err(|e| e.to_string())?.origin().ascii_serialization() != "https://open.spotify.com" {
        return Err("Spotify capture is restricted to the official player window".into());
    }
    let contents = window.clone();
    let signed_in = tauri::async_runtime::spawn_blocking(move || {
        contents.cookies_for_url("https://open.spotify.com/".parse().unwrap()).map(|cookies| cookies.iter().any(|cookie| cookie.name() == "sp_dc" && !cookie.value().is_empty()))
    }).await.map_err(|e| e.to_string())?.map_err(|e| e.to_string())?;
    if !signed_in { return Err("Spotify user has not signed in".into()); }
    accept_session(&window, &runtime, json!({})).await?;
    let result = service_for(window.app_handle(), &runtime).await?.request("native:spotify-auth".into(), vec![payload]).await?;
    finish_login(&window);
    Ok(result)
}
