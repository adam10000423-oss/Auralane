# Auralane 1.2.1 for Windows x64

**[Download Auralane 1.2.1](https://github.com/adam10000423-oss/Auralane/releases/download/tauri-v1.2.1/Auralane-Tauri-1.2.1-x64-setup.exe)**

## Installation and updates

- **New installations:** The setup wizard now fills in the per-user installation folder and enables Next. The product name is Auralane, without the Preview label.
- **Tauri 1.2.0:** Check for updates, or run the installer. Keep the suggested folder to replace the previous executable, shortcuts and registration in place. The existing data folder and any custom installation path are retained.
- **Installed Electron 1.1.0:** Check for updates or run the same installer.
- **Electron 1.1.1:** The bridge originally targeted 1.2.0. Use the download above to go straight to 1.2.1.

Close other Auralane windows before updating. Leave enough free space for a second copy of downloaded media and backgrounds. Do not uninstall the old version or delete its data first.

## What happens to my data?

Existing Tauri values take priority. Setup imports compatible Electron preferences, backgrounds, downloads, local library references, queue and playback position. It carries over supported browser records such as lyric offsets, local lyrics, playlists and search history, with a local backup. The player loads up to 200 cached lyric entries, prioritizing manual choices. Original files remain on disk. Account credentials are not transferred; sign in again after moving from Electron.

Only recognized per-user Electron 1.1.0 and 1.1.1 installations are retired after successful import. If the import cannot be verified, keep both profiles, check disk space and the availability of original files, then rerun setup. Portable copies and unrecognized folders are not removed. No new macOS build is included.

## Windows 安裝與升級

**[下載 Auralane 1.2.1](https://github.com/adam10000423-oss/Auralane/releases/download/tauri-v1.2.1/Auralane-Tauri-1.2.1-x64-setup.exe)**

- 新安裝會自動填入路徑，安裝程式與應用程式名稱改為 Auralane。
- 使用 1.2.0 或 Electron 1.1.0 安裝版，可檢查更新或直接下載。1.1.1 過渡版原本指定安裝 1.2.0，請用上方連結直接升級。
- 請先關閉其他版本，保留建議路徑，並預留複製已下載歌曲與背景的空間。請勿先刪除舊版資料。
- 1.2.0 會沿用原有資料與安裝位置，原地替換程式、捷徑與安裝紀錄。既有設定優先，從 Electron 補入相容的設定、自訂背景、下載、播放佇列、進度、歌詞微調、播放清單及搜尋紀錄。歌詞快取上限為 200 筆，優先保留手動選擇的版本。
- 匯入成功後才移除辨識到的 Electron 1.1.0／1.1.1 安裝版。原始資料與本機備份會保留，登入憑證不會搬移，請重新登入。若匯入未完成，請檢查磁碟空間、來源檔案，然後重跑安裝程式。免安裝版與無法辨識的資料夾不會被刪除。
