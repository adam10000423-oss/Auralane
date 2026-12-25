## Auralane 1.2.0 for Windows x64

[Download the Windows installer](https://github.com/adam10000423-oss/Auralane/releases/download/tauri-v1.2.0/Auralane-Tauri-1.2.0-x64-setup.exe) · [Electron 1.1.0 for Windows and macOS](https://github.com/adam10000423-oss/Auralane/releases/tag/v1.1.0)

This release introduces the Windows Tauri edition. The installed app is named **Auralane Tauri Preview**. It runs alongside the original Electron player, uses its own profile and checks a separate update feed. Sign in again after installing. Keep the old version if you need its settings, cached music or saved sessions.

### What's new

- **Home and discovery.** Reorder Home sections by dragging, hide the shelves you do not use, and follow shelf headings to their own destinations. Playlist covers use the available collection artwork. Moods and genres have illustrated covers.
- **Queue.** Play Next and Add to Queue preserve intentional repeats. Move or remove individual copies without losing the others. Drag a song out to remove it, or undo a removal. Recommendation refills stay separate from saved YouTube playlists.
- **Song and Video.** Switch sources in the compact player without opening a video window. Expand a video to see its controls, available resolutions, lyrics or queue. The quality list reflects the streams available for that video.
- **Lyrics.** Video searches prioritize the selected video's captions and keep separate choices and timing from the song. Timed words use a softer fill edge. Personalize lyric colors or share selected lines as a card. Results and timing depend on the source.
- **Mini Player and floating lyrics.** Playback, pause, seek, speed changes and buffering now follow the audio clock. Reopening a window restores the active track. Floating lyrics can show the current line, the next line or a translation.
- **Transitions.** Automix DJ adds transition planning, timing checks and an animated mixing progress bar. Analysis assets are optional downloads. Best Part is available when the track has usable highlight data.
- **Library and services.** Follow upcoming releases, organize radio stations including HLS streams, and connect a compatible Subsonic server. Spotify library entries still use YouTube Music matching, not Spotify audio.
- **Appearance.** Keep Liquid Glass, custom photos and video backgrounds, adjustable transparency and multilingual controls. The main window uses WebView2. The music service, Mini Player and floating lyrics share a single bundled runtime.

### Installation and verification

Use the x64 setup executable on Windows with WebView2. The installer requests transparent disk compression for specific program files on supported volumes. Actual disk usage varies with the filesystem, optional downloads and listening cache.

The `.sig` file is the Tauri updater signature, not a Windows publisher certificate. For a manual download, compare the output of the following command with [SHA256SUMS.txt](https://github.com/adam10000423-oss/Auralane/releases/download/tauri-v1.2.0/SHA256SUMS.txt):

```powershell
Get-FileHash .\Auralane-Tauri-1.2.0-x64-setup.exe -Algorithm SHA256
```

### 繁體中文

這次提供 Windows x64 的 Tauri 版本，安裝後名稱為 **Auralane Tauri Preview**。可與 Electron 1.1.0 並存，設定、登入狀態與更新通道彼此獨立。首次使用請重新登入，舊版下載內容不會自動移轉。

- 首頁區塊可拖曳排序，修正分類與合輯入口、封面顯示。待播清單支援重複點播、獨立排序、移除與復原。
- 歌曲與 Video 分開搜尋及記錄歌詞。放大影片可以在右側開啟歌詞或待播清單，縮小時切換音源不會彈出影片。
- 迷你播放器與浮動歌詞跟隨實際播放進度，修正暫停、網路緩衝、拖曳進度和快速重開視窗時的同步問題。
- 更新 Automix DJ 銜接與混音動畫，加入有資料時才提供的精華片段、網路電台和私人音樂庫功能。
- 保留 Liquid Glass、自訂圖片與影片背景、透明度和歌詞配色。支援的磁碟可壓縮安裝檔案，選用模型和個人快取另計。
