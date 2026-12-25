#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde_json::{json, Value};
use std::{collections::HashMap, fs, path::PathBuf, sync::{Arc, Mutex, atomic::{AtomicBool, AtomicU64, Ordering}}};
use tauri::{Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_dialog::DialogExt;
use tokio::{io::{AsyncBufReadExt, AsyncWriteExt, BufReader}, process::{Child, Command}, sync::{oneshot, Mutex as AsyncMutex}, time::{timeout, Duration}};
mod secrets;
mod auth;
mod desktop;
mod spotify;
mod platform;
mod image_export;
mod auxiliary;
mod media;
mod updates;

type Reply = oneshot::Sender<Result<Value, String>>;

fn service_request_seconds(channel: &str, args: &[Value]) -> u64 {
    if channel == "features:request" {
        match args.first().and_then(|value| value["type"].as_str()) {
            Some("spotify.login") => return 130,
            Some("automix.endpoint") => return 195,
            _ => {}
        }
    }
    45
}

struct NodeBridge {
    child: AsyncMutex<Child>,
    stdin: AsyncMutex<Box<dyn tokio::io::AsyncWrite + Send + Unpin>>,
    pending: Arc<Mutex<HashMap<u64, Reply>>>,
    sequence: AtomicU64,
    closed: Arc<AtomicBool>,
}

impl NodeBridge {
    fn spawn(directory: PathBuf, data: PathBuf, app: tauri::AppHandle) -> Result<Self, String> {
        Self::spawn_host(directory, data, app, false)
    }

    fn spawn_host(directory: PathBuf, data: PathBuf, app: tauri::AppHandle, auxiliary: bool) -> Result<Self, String> {
        // Tauri's installed resource directory may be a verbatim Windows path; Node's entrypoint resolver rejects it.
        let directory = dunce::simplified(&directory).to_path_buf();
        let data = dunce::simplified(&data).to_path_buf();
        let binary = directory.join("runtime/auralane-helper.exe");
        let listener = if auxiliary { Some(std::net::TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?) } else { None };
        let mut nonce = [0u8; 32];
        getrandom::fill(&mut nonce).map_err(|e| e.to_string())?;
        let token: String = nonce.iter().map(|byte| format!("{byte:02x}")).collect();
        let mut command = Command::new(binary);
        command.arg(directory.join(if auxiliary { "auxiliary-host.cjs" } else { "service.cjs" }))
            .env("AURALANE_TAURI_DATA_DIRECTORY", &data)
            .current_dir(&directory)
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::inherit())
            .kill_on_drop(true);
        if auxiliary {
            command.env_remove("ELECTRON_RUN_AS_NODE").env_remove("AURALANE_TAURI_SECRET_KEY").arg("--lang=en-US");
            command.stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null());
            command.env("AURALANE_AUX_PORT", listener.as_ref().unwrap().local_addr().map_err(|e| e.to_string())?.port().to_string()).env("AURALANE_AUX_TOKEN", &token);
        } else {
            command.env("ELECTRON_RUN_AS_NODE", "1").env("AURALANE_TAURI_SECRET_KEY", secrets::load_key(&data)?);
        }
        #[cfg(windows)]
        command.creation_flags(0x08000000);
        let mut child = command.spawn().map_err(|e| format!("Music service failed to start: {e}"))?;
        let (stdin, stdout): (Box<dyn tokio::io::AsyncWrite + Send + Unpin>, Box<dyn tokio::io::AsyncRead + Send + Unpin>) = if let Some(listener) = listener {
            use std::io::{BufRead, Read};
            listener.set_nonblocking(true).map_err(|e| e.to_string())?;
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(15);
            let stream = loop {
                if std::time::Instant::now() > deadline { return Err("Electron auxiliary connection timed out".into()); }
                if let Ok((stream, _)) = listener.accept() {
                    // Accepted sockets can inherit nonblocking mode on Windows; complete authentication before switching to Tokio.
                    let _ = stream.set_nonblocking(false);
                    let _ = stream.set_read_timeout(Some(std::time::Duration::from_secs(1)));
                    let mut handshake = String::new();
                    let mut reader = std::io::BufReader::new(&stream).take(256);
                    if reader.read_line(&mut handshake).is_ok() && serde_json::from_str::<Value>(&handshake).ok().is_some_and(|value| value["token"].as_str() == Some(&token)) { break stream; }
                }
                std::thread::sleep(std::time::Duration::from_millis(20));
            };
            stream.set_read_timeout(None).map_err(|e| e.to_string())?;
            stream.set_nonblocking(true).map_err(|e| e.to_string())?;
            let stream = tokio::net::TcpStream::from_std(stream).map_err(|e| e.to_string())?;
            let (read, write) = stream.into_split();
            (Box::new(write), Box::new(read))
        } else {
            (Box::new(child.stdin.take().ok_or("Music service stdin missing")?), Box::new(child.stdout.take().ok_or("Music service stdout missing")?))
        };
        let pending: Arc<Mutex<HashMap<u64, Reply>>> = Arc::new(Mutex::new(HashMap::new()));
        let replies = pending.clone();
        let closed = Arc::new(AtomicBool::new(false));
        let closed_flag = closed.clone();
        tauri::async_runtime::spawn(async move {
            let mut lines = BufReader::new(stdout).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                if line.len() > 32 * 1024 * 1024 { break; }
                let Ok(message) = serde_json::from_str::<Value>(&line) else { continue };
                if let Some(event) = message["event"].as_str() {
                    if auxiliary && event == "native:auxiliary" { auxiliary::event(&app, &message["payload"]); continue; }
                    if !auxiliary && event == "native:drive-auth" {
                        if let Some(url) = message["payload"]["url"].as_str().and_then(|v| platform::drive_url(v).ok()) { let _ = platform::open_target(&url); }
                        continue;
                    }
                    if event == "native:spotify-login" {
                        let handle = app.clone(); let visible = message["payload"]["visible"].as_bool().unwrap_or(true);
                        tauri::async_runtime::spawn(async move { if let Err(error) = spotify::open(&handle, visible) { let _ = handle.emit_to("main", "app-error", error); } });
                        continue;
                    }
                    if event == "native:spotify-disconnect" {
                        let handle = app.clone();
                        tauri::async_runtime::spawn(async move { let _ = spotify::disconnect(handle).await; });
                        continue;
                    }
                    if ["features:event", "local-music:progress", "artwork:download-progress"].contains(&event) {
                        let _ = app.emit_to("main", &event.replace(':', "-"), &message["payload"]);
                    }
                    continue;
                }
                let Some(id) = message["id"].as_u64() else { continue };
                let reply = replies.lock().unwrap().remove(&id);
                if let Some(reply) = reply {
                    let result = if let Some(error) = message["error"].as_str() {
                        Err(error.to_owned())
                    } else { Ok(message["value"].clone()) };
                    let _ = reply.send(result);
                }
            }
            closed_flag.store(true, Ordering::SeqCst);
            if auxiliary { auxiliary::exited(&app); }
            for (_, reply) in replies.lock().unwrap().drain() {
                let _ = reply.send(Err(if auxiliary { "Electron auxiliary host disconnected" } else { "Music service disconnected" }.into()));
            }
        });
        Ok(Self { child: AsyncMutex::new(child), stdin: AsyncMutex::new(stdin), pending, sequence: AtomicU64::new(1), closed })
    }

    async fn shutdown(&self) -> Result<(), String> {
        // Close stdin so the service flushes its stores and releases the executable before NSIS replaces it.
        self.stdin.lock().await.shutdown().await.map_err(|e| e.to_string())?;
        let mut child = self.child.lock().await;
        match timeout(Duration::from_secs(10), child.wait()).await {
            Ok(result) => { result.map_err(|e| e.to_string())?; }
            Err(_) => { child.kill().await.map_err(|e| e.to_string())?; }
        }
        Ok(())
    }

    async fn request(&self, channel: String, args: Vec<Value>) -> Result<Value, String> {
        let limit = service_request_seconds(&channel, &args);
        let id = self.sequence.fetch_add(1, Ordering::Relaxed);
        let (send, receive) = oneshot::channel();
        {
            let mut pending = self.pending.lock().unwrap();
            if pending.len() >= 128 { return Err("Too many pending music requests".into()); }
            pending.insert(id, send);
        }
        let result = async {
            let data = serde_json::to_vec(&json!({ "id": id, "channel": channel, "args": args })).map_err(|e| e.to_string())?;
            {
                let mut stdin = self.stdin.lock().await;
                stdin.write_all(&data).await.map_err(|e| e.to_string())?;
                stdin.write_all(b"\n").await.map_err(|e| e.to_string())?;
                stdin.flush().await.map_err(|e| e.to_string())?;
            }
            timeout(Duration::from_secs(limit), receive).await
                .map_err(|_| "Music request timed out".to_owned())?
                .map_err(|_| "Music service disconnected".to_owned())?
        }.await;
        self.pending.lock().unwrap().remove(&id);
        result
    }
}

struct Store { path: PathBuf, value: Value }
impl Store {
    fn load(directory: PathBuf) -> Result<Self, String> {
        fs::create_dir_all(&directory).map_err(|e| e.to_string())?;
        let path = directory.join("preview-state.json");
        let value = if path.exists() {
            let bytes = fs::read(&path).map_err(|e| e.to_string())?;
            let value: Value = serde_json::from_slice(&bytes).map_err(|e| format!("Auralane state is invalid (not overwritten): {e}"))?;
            if !value.is_object() { return Err("Auralane state must be an object".into()); }
            value
        } else { json!({"queue":[],"preferences":{},"lyrics":{},"session":null}) };
        Ok(Self { path, value })
    }

    fn set(&mut self, key: &str, value: Value) -> Result<Value, String> {
        let mut next = self.value.clone();
        next[key] = value.clone();
        let bytes = serde_json::to_vec(&next).map_err(|e| e.to_string())?;
        if bytes.len() > 16 * 1024 * 1024 { return Err("Auralane state exceeds 16 MB".into()); }
        let temporary = self.path.with_extension("tmp");
        {
            use std::io::Write;
            let mut file = fs::File::create(&temporary).map_err(|e| e.to_string())?;
            file.write_all(&bytes).map_err(|e| e.to_string())?;
            file.sync_all().map_err(|e| e.to_string())?;
        }
        fs::rename(&temporary, &self.path).map_err(|e| e.to_string())?;
        self.value = next;
        Ok(value)
    }
}

#[derive(Default)]
struct Auxiliary { mini: Value, lyrics: Value }
struct Runtime {
    shutting_down: AtomicBool,
    youtube_configs: Mutex<HashMap<String, Value>>,
    auth_updates: AsyncMutex<()>,
    auth_intent: Mutex<String>,
    auth_epoch: AtomicU64,
    awake: std::sync::mpsc::Sender<bool>,
    auth: Mutex<Value>,
    store: Mutex<Store>,
    auxiliary: Mutex<Auxiliary>,
    service: AsyncMutex<Option<Arc<NodeBridge>>>,
}

fn data_directory(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    #[cfg(feature = "updater-integration-test")]
    if app.config().identifier != "com.auralane.tauri.update-test" {
        return Err("Update integration builds must use their isolated application identifier".into());
    }
    #[cfg(any(debug_assertions, feature = "updater-integration-test"))]
    if let Some(value) = std::env::var_os("AURALANE_TAURI_TEST_DATA") {
        let path = PathBuf::from(value);
        if !path.is_absolute() { return Err("Test data directory must be absolute".into()); }
        return Ok(path);
    }
    app.path().app_data_dir().map_err(|e| e.to_string())
}

async fn service_for(app: &tauri::AppHandle, runtime: &Runtime) -> Result<Arc<NodeBridge>, String> {
    let mut service = runtime.service.lock().await;
    if service.is_none() {
        let directory = if cfg!(debug_assertions) {
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../.tauri-service")
        } else { app.path().resource_dir().map_err(|e| e.to_string())?.join("service") };
        *service = Some(Arc::new(NodeBridge::spawn(directory, data_directory(app)?, app.clone())?));
    }
    Ok(service.as_ref().unwrap().clone())
}

fn missing(channel: &str) -> Result<Value, String> {
    Err(format!("TAURI_NOT_MIGRATED: {channel}. Use the Electron edition for this feature."))
}

fn merge_session(previous: &Value, payload: &Value) -> Value {
    let mut next = payload.clone();
    if !next.is_object() { next = json!({}); }
    if payload["clearTrack"] != true && payload["track"]["id"].is_null() && payload["track"]["videoId"].is_null() && previous["track"].is_object() {
        for key in ["track", "currentTime", "duration", "currentIndex", "shuffleEnabled", "repeatMode"] {
            next[key] = previous[key].clone();
        }
        next["wasPlaying"] = json!(false);
        next["playbackMode"] = json!("idle");
    }
    next
}

#[tauri::command]
async fn dispatch(window: WebviewWindow, runtime: tauri::State<'_, Runtime>, channel: String, args: Vec<Value>) -> Result<Value, String> {
    let app = window.app_handle();
    if !["main", "mini", "lyrics"].contains(&window.label()) { return Err("Window not authorized".into()); }
    let origin = window.url().map_err(|e| e.to_string())?.origin().ascii_serialization();
    if !["tauri://localhost", "http://tauri.localhost", "https://tauri.localhost"].contains(&origin.as_str()) { return Err("Remote content cannot invoke desktop commands".into()); }
    let payload_limit = if channel == "music:recognize" { 16 } else { 2 } * 1024 * 1024;
    if channel.len() > 80 || serde_json::to_vec(&args).map_err(|e| e.to_string())?.len() > payload_limit {
        return Err("IPC payload too large".into());
    }
    let payload = args.first().cloned().unwrap_or(Value::Null);
    let auxiliary_allowed = ["app:close-window", "app:copy-text", "app:set-titlebar-theme", "mini:ready", "mini:status", "mini:command", "mini:set-always-on-top", "mini:drag-start", "mini:drag-move", "mini:drag-end", "mini:show-main", "mini:close", "lyric:ready", "lyric:status", "lyric:move-top", "lyric:ignore-mouse", "lyric:toggle"];
    if window.label() != "main" && !auxiliary_allowed.contains(&channel.as_str()) { return Err("Command restricted to main window".into()); }
    match channel.as_str() {
        "migration:pending" => {
            let file = data_directory(app)?.join("pending-electron.json");
            if !file.exists() { return Ok(Value::Null); }
            let meta = fs::symlink_metadata(&file).map_err(|e| e.to_string())?;
            if !meta.is_file() || meta.len() > 64 * 1024 * 1024 { return Err("Invalid migration file".into()); }
            serde_json::from_slice(&fs::read(file).map_err(|e| e.to_string())?).map_err(|e| e.to_string())
        }
        "migration:complete" => {
            fs::remove_file(data_directory(app)?.join("pending-electron.json")).map_err(|e| e.to_string())?;
            Ok(json!(true))
        }
        "auth:status" => {
            auth::open(app, &auth::active_id(&runtime), false)?;
            let saved = runtime.store.lock().unwrap().value["profiles"].as_array().is_some_and(|profiles| !profiles.is_empty());
            if saved {
                for _ in 0..60 {
                    let signed = runtime.auth.lock().unwrap()["signedIn"] == true;
                    let configured = runtime.youtube_configs.lock().unwrap().contains_key(&auth::active_id(&runtime));
                    if signed && configured { break; }
                    tokio::time::sleep(Duration::from_millis(100)).await;
                }
            }
            Ok(auth::summary(&runtime))
        }
        "auth:profiles" => Ok(auth::summary(&runtime)["profiles"].clone()),
        "auth:login" => {
            let signed = runtime.auth.lock().unwrap()["signedIn"] == true;
            let id = if signed {
                let mut bytes = [0u8; 16]; getrandom::fill(&mut bytes).map_err(|e| e.to_string())?;
                bytes.iter().map(|byte| format!("{byte:02x}")).collect()
            } else { auth::active_id(&runtime) };
            auth::open(app, &id, true)?;
            Ok(json!({"opened":true}))
        }
        "auth:logout" => auth::logout(app, &runtime).await,
        "auth:delete-profile" => auth::delete_profile(app, &runtime, payload.as_str().ok_or("Invalid account profile")?).await,
        "auth:clear-all" => {
            auth::clear_all(app, &runtime).await?;
            spotify::disconnect(app.clone()).await?;
            service_for(app, &runtime).await?.request("native:clear-data".into(), vec![]).await?;
            {
                let mut store = runtime.store.lock().unwrap();
                let previous = store.value.clone();
                store.value = json!({});
                if let Err(error) = store.set("queue", json!([])) { store.value = previous; return Err(error); }
            }
            Ok(auth::summary(&runtime))
        }
        "auth:switch-profile" => {
            let id = payload.as_str().ok_or("Invalid account profile")?;
            let exists = runtime.store.lock().unwrap().value["profiles"].as_array().is_some_and(|profiles| profiles.iter().any(|entry| entry["id"] == id));
            if !exists { return Err("Account profile not found".into()); }
            auth::switch(app, &runtime, id).await
        }
        "auth:save-profile" => Ok(auth::summary(&runtime)),
        "preferences:get" => {
            let account = service_for(app, &runtime).await?.request("native:workspace-key".into(), vec![auth::summary(&runtime)]).await?;
            let key = account.as_str().ok_or("Invalid workspace identity")?;
            let mut workspace = {
                let store = runtime.store.lock().unwrap();
                store.value["preferences"]["workspaceProfiles"][key].clone()
            };
            if workspace["performance"]["video"] == true {
                let artwork = service_for(app, &runtime).await?.request("native:current-artwork".into(), vec![]).await?;
                if artwork["url"].is_string() { workspace["performance"]["artworkUrl"] = artwork["url"].clone(); }
            }
            let auto = runtime.store.lock().unwrap().value["preferences"]["lyricsAutoTranslate"].clone();
            let locale = service_for(app, &runtime).await?.request("native:locale".into(), vec![]).await?;
            Ok(json!({"workspaceAccount":key,"workspace":workspace,"lyricsAutoTranslate":auto,"systemLanguages":locale["systemLanguages"],"country":locale["country"]}))
        }
        "preferences:set" => {
            if payload["key"] == "lyricsAutoTranslate" {
                let mut store = runtime.store.lock().unwrap();
                let mut preferences = store.value["preferences"].clone();
                preferences["lyricsAutoTranslate"] = json!(payload["value"].as_bool().unwrap_or(false));
                return store.set("preferences", preferences);
            }
            let account = service_for(app, &runtime).await?.request("native:workspace-key".into(), vec![auth::summary(&runtime)]).await?;
            if payload["account"] != account || !payload["value"].is_object() { return Err("Invalid workspace preferences or account changed".into()); }
            let key = account.as_str().ok_or("Invalid workspace identity")?;
            let normalized = service_for(app, &runtime).await?.request("native:workspace-normalize".into(), vec![payload["value"].clone()]).await?;
            {
                let mut store = runtime.store.lock().unwrap();
                let mut preferences = store.value["preferences"].clone();
                preferences["workspaceProfiles"][key] = normalized.clone();
                store.set("preferences", preferences)?;
            }
            Ok(json!({"workspaceAccount":key,"workspace":normalized}))
        }
        "queue:get" => Ok(runtime.store.lock().unwrap().value["queue"].clone()),
        "queue:set" => {
            if !payload.is_array() || payload.as_array().unwrap().len() > 10000 { return Err("Invalid queue".into()); }
            runtime.store.lock().unwrap().set("queue", payload)
        }
        "session:get" => Ok(runtime.store.lock().unwrap().value["session"].clone()),
        "session:save" => {
            if !payload.is_object() { return Err("Invalid playback session".into()); }
            let mut store = runtime.store.lock().unwrap();
            let session = merge_session(&store.value["session"], &payload);
            store.set("session", session)
        }
        "lyrics:cache-get" => Ok(runtime.store.lock().unwrap().value["lyrics"][payload.as_str().unwrap_or("")].clone()),
        "lyrics:cache-save" | "lyrics:cache-clear" => {
            let mut store = runtime.store.lock().unwrap();
            let mut cache = store.value["lyrics"].as_object().cloned().unwrap_or_default();
            if channel == "lyrics:cache-save" {
                let id = payload["trackId"].as_str().ok_or("Invalid track ID")?;
                if cache.len() >= 200 && !cache.contains_key(id) { return Err("Auralane lyric cache is full".into()); }
                cache.insert(id.into(), json!({"trackId":id,"result":payload["result"]}));
            } else { cache.remove(payload.as_str().ok_or("Invalid track ID")?); }
            store.set("lyrics", Value::Object(cache))?;
            Ok(json!(true))
        }
        "shortcuts:get" => Ok(runtime.store.lock().unwrap().value["shortcuts"].as_object().cloned().unwrap_or_default().into()),
        "shortcuts:set" => {
            if !payload.is_object() { return Err("Invalid shortcuts".into()); }
            let previous = runtime.store.lock().unwrap().value["shortcuts"].clone();
            let result = desktop::install_shortcuts(app, &payload)
                .and_then(|_| runtime.store.lock().unwrap().set("shortcuts", payload));
            if result.is_err() {
                if let Err(error) = desktop::install_shortcuts(app, &previous) {
                    return Err(format!("Shortcut change failed and previous bindings could not be restored: {error}"));
                }
            }
            result
        }
        "media:refresh" => {
            let payload = runtime.auxiliary.lock().unwrap().mini.clone();
            media::refresh(app, &payload)?;
            Ok(json!({"refreshed":true}))
        }
        "app:set-expanded-lyrics-keep-awake" => {
            runtime.awake.send(payload.as_bool().unwrap_or(false)).map_err(|e| e.to_string())?;
            Ok(json!({"active":payload.as_bool().unwrap_or(false)}))
        }
        "tray:ready" => Ok(runtime.auxiliary.lock().unwrap().mini.clone()),
        "tray:hide" => Ok(Value::Null),
        "update:status" => updates::status(app, &runtime).await,
        "update:check" => updates::check(app, &runtime, &payload).await,
        "update:download" => updates::download(app, payload["installAfterDownload"].as_bool().unwrap_or(false)).await,
        "update:install" => updates::install(app).await,
        "local-music:select-folder" | "artwork:pick-local" => {
            let picker_app = app.clone();
            let folder = channel == "local-music:select-folder";
            let selected = tauri::async_runtime::spawn_blocking(move || {
                let picker = picker_app.dialog().file();
                if folder { picker.blocking_pick_folder() } else {
                    picker.add_filter("Video or image", &["mp4", "m4v", "webm", "mov", "jpg", "jpeg", "png", "webp", "gif", "avif"]).blocking_pick_file()
                }
            }).await.map_err(|e| e.to_string())?;
            let Some(selected) = selected else { return Ok(json!({"canceled":true})); };
            let selected = selected.into_path().map_err(|e| e.to_string())?;
            let method = if folder { "native:import-folder" } else { "native:import-artwork" };
            service_for(app, &runtime).await?.request(method.into(), vec![json!(selected)]).await
        }
        "app:save-text-file" => {
            let text = payload["content"].as_str().unwrap_or("").to_owned();
            let filename = payload["defaultPath"].as_str().or(payload["fileName"].as_str()).unwrap_or("Auralane.txt");
            let filename = PathBuf::from(filename).file_name().unwrap_or_default().to_string_lossy().into_owned();
            let picker_app = app.clone();
            let selected = tauri::async_runtime::spawn_blocking(move || picker_app.dialog().file().set_file_name(filename).blocking_save_file()).await.map_err(|e| e.to_string())?;
            let Some(selected) = selected else { return Ok(json!({"canceled":true})); };
            let file = selected.into_path().map_err(|e| e.to_string())?;
            fs::write(&file, text).map_err(|e| e.to_string())?;
            Ok(json!({"canceled":false,"filePath":file}))
        }
        "music:recognition-history" => Ok(runtime.store.lock().unwrap().value["recognitionHistory"].as_array().cloned().unwrap_or_default().into()),
        "music:clear-recognition-history" | "music:remove-recognition" => {
            let mut store = runtime.store.lock().unwrap();
            let history: Vec<Value> = store.value["recognitionHistory"].as_array().cloned().unwrap_or_default().into_iter()
                .filter(|entry| channel != "music:clear-recognition-history" && entry["id"] != payload).collect();
            store.set("recognitionHistory", json!(history))
        }
        "music:recognize" => {
            let mut entry = service_for(app, &runtime).await?.request(channel, args).await?;
            let identity = format!("{}:{}", entry["title"].as_str().unwrap_or(""), entry["artist"].as_str().unwrap_or("")).to_lowercase();
            entry["id"] = json!(identity.chars().take(160).collect::<String>());
            entry["recognizedAt"] = json!(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(|e| e.to_string())?.as_secs() * 1000);
            let mut store = runtime.store.lock().unwrap();
            let mut history = vec![entry.clone()];
            history.extend(store.value["recognitionHistory"].as_array().cloned().unwrap_or_default().into_iter().filter(|old| old["id"] != entry["id"]).take(49));
            store.set("recognitionHistory", json!(history))?;
            Ok(entry)
        }
        "window:is-maximized" => window.is_maximized().map(Value::Bool).map_err(|e| e.to_string()),
        #[cfg(windows)]
        "window:sound-settings" if window.label() == "main" => {
            let windows = std::env::var_os("SystemRoot").ok_or("Windows directory unavailable")?;
            std::process::Command::new(std::path::PathBuf::from(windows).join("explorer.exe"))
                .arg("ms-settings:sound").spawn().map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        "window:minimize" => { window.minimize().map_err(|e| e.to_string())?; Ok(Value::Null) }
        "window:toggle-maximize" => {
            if window.is_maximized().map_err(|e| e.to_string())? { window.unmaximize() } else { window.maximize() }.map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        "window:drag" => { window.start_dragging().map_err(|e| e.to_string())?; Ok(Value::Null) }
        "app:close-window" => {
            if window.label() == "main" {
                runtime.shutting_down.store(true, Ordering::SeqCst);
                auxiliary::shutdown(app).await?;
                let service = runtime.service.lock().await.take();
                if let Some(service) = service { service.shutdown().await?; }
                app.exit(0);
            } else { window.close().map_err(|e| e.to_string())?; }
            Ok(Value::Null)
        }
        "web-player:open" => {
            let id = payload["videoId"].as_str().ok_or("Invalid video ID")?;
            if id.len() != 11 || !id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-') { return Err("Invalid video ID".into()); }
            let url = format!("https://music.youtube.com/watch?v={id}").parse::<tauri::Url>().map_err(|e| e.to_string())?;
            let player = if let Some(player) = app.get_webview_window("youtube-player") {
                player.navigate(url).map_err(|e| e.to_string())?; player
            } else {
                WebviewWindowBuilder::new(app, "youtube-player", WebviewUrl::External(url))
                    .title("Auralane - YouTube Music playback").inner_size(1060.0, 780.0)
                    .data_directory(data_directory(app)?.join("youtube-profiles").join(auth::active_id(&runtime)))
                    .on_navigation(auth::allowed)
                    .on_new_window(|url, _| if auth::allowed(&url) { tauri::webview::NewWindowResponse::Allow } else { tauri::webview::NewWindowResponse::Deny })
                    .build().map_err(|e| e.to_string())?
            };
            player.show().map_err(|e| e.to_string())?; player.set_focus().map_err(|e| e.to_string())?;
            Ok(json!({"opened":true}))
        }
        "web-player:close" => {
            if let Some(player) = app.get_webview_window("youtube-player") { player.close().map_err(|e| e.to_string())?; }
            Ok(Value::Null)
        }
        "app:reload-window" => { window.eval("location.reload()").map_err(|e| e.to_string())?; Ok(Value::Null) }
        "app:set-fullscreen" => {
            let value = payload.as_bool().unwrap_or(false);
            window.set_fullscreen(value).map_err(|e| e.to_string())?;
            window.emit("app-fullscreen-changed", value).map_err(|e| e.to_string())?;
            Ok(json!(value))
        }
        "app:set-titlebar-theme" => {
            window.set_theme(Some(if payload["dark"] == false { tauri::Theme::Light } else { tauri::Theme::Dark })).map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        "app:copy-text" => {
            arboard::Clipboard::new().map_err(|e| e.to_string())?.set_text(payload.as_str().ok_or("Expected text")?).map_err(|e| e.to_string())?;
            Ok(json!(true))
        }
        "media:save" => {
            use base64::Engine;
            let encoded = payload["base64"].as_str().ok_or("Invalid media")?;
            if encoded.len() > 23 * 1024 * 1024 { return Err("Media export exceeds 16 MiB".into()); }
            let bytes = base64::engine::general_purpose::STANDARD.decode(encoded).map_err(|_| "Invalid media encoding")?;
            if bytes.len() > 16 * 1024 * 1024 { return Err("Media export exceeds 16 MiB".into()); }
            let extension = if bytes.starts_with(&[0x1a, 0x45, 0xdf, 0xa3]) { "webm" } else if bytes.get(4..8) == Some(b"ftyp") { "mp4" } else { return Err("Unsupported media format".into()); };
            let filename = PathBuf::from(payload["name"].as_str().unwrap_or("Auralane-lyrics")).file_stem().unwrap_or_default().to_string_lossy().into_owned() + "." + extension;
            let handle = app.clone();
            let selected = tauri::async_runtime::spawn_blocking(move || handle.dialog().file().add_filter("Lyric video", &[extension]).set_file_name(filename).blocking_save_file()).await.map_err(|e| e.to_string())?;
            let Some(selected) = selected else { return Ok(json!({"canceled":true})); };
            fs::write(selected.into_path().map_err(|e| e.to_string())?, bytes).map_err(|e| e.to_string())?;
            Ok(json!({"canceled":false}))
        }
        "image:copy" | "image:save" => {
            let bytes = image_export::png_bytes(&payload)?;
            let image = image_export::decode(&bytes)?;
            if channel == "image:copy" {
                tauri::async_runtime::spawn_blocking(move || arboard::Clipboard::new().and_then(|mut clipboard| clipboard.set_image(image)).map_err(|e| e.to_string())).await.map_err(|e| e.to_string())??;
                return Ok(json!(true));
            }
            let filename = PathBuf::from(payload["name"].as_str().unwrap_or("Auralane-lyrics.png")).file_name().unwrap_or_default().to_string_lossy().into_owned();
            let handle = app.clone();
            let selected = tauri::async_runtime::spawn_blocking(move || handle.dialog().file().add_filter("PNG image", &["png"]).set_file_name(filename).blocking_save_file()).await.map_err(|e| e.to_string())?;
            let Some(selected) = selected else { return Ok(json!({"canceled":true})); };
            fs::write(selected.into_path().map_err(|e| e.to_string())?, bytes).map_err(|e| e.to_string())?;
            Ok(json!({"canceled":false}))
        }
        "mini:status" => Ok(auxiliary::status(app, "mini")),
        "lyric:status" => Ok(auxiliary::status(app, "lyrics")),
        "mini:open" | "mini:toggle" | "lyric:toggle" => {
            let label = if channel == "lyric:toggle" { "lyrics" } else { "mini" };
            if channel.ends_with("toggle") && auxiliary::status(app, label)["active"] == true { return auxiliary::close(app, label).await; }
            if label == "mini" && payload["state"].is_object() { runtime.auxiliary.lock().unwrap().mini = payload["state"].clone(); }
            auxiliary::open(app, label).await
        }
        "mini:close" => auxiliary::close(app, "mini").await,
        "mini:update-state" | "lyric:update" => {
            if channel == "mini:update-state" { media::update(app, &payload)?; }
            let label = if channel == "mini:update-state" { "mini" } else { "lyrics" };
            {
                let mut auxiliary = runtime.auxiliary.lock().unwrap();
                if label == "mini" { auxiliary.mini = payload.clone(); }
                else if payload["clockOnly"] == true {
                    if payload["trackId"] != auxiliary.lyrics["trackId"] { return Ok(Value::Null); }
                    if let Some(fields) = payload.as_object() { for (key, value) in fields { auxiliary.lyrics[key] = value.clone(); } }
                    auxiliary.lyrics["clockOnly"] = json!(false);
                } else { auxiliary.lyrics = payload.clone(); }
            }
            auxiliary::send(app, label, payload).await?;
            if label == "mini" { Ok(auxiliary::status(app, "mini")) } else { Ok(Value::Null) }
        }
        "mini:command" => {
            if payload["command"] == "restore-main" { desktop::show_main(app); }
            else { app.emit_to("main", "mini-command", payload).map_err(|e| e.to_string())?; }
            Ok(Value::Null)
        }
        "mini:show-main" => { desktop::show_main(app); Ok(Value::Null) }
        "lyric:ignore-mouse" => auxiliary::ignore_mouse(app, payload).await,
        "features:request" => {
            if payload["type"] == "integrations.openExternal" {
                let url = platform::lastfm_url(payload["payload"]["url"].as_str().ok_or("Invalid authorization URL")?)?;
                platform::open_target(&url)?;
                return Ok(json!({"ok":true,"value":null}));
            }
            if payload["type"] == "spotify.status" && app.get_webview_window("spotify-auth").is_none() {
                spotify::open(app, false)?;
                spotify::restore(app, &runtime).await?;
            }
            service_for(app, &runtime).await?.request(channel, args).await
        }
        "cache:open-folder" => {
            let folder = data_directory(app)?.join("offline-cache");
            fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
            platform::open_target(folder.to_str().ok_or("Invalid cache directory")?)?;
            Ok(json!(true))
        }
        "artwork:fetch-image" => service_for(app, &runtime).await?.request(channel, args).await,
        "diagnostics:playback" if cfg!(debug_assertions) => {
            let mut value = service_for(app, &runtime).await?.request("native:playback-diagnostics".into(), vec![]).await?;
            value["spotifyWindowVisible"] = json!(app.get_webview_window("spotify-auth").is_some_and(|window| window.is_visible().unwrap_or(false)));
            value["spotifyPopupCount"] = json!(app.webview_windows().keys().filter(|label| label.starts_with("spotify-oauth-")).count());
            Ok(value)
        }
        _ => {
            // No arbitrary executable, path, JS evaluation, or shell command comes from IPC.
            if !(channel.starts_with("ytm:") || ["local-music:list", "local-music:rescan", "local-music:clear", "artwork:download-youtube", "artwork:clear-local", "features:request", "cache:list", "cache:get", "cache:save-track", "cache:remove", "cache:clear", "lyrics:find", "lyrics:search", "lyrics:translate", "lyrics:romanize"].contains(&channel.as_str())) { return missing(&channel); }
            service_for(app, &runtime).await?.request(channel, args).await
        }
    }
}

fn main() {
    let isolated_test = cfg!(any(debug_assertions, feature = "updater-integration-test"))
        && std::env::var_os("AURALANE_TAURI_TEST_DATA").is_some();
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_updater::Builder::new().build());
    let builder = if isolated_test { builder } else { builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(main) = app.get_webview_window("main") { let _ = main.show(); let _ = main.set_focus(); }
        })) };
    builder.setup(move |app| {
            let store = Store::load(data_directory(app.handle()).map_err(std::io::Error::other)?).map_err(std::io::Error::other)?;
            let shortcuts = store.value["shortcuts"].clone();
            app.manage(updates::UpdateState(AsyncMutex::new(updates::Pending::default())));
            app.manage(auxiliary::HostState::default());
            app.manage(Runtime { shutting_down: AtomicBool::new(false), youtube_configs: Mutex::new(HashMap::new()), auth_updates: AsyncMutex::new(()), auth_intent: Mutex::new(String::new()), auth_epoch: AtomicU64::new(0), awake: desktop::awake_worker(), auth: Mutex::new(json!({"signedIn":false,"account":null,"profiles":[]})), store: Mutex::new(store), auxiliary: Mutex::new(Auxiliary::default()), service: AsyncMutex::new(None) });
            WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("Auralane").inner_size(1440.0, 900.0).min_inner_size(900.0, 600.0)
                .decorations(false).data_directory(data_directory(app.handle()).map_err(std::io::Error::other)?.join("main-webview"))
                .on_navigation(|url| ["tauri://localhost", "http://tauri.localhost", "https://tauri.localhost"].contains(&url.origin().ascii_serialization().as_str()))
                .build()?;
            if !isolated_test {
                if let Err(error) = media::install(app.handle()) { eprintln!("Native media controls not available: {error}"); }
                if let Err(error) = desktop::install_shortcuts(app.handle(), &shortcuts) { eprintln!("Shortcuts not available: {error}"); }
                desktop::install_tray(app.handle())?;
            }
            let restore_lyrics = app.state::<Runtime>().store.lock().unwrap().value["lyricWindowActive"] == true;
            if restore_lyrics {
                let handle = app.handle().clone();
                tauri::async_runtime::spawn(async move { if let Err(error) = auxiliary::open(&handle, "lyrics").await { let _ = handle.emit_to("main", "app-error", error); } });
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![dispatch, spotify::spotify_capture, spotify::spotify_session, auth::youtube_capture])
        .on_window_event(|window, event| {
            if window.label() == "main" && matches!(event, tauri::WindowEvent::CloseRequested { .. } | tauri::WindowEvent::Destroyed) {
                window.app_handle().state::<Runtime>().shutting_down.store(true, Ordering::SeqCst);
            }
            if window.label() == "main" && matches!(event, tauri::WindowEvent::Focused(true)) {
                // Shortcut registration waits for the UI thread while holding the plugin lock.
                // Re-registering here can deadlock against an in-flight settings request.
                let _ = window.app_handle().emit_to("main", "mini-command", json!({"command":"refresh-media-session"}));
            }
            if matches!(event, tauri::WindowEvent::Destroyed) {
                if window.label() == "main" { window.app_handle().exit(0); return; }
                if window.label() == "lyrics" {
                    let runtime = window.app_handle().state::<Runtime>();
                    if !runtime.shutting_down.load(Ordering::SeqCst) { let _ = runtime.store.lock().unwrap().set("lyricWindowActive", json!(false)); }
                }
                if window.label() == "spotify-auth" {
                    let handle = window.app_handle().clone();
                    tauri::async_runtime::spawn(async move {
                        let runtime = handle.state::<Runtime>();
                        if let Ok(service) = service_for(&handle, &runtime).await { let _ = service.request("native:spotify-cancel".into(), vec![]).await; }
                    });
                }
                let event = match window.label() { "mini" => Some("mini-closed"), "lyrics" => Some("lyric-widget-closed"), _ => None };
                if let Some(event) = event { let _ = window.app_handle().emit_to("main", event, ()); }
            }
        })
        .run(tauri::generate_context!())
        .expect("Auralane failed to start");
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_model_download_gets_the_extended_automix_deadline() {
        assert_eq!(service_request_seconds("features:request", &[json!({"type":"automix.endpoint"})]), 195);
        assert_eq!(service_request_seconds("features:request", &[json!({"type":"automix.cache"})]), 45);
        assert_eq!(service_request_seconds("features:request", &[json!({"type":"spotify.login"})]), 130);
        assert_eq!(service_request_seconds("ytm:search", &[]), 45);
    }
    #[cfg(windows)]
    #[test]
    fn installed_node_paths_do_not_use_verbatim_drive_prefixes() {
        let directory = PathBuf::from(r"\\?\C:\Users\Test\AppData\Local\Auralane\service");
        assert_eq!(dunce::simplified(&directory), std::path::Path::new(r"C:\Users\Test\AppData\Local\Auralane\service"));
    }
    #[test]
    fn session_reload_preserves_track_without_resuming() {
        let old = json!({"track":{"id":"test"},"currentTime":12,"duration":100,"wasPlaying":true});
        let next = merge_session(&old, &json!({"view":"settings"}));
        assert_eq!(next["track"]["id"], "test");
        assert_eq!(next["currentTime"], 12);
        assert_eq!(next["wasPlaying"], false);
        assert!(merge_session(&old, &json!({"clearTrack":true}))["track"].is_null());
    }
    #[test]
    fn unsupported_features_are_explicit_errors() {
        assert!(missing("auth:login").unwrap_err().contains("TAURI_NOT_MIGRATED"));
    }
}
