# Electron Auxiliary Windows

The Tauri preview uses Electron only for the mini player and floating lyrics, as requested.
The main application, account windows, media session and update verifier stay in Tauri.
The windows retain the `v1.1.0` layout and controls. A narrow
preload connects their existing commands to the Tauri main player; no second Auralane
main application or Electron account profile is launched.

## Shared Runtime and Footprint

- One Electron 44.9.3 distribution is bundled under `service/runtime`.
- The existing music service uses its embedded Node 24.22.0 in `ELECTRON_RUN_AS_NODE` mode.
  It does not initialize Chromium. The separate ~87 MiB Node executable is removed.
- A GUI helper starts only when an auxiliary window is needed. Both windows share this
  helper. Closing the last window starts a three-second idle timeout, so reopening
  immediately does not start a second owner of the same profile.
- Only the auxiliary pages and their dependencies are staged beside the service.
  Their obsolete Tauri copies are removed from the embedded main frontend.
- Unused Chromium locale packs are excluded; `en-US.pak` is retained and the helper
  uses that browser locale. Auralane's own translated strings and multilingual lyrics
  remain unchanged. Required licenses, codecs, ICU and graphics fallback files remain.
- The generated resources are approximately 324 MiB **uncompressed**, versus roughly
  455 MiB for a full Electron distribution plus standalone Node: about 132 MiB saved.
  This is not the size of the installer. After the files have been installed, the NSIS
  hook asks Windows to compress an explicit list of application files using LZX.
  Unsupported volumes keep normal files. The hook never traverses the installation
  directory or touches profiles, cached media or optional models.

## Playback and buffering

The transport button follows playback intent. The progress bar and word fill advance
only when the media clock is running. Pause, seeking and buffer starvation send an
immediate position update. A fresh playing event resumes interpolation; a missing
heartbeat caps extrapolation at two seconds. Floating lyrics keep their own timing
offset and video mapping.

After `npm run tauri:prepare` and a debug build, run `npm run test:tauri-electron-auxiliary`
on Windows. It uses isolated settings, local test audio and a loopback stream that
holds the first bytes, runs dry twice and refills both while playing and while paused.

Build intermediates in `src-tauri/target`, test profiles and development `node_modules`
are not installed application payloads. Do not delete signing keys or user data as a
size optimization.

## Isolation and Lifecycle

The helper uses `BrowserWindow` with sandboxed, context-isolated renderers and disabled
Node integration. Navigation, popup windows and permissions are restricted. Its preload
only exposes auxiliary controls; account, filesystem, update and arbitrary IPC APIs are
not exposed. Playback actions still pass through the main player's room permissions.

Windows GUI Electron does not reliably preserve the Node child's stdio transport.
Instead, Rust creates an ephemeral loopback listener and authenticates the helper with
a fresh 256-bit random capability passed only in its environment. Authentication is
time/size bounded; the listener is dropped after the private connection is established.
The capability is removed from the helper environment before creating renderer windows.
This is not a public HTTP server and is not a remote-control API.

Window geometry and pin state are persisted in the preview store. The auxiliary browser
profile is separate under the preview data directory. Full lyric snapshots survive
clock-only updates so reloading a window does not lose its current lyrics. Main-window
shutdown and updater installation close the helper before replacing runtime files.

## Verification

```powershell
npm run tauri:prepare
cargo build --manifest-path src-tauri/Cargo.toml --locked
npm run test:tauri-electron-auxiliary
npm run test:tauri-native
```

The isolated integration test checks actual Electron user agents, absence of Tauri
mini/lyrics WebViews, original layouts, local playback state, command delivery, volume,
pinning, dragging, lyric updates/reload, close/reopen and saved geometry. It uses generated
muted WAV audio and guest profiles, not the user's queue or accounts. Headset/media-key
commands are not tested. Debugger ports are test-process-only.
