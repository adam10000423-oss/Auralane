; Compact only immutable application files, never an entire user-selected folder.
; Missing compression support must not prevent a normal install or update.
!macro NSIS_HOOK_POSTINSTALL
  IfFileExists "$SYSDIR\compact.exe" 0 auralane_compact_done
  Push $0
  nsExec::Exec '"$SYSDIR\compact.exe" /C /Q /I /EXE:LZX "$INSTDIR\${MAINBINARYNAME}.exe" "$INSTDIR\service\runtime\auralane-helper.exe" "$INSTDIR\service\runtime\dxcompiler.dll" "$INSTDIR\service\runtime\dxil.dll" "$INSTDIR\service\runtime\d3dcompiler_47.dll"'
  Pop $0
  nsExec::Exec '"$SYSDIR\compact.exe" /C /Q /I /EXE:LZX "$INSTDIR\service\runtime\ffmpeg.dll" "$INSTDIR\service\runtime\vk_swiftshader.dll" "$INSTDIR\service\runtime\vulkan-1.dll" "$INSTDIR\service\runtime\LICENSES.chromium.html" "$INSTDIR\service\runtime\icudtl.dat"'
  Pop $0
  nsExec::Exec '"$SYSDIR\compact.exe" /C /Q /I /EXE:LZX "$INSTDIR\service\runtime\resources.pak" "$INSTDIR\service\runtime\chrome_100_percent.pak" "$INSTDIR\service\runtime\chrome_200_percent.pak" "$INSTDIR\service\runtime\locales\en-US.pak" "$INSTDIR\service\runtime\v8_context_snapshot.bin" "$INSTDIR\service\runtime\snapshot_blob.bin"'
  Pop $0
  nsExec::Exec '"$SYSDIR\compact.exe" /C /Q /I /EXE:LZX "$INSTDIR\service\service.cjs" "$INSTDIR\service\shazamio-core_bg.wasm" "$INSTDIR\service\auxiliary\i18n.generated.js"'
  Pop $0
  Pop $0
  auralane_compact_done:
!macroend
