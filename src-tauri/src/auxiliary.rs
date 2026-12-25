use super::*;

#[derive(Default)]
pub struct HostState {
    host: AsyncMutex<Option<Arc<NodeBridge>>>,
    mini: AtomicBool,
    lyrics: AtomicBool,
    stopping: AtomicBool,
}

pub fn status(app: &tauri::AppHandle, label: &str) -> Value {
    let state = app.state::<HostState>();
    let active = if label == "mini" { &state.mini } else { &state.lyrics }.load(Ordering::SeqCst);
    if label == "mini" {
        let pinned = app.state::<Runtime>().store.lock().unwrap().value["miniAlwaysOnTop"].as_bool().unwrap_or(true);
        json!({"active":active,"alwaysOnTop":pinned})
    } else { json!({"active":active}) }
}

fn directory(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    if cfg!(debug_assertions) { Ok(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../.tauri-service")) }
    else { Ok(app.path().resource_dir().map_err(|e| e.to_string())?.join("service")) }
}

async fn host(app: &tauri::AppHandle) -> Result<Arc<NodeBridge>, String> {
    let state = app.state::<HostState>();
    let mut host = state.host.lock().await;
    if host.as_ref().is_none_or(|bridge| bridge.closed.load(Ordering::SeqCst)) {
        state.stopping.store(false, Ordering::SeqCst);
        let directory = directory(app)?;
        let data = data_directory(app)?;
        let handle = app.clone();
        *host = Some(Arc::new(tauri::async_runtime::spawn_blocking(move || NodeBridge::spawn_host(directory, data, handle, true)).await.map_err(|e| e.to_string())??));
    }
    Ok(host.as_ref().unwrap().clone())
}

pub async fn open(app: &tauri::AppHandle, label: &str) -> Result<Value, String> {
    if !["mini", "lyrics"].contains(&label) { return Err("Invalid auxiliary window".into()); }
    let runtime = app.state::<Runtime>();
    let mini = label == "mini";
    let (bounds, pinned) = {
        let store = runtime.store.lock().unwrap();
        let (key, version, expected) = if mini { ("miniWindowBounds", "miniWindowLayoutVersion", 4) } else { ("lyricWindowBounds", "lyricWindowLayoutVersion", 2) };
        (if store.value[version] == expected { store.value[key].clone() } else { Value::Null }, store.value["miniAlwaysOnTop"].as_bool().unwrap_or(true))
    };
    let value = { let state = runtime.auxiliary.lock().unwrap(); if mini { state.mini.clone() } else { state.lyrics.clone() } };
    let result = host(app).await?.request("open".into(), vec![json!({"label":label,"bounds":bounds,"pinned":pinned,"state":value})]).await?;
    let state = app.state::<HostState>();
    if mini { state.mini.store(true, Ordering::SeqCst); } else { state.lyrics.store(true, Ordering::SeqCst); }
    let mut store = runtime.store.lock().unwrap();
    store.set(if mini { "miniWindowLayoutVersion" } else { "lyricWindowLayoutVersion" }, json!(if mini { 4 } else { 2 }))?;
    if !mini { store.set("lyricWindowActive", json!(true))?; }
    Ok(result)
}

pub async fn close(app: &tauri::AppHandle, label: &str) -> Result<Value, String> {
    if status(app, label)["active"] == true { host(app).await?.request("close".into(), vec![json!({"label":label})]).await?; }
    Ok(status(app, label))
}

pub async fn send(app: &tauri::AppHandle, label: &str, state: Value) -> Result<(), String> {
    if status(app, label)["active"] == true { host(app).await?.request("state".into(), vec![json!({"label":label,"state":state})]).await?; }
    Ok(())
}

pub async fn ignore_mouse(app: &tauri::AppHandle, value: Value) -> Result<Value, String> {
    if status(app, "lyrics")["active"] == true { host(app).await?.request("ignore-mouse".into(), vec![value]).await?; }
    Ok(Value::Null)
}

pub async fn shutdown(app: &tauri::AppHandle) -> Result<(), String> {
    app.state::<HostState>().stopping.store(true, Ordering::SeqCst);
    let host = app.state::<HostState>().host.lock().await.take();
    if let Some(host) = host { if !host.closed.load(Ordering::SeqCst) { host.shutdown().await?; } }
    app.state::<HostState>().mini.store(false, Ordering::SeqCst);
    app.state::<HostState>().lyrics.store(false, Ordering::SeqCst);
    Ok(())
}

pub fn event(app: &tauri::AppHandle, payload: &Value) {
    let runtime = app.state::<Runtime>();
    match payload["type"].as_str().unwrap_or("") {
        "command" => {
            let value = &payload["value"];
            let command = value["command"].as_str().unwrap_or("");
            if command == "restore-main" { desktop::show_main(app); }
            else if ["play-toggle", "next", "previous", "seek", "volume", "like", "source-song", "source-mv"].contains(&command) { let _ = app.emit_to("main", "mini-command", value); }
        }
        "pin" if payload["value"].is_boolean() => { let _ = runtime.store.lock().unwrap().set("miniAlwaysOnTop", payload["value"].clone()); }
        "bounds" => {
            let label = payload["label"].as_str().unwrap_or("");
            let value = &payload["value"];
            if ["mini", "lyrics"].contains(&label) && ["x", "y", "width", "height"].iter().all(|key| value[key].as_f64().is_some_and(|v| v.is_finite() && v.abs() < 100000.)) {
                let _ = runtime.store.lock().unwrap().set(if label == "mini" { "miniWindowBounds" } else { "lyricWindowBounds" }, value.clone());
            }
        }
        "closed" => closed(app, payload["label"].as_str().unwrap_or("")),
        _ => {}
    }
}

fn closed(app: &tauri::AppHandle, label: &str) {
    let state = app.state::<HostState>();
    let runtime = app.state::<Runtime>();
    if label == "mini" {
        if state.mini.swap(false, Ordering::SeqCst) { let _ = app.emit_to("main", "mini-closed", ()); }
    } else if label == "lyrics" && state.lyrics.swap(false, Ordering::SeqCst) {
        if !runtime.shutting_down.load(Ordering::SeqCst) { let _ = runtime.store.lock().unwrap().set("lyricWindowActive", json!(false)); }
        let _ = app.emit_to("main", "lyric-widget-closed", ());
    }
}

pub fn exited(app: &tauri::AppHandle) {
    if app.state::<HostState>().stopping.load(Ordering::SeqCst) { return; }
    closed(app, "mini"); closed(app, "lyrics");
}
