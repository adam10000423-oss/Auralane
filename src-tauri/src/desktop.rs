use super::*;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

pub fn show_main(app: &tauri::AppHandle) {
    if let Some(main) = app.get_webview_window("main") { let _ = main.show(); let _ = main.unminimize(); let _ = main.set_focus(); }
}

pub fn install_shortcuts(app: &tauri::AppHandle, settings: &Value) -> Result<(), String> {
    let defaults = [("playPause", "Ctrl+Alt+Space", "play-toggle"), ("next", "Ctrl+Alt+Right", "next"), ("previous", "Ctrl+Alt+Left", "previous"), ("showMain", "Ctrl+Alt+M", "restore-main")];
    let mut bindings = Vec::new();
    for (key, fallback, action) in defaults {
        let text = settings[key].as_str().unwrap_or(fallback);
        if text.is_empty() { continue; }
        if text.len() > 80 { return Err("Shortcut is too long".into()); }
        bindings.push((text.parse::<Shortcut>().map_err(|e| e.to_string())?, action));
    }
    app.global_shortcut().unregister_all().map_err(|e| e.to_string())?;
    let mut errors = Vec::new();
    for (shortcut, action) in bindings {
        if let Err(error) = app.global_shortcut().on_shortcut(shortcut, move |app, _shortcut, event| {
            if event.state() == ShortcutState::Pressed {
                if action == "restore-main" { show_main(app); }
                else { let _ = app.emit_to("main", "mini-command", json!({"command":action})); }
            }
        }) { errors.push(error.to_string()); }
    }
    // A native media session must not also receive the same key as a global hotkey.
    if app.try_state::<media::MediaState>().is_none() {
      for (shortcut, action) in [("MediaPlayPause", "play-toggle"), ("MediaTrackNext", "next"), ("MediaTrackPrevious", "previous")] {
        let _ = app.global_shortcut().on_shortcut(shortcut, move |app, _, event| {
            if event.state() == ShortcutState::Pressed { let _ = app.emit_to("main", "mini-command", json!({"command":action})); }
        });
      }
    }
    if errors.is_empty() { Ok(()) } else { Err(errors.join("; ")) }
}

pub fn install_tray(app: &tauri::AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    use tauri::{menu::{Menu, MenuItem}, tray::TrayIconBuilder};
    let open = MenuItem::with_id(app, "open", "Auralane", true, None::<&str>)?;
    let play = MenuItem::with_id(app, "play-toggle", "Play / pause", true, None::<&str>)?;
    let next = MenuItem::with_id(app, "next", "Next", true, None::<&str>)?;
    let previous = MenuItem::with_id(app, "previous", "Previous", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &play, &previous, &next, &quit])?;
    let mut tray = TrayIconBuilder::with_id("auralane").tooltip("Auralane Tauri Preview").menu(&menu)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "quit" => { app.state::<Runtime>().shutting_down.store(true, Ordering::SeqCst); app.exit(0); }
            "open" => show_main(app),
            command => { let _ = app.emit_to("main", "mini-command", json!({"command":command})); }
        });
    if let Some(icon) = app.default_window_icon() { tray = tray.icon(icon.clone()); }
    tray.build(app)?;
    Ok(())
}

pub fn awake_worker() -> std::sync::mpsc::Sender<bool> {
    let (send, receive) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        while let Ok(active) = receive.recv() {
            #[cfg(windows)]
            unsafe {
                use windows_sys::Win32::System::Power::{SetThreadExecutionState, ES_CONTINUOUS, ES_DISPLAY_REQUIRED, ES_SYSTEM_REQUIRED};
                SetThreadExecutionState(ES_CONTINUOUS | if active { ES_DISPLAY_REQUIRED | ES_SYSTEM_REQUIRED } else { 0 });
            }
            #[cfg(not(windows))]
            let _ = active;
        }
        #[cfg(windows)]
        unsafe { windows_sys::Win32::System::Power::SetThreadExecutionState(windows_sys::Win32::System::Power::ES_CONTINUOUS); }
    });
    send
}
