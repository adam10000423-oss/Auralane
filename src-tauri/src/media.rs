use super::*;
use souvlaki::{MediaControlEvent as Event, MediaControls, MediaMetadata, MediaPlayback, MediaPosition, PlatformConfig, SeekDirection};
use std::time::{Duration as StdDuration, Instant};

pub struct NativeMedia {
    controls: MediaControls,
    metadata: String,
    playing: Option<bool>,
    position: f64,
    updated: Instant,
}

pub struct MediaState(pub Mutex<NativeMedia>);

pub fn install(app: &tauri::AppHandle) -> Result<(), String> {
    let main = app.get_webview_window("main").ok_or("Main window unavailable")?;
    #[cfg(windows)]
    let hwnd = Some(main.hwnd().map_err(|e| e.to_string())?.0);
    #[cfg(not(windows))]
    let hwnd = None;
    let mut controls = MediaControls::new(PlatformConfig { dbus_name: "auralane", display_name: "Auralane", hwnd }).map_err(|e| e.to_string())?;
    let handle = app.clone();
    controls.attach(move |event| {
        let command = match event {
            Event::Play => json!({"command":"play"}),
            Event::Pause | Event::Stop => json!({"command":"pause"}),
            Event::Toggle => json!({"command":"play-toggle"}),
            Event::Next => json!({"command":"next"}),
            Event::Previous => json!({"command":"previous"}),
            Event::SetPosition(position) => json!({"command":"seek","seconds":position.0.as_secs_f64()}),
            Event::Seek(direction) => json!({"command":"seek-relative","seconds":if direction == SeekDirection::Forward { 10. } else { -10. }}),
            Event::SeekBy(direction, amount) => json!({"command":"seek-relative","seconds":amount.as_secs_f64() * if direction == SeekDirection::Forward { 1. } else { -1. }}),
            Event::SetVolume(volume) if volume.is_finite() => json!({"command":"volume","volume":volume.clamp(0., 1.)}),
            Event::Raise => { desktop::show_main(&handle); return; }
            _ => return,
        };
        let _ = handle.emit_to("main", "mini-command", command);
    }).map_err(|e| e.to_string())?;
    controls.set_playback(MediaPlayback::Stopped).map_err(|e| e.to_string())?;
    app.manage(MediaState(Mutex::new(NativeMedia { controls, metadata: String::new(), playing: None, position: 0., updated: Instant::now() })));
    Ok(())
}

pub fn update(app: &tauri::AppHandle, payload: &Value) -> Result<(), String> {
    let Some(state) = app.try_state::<MediaState>() else { return Ok(()); };
    let mut native = state.0.lock().unwrap();
    let track = &payload["track"];
    let metadata = serde_json::to_string(&(track, &payload["duration"])).map_err(|e| e.to_string())?;
    let changed = native.metadata != metadata;
    if changed {
        let duration = seconds(&payload["duration"]);
        let cover = track["thumbnail"].as_str().filter(|v| v.starts_with("https://") || v.starts_with("http://127.0.0.1:"));
        native.controls.set_metadata(MediaMetadata {
            title: track["title"].as_str(), artist: track["artist"].as_str(), album: track["album"].as_str(),
            cover_url: cover, duration: if duration > 0. { Some(StdDuration::from_secs_f64(duration)) } else { None },
        }).map_err(|e| e.to_string())?;
        native.metadata = metadata;
    }
    let playing = payload["playing"].as_bool().unwrap_or(false);
    let position = seconds(&payload["currentTime"]);
    let elapsed = native.updated.elapsed().as_secs_f64();
    let expected = native.position + if native.playing == Some(true) { elapsed } else { 0. };
    if changed || native.playing != Some(playing) || !track.is_null() && ((position - expected).abs() > 1. || playing && elapsed > 4.) {
        let progress = Some(MediaPosition(StdDuration::from_secs_f64(position)));
        native.controls.set_playback(if track.is_null() { MediaPlayback::Stopped } else if playing { MediaPlayback::Playing { progress } } else { MediaPlayback::Paused { progress } }).map_err(|e| e.to_string())?;
        native.playing = Some(playing);
        native.position = position;
        native.updated = Instant::now();
    }
    Ok(())
}

fn seconds(value: &Value) -> f64 { value.as_f64().filter(|v| v.is_finite()).unwrap_or(0.).clamp(0., 86400.) }

pub fn refresh(app: &tauri::AppHandle, payload: &Value) -> Result<(), String> {
    update(app, payload)?;
    if payload["playing"] != true || !payload["track"].is_object() { return Ok(()); }
    if let Some(state) = app.try_state::<MediaState>() {
        let mut native = state.0.lock().unwrap();
        let progress = Some(MediaPosition(StdDuration::from_secs_f64(seconds(&payload["currentTime"]))));
        // Reclaim only on explicit play/focus, never in a background polling loop.
        native.controls.set_playback(MediaPlayback::Paused { progress }).map_err(|e| e.to_string())?;
        native.controls.set_playback(MediaPlayback::Playing { progress }).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn media_time_is_bounded() {
        assert_eq!(seconds(&json!(-20)), 0.);
        assert_eq!(seconds(&json!(5.5)), 5.5);
        assert_eq!(seconds(&json!(1e30)), 86400.);
    }
}
