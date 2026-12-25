fn main() {
    tauri_build::try_build(tauri_build::Attributes::new()
        .app_manifest(tauri_build::AppManifest::new().commands(&["dispatch", "spotify_capture", "spotify_session", "youtube_capture"])))
        .expect("Tauri build configuration failed");
}
