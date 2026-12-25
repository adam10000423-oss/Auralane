; Tauri's template compares $INSTDIR against a relative placeholder. Windows
; can normalize that placeholder to an empty string before .onInit runs.
!define MUI_CUSTOMFUNCTION_GUIINIT AuralaneSelectDirectory
!define AURALANE_UNINSTALL "Software\Microsoft\Windows\CurrentVersion\Uninstall"
!ifndef AURALANE_ELECTRON_ID
  !define AURALANE_ELECTRON_ID "d1a799a4-16cc-53d2-9cdc-d5b314dd8892"
  !define AURALANE_ELECTRON_DIR "$LOCALAPPDATA\Programs\auralane-desktop"
!endif
Var PreviousTauri
Var ElectronHome
Var InstallFolderReady

Function AuralaneSelectDirectory
  StrCmp $InstallFolderReady "1" done
  StrCpy $InstallFolderReady "1"
  Push $0
  Push $1
  ReadRegStr $0 HKCU "Software\auralane\$(^Name) Tauri Preview" ""
  ReadRegStr $1 HKCU "${AURALANE_UNINSTALL}\$(^Name) Tauri Preview" "MainBinaryName"
  ${If} $0 != ""
  ${AndIf} $1 == "auralane-tauri-preview.exe"
  ${AndIf} ${FileExists} "$0\auralane-tauri-preview.exe"
  ${AndIf} ${FileExists} "$0\uninstall.exe"
    StrCpy $PreviousTauri $0
  ${EndIf}
  ; Honour explicit /D= and existing custom installations.
  ${If} $INSTDIR == ""
  ${OrIf} $INSTDIR == "placeholder\$(^Name)"
  ${OrIf} $INSTDIR == "$LOCALAPPDATA\$(^Name)"
    StrCpy $INSTDIR "$LOCALAPPDATA\Programs\$(^Name) Player"
    ${If} $PreviousTauri != ""
      StrCpy $INSTDIR $PreviousTauri
    ${EndIf}
    Call RestorePreviousInstallLocation
  ${EndIf}
  Pop $1
  Pop $0
  done:
  ClearErrors
FunctionEnd

!macro NSIS_HOOK_PREINSTALL
  ; Silent setup does not run .onGUIInit.
  Call AuralaneSelectDirectory
  ${If} $INSTDIR == ""
    Abort "No installation directory was selected."
  ${EndIf}
  SetOutPath "$INSTDIR"
  ${If} $PreviousTauri != ""
    !insertmacro CheckIfAppIsRunning "$PreviousTauri\auralane-tauri-preview.exe" "$(^Name) 1.2.0"
  ${EndIf}
  !if "${PRODUCTNAME}" == "Auralane"
    !insertmacro AuralaneCheckElectron
  !else ifdef AURALANE_INSTALL_TEST
    !insertmacro AuralaneCheckElectron
  !endif
!macroend

!macro AuralaneCheckElectron
  ; Never execute the registry's command line. Accept only the per-user
  ; Electron installer at the known path with a matching uninstall entry.
  ReadRegStr $0 HKCU "${AURALANE_UNINSTALL}\${AURALANE_ELECTRON_ID}" "DisplayVersion"
  ReadRegStr $1 HKCU "${AURALANE_UNINSTALL}\${AURALANE_ELECTRON_ID}" "UninstallString"
  ${If} $0 == "1.1.0"
  ${OrIf} $0 == "1.1.1"
    ${If} $1 == '$\"${AURALANE_ELECTRON_DIR}\Uninstall Auralane.exe$\" /currentuser'
    ${AndIf} ${FileExists} "${AURALANE_ELECTRON_DIR}\Auralane.exe"
    ${AndIf} ${FileExists} "${AURALANE_ELECTRON_DIR}\Uninstall Auralane.exe"
      StrCpy $ElectronHome "${AURALANE_ELECTRON_DIR}"
      ${StrCase} $0 "$INSTDIR\" "L"
      ${StrCase} $1 "$ElectronHome\" "L"
      ${StrLoc} $0 "$0" "$1" ">"
      ${If} $0 == 0
        Abort "Choose a folder outside the previous Electron installation."
      ${EndIf}
      !insertmacro CheckIfAppIsRunning "$ElectronHome\Auralane.exe" "Auralane (Electron)"
    ${EndIf}
  ${EndIf}
!macroend

!macro AuralaneMigrateLink Folder
  !insertmacro IsShortcutTarget "${Folder}\${PRODUCTNAME} Tauri Preview.lnk" "$INSTDIR\auralane-tauri-preview.exe"
  Pop $0
  ${If} $0 == 1
    !insertmacro SetShortcutTarget "${Folder}\${PRODUCTNAME} Tauri Preview.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    ${IfNot} ${FileExists} "${Folder}\${PRODUCTNAME}.lnk"
      Rename "${Folder}\${PRODUCTNAME} Tauri Preview.lnk" "${Folder}\${PRODUCTNAME}.lnk"
    ${Else}
      !insertmacro IsShortcutTarget "${Folder}\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
      Pop $0
      ${If} $0 == 1
        Delete "${Folder}\${PRODUCTNAME} Tauri Preview.lnk"
      ${Else}
        Rename "${Folder}\${PRODUCTNAME} Tauri Preview.lnk" "${Folder}\${PRODUCTNAME} (Windows).lnk"
      ${EndIf}
    ${EndIf}
  ${EndIf}
!macroend

!macro AuralaneReplaceLink Folder
  !insertmacro IsShortcutTarget "${Folder}\${PRODUCTNAME}.lnk" "$ElectronHome\Auralane.exe"
  Pop $0
  ${If} $0 == 1
    CreateShortcut "${Folder}\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    !insertmacro SetLnkAppUserModelId "${Folder}\${PRODUCTNAME}.lnk"
  ${EndIf}
!macroend

!macro AuralaneFinishUpgrade
  ${If} $PreviousTauri != ""
  ${AndIf} $PreviousTauri == $INSTDIR
  ${AndIf} ${FileExists} "$INSTDIR\${MAINBINARYNAME}.exe"
    !insertmacro AuralaneMigrateLink "$SMPROGRAMS"
    !insertmacro AuralaneMigrateLink "$DESKTOP"
    Delete "$INSTDIR\auralane-tauri-preview.exe"
    DeleteRegKey HKCU "${AURALANE_UNINSTALL}\${PRODUCTNAME} Tauri Preview"
    DeleteRegValue HKCU "Software\auralane\${PRODUCTNAME} Tauri Preview" ""
    DeleteRegKey /ifempty HKCU "Software\auralane\${PRODUCTNAME} Tauri Preview"
  ${EndIf}
  ${If} $ElectronHome != ""
    ReadEnvStr $2 ELECTRON_RUN_AS_NODE
    System::Call 'kernel32::SetEnvironmentVariable(t "ELECTRON_RUN_AS_NODE", t "1")'
    nsExec::Exec '"$INSTDIR\service\runtime\auralane-helper.exe" "$INSTDIR\service\upgrade.cjs"'
    Pop $0
    System::Call 'kernel32::SetEnvironmentVariable(t "ELECTRON_RUN_AS_NODE", t r2)'
    ${If} $0 == "0"
      ExecWait '"$ElectronHome\Uninstall Auralane.exe" /currentuser /S --updated --keep-shortcuts' $0
      ${If} $0 != "0"
        DetailPrint "Electron cleanup deferred. Original profile retained."
      ${Else}
        !insertmacro AuralaneReplaceLink "$SMPROGRAMS"
        !insertmacro AuralaneReplaceLink "$DESKTOP"
      ${EndIf}
    ${Else}
      MessageBox MB_OK|MB_ICONEXCLAMATION "Auralane could not import all local data. Electron was kept. Check free disk space and retry setup." /SD IDOK
    ${EndIf}
  ${EndIf}
!macroend

; Compact only immutable application files, never an entire user-selected folder.
; Missing compression support must not prevent a normal install or update.
!macro NSIS_HOOK_POSTINSTALL
  !insertmacro AuralaneFinishUpgrade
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
  ; Electron passes --force-run, while the Tauri updater uses /R.
  ${If} ${Silent}
    ClearErrors
    ${GetOptions} $CMDLINE "--force-run" $0
    ${IfNot} ${Errors}
      ${GetOptions} $CMDLINE "/R" $0
      ${If} ${Errors}
        nsis_tauri_utils::RunAsUser "$INSTDIR\${MAINBINARYNAME}.exe" ""
      ${EndIf}
    ${EndIf}
    ClearErrors
  ${EndIf}
!macroend
